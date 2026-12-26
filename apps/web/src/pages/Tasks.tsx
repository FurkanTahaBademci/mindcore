import { useEffect, useId, useRef, useState, type FormEvent, type MouseEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { api, ApiError, errorMessage, type Project } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDateTime, formatNumber, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import {
  PRIORITY_LABELS,
  STATUS_LABELS,
  TASK_STATUSES,
  tasksApi,
  toolLabel,
  useTaskList,
  type OrgMember,
  type Task,
  type TaskInput,
  type TaskPriority,
  type TaskStatus,
} from "../lib/tasks-api.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, ConfirmDialog, Empty, ErrorState, Field, Loading, useToast } from "../components/ui.tsx";

/** Tamamlananlar uzayabilir; önce son bitenler gösterilir. */
const DONE_PREVIEW = 10;
const SHORT_DESCRIPTION = 140;

export function Tasks() {
  useTitle("Görevler");
  const me = useMe();
  const [params, setParams] = useSearchParams();
  const projects = useAsync<Project[]>(() => api.projects(), []);
  const s = projects.state;
  const list = s.data ?? [];
  const wanted = params.get("project");
  const project = list.find((p) => p.id === wanted);
  const onlyMine = params.get("mine") === "1";

  function update(next: Record<string, string | null>) {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    setParams(p, { replace: true });
  }

  // Adreste proje yoksa ilk proje seçilir; bağlantı paylaşılınca aynı proje açılsın.
  const firstId = list[0]?.id;
  useEffect(() => {
    if (!wanted && firstId) update({ project: firstId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, firstId]);

  const head = (
    <PageHead
      title="Görevler"
      lede="Projedeki işleri ekip arkadaşlarınız ve yapay zekâ araçlarınızla bölüşün. Üstlenilen görevi herkes görür, aynı iş iki kez yapılmaz."
    />
  );

  if (s.status === "error" && !s.data) {
    return (
      <div className="page">
        {head}
        <ErrorState message={s.error} onRetry={projects.reload} />
      </div>
    );
  }
  if (!s.data) {
    return (
      <div className="page">
        {head}
        <div className="card">
          <Loading rows={4} />
        </div>
      </div>
    );
  }
  if (list.length === 0) {
    return (
      <div className="page">
        {head}
        <div className="card">
          <Empty
            title="Önce bir proje gerekli"
            action={
              <Link className="btn btn-primary" to="/projects">
                Projelere git
              </Link>
            }
          >
            Görevler projelere bağlıdır. Proje oluşturunca görev listesi burada açılır.
          </Empty>
        </div>
      </div>
    );
  }

  return (
    <div className="page">
      {head}
      <div className="filters-row">
        <label htmlFor="task-project" className="sr-only">
          Proje
        </label>
        <select
          id="task-project"
          className="select"
          value={project?.id ?? ""}
          onChange={(e) => update({ project: e.target.value })}
        >
          {!project && (
            <option value="" disabled>
              Proje seçin
            </option>
          )}
          {me.orgs.length > 1
            ? me.orgs.map((o) => {
                const own = list.filter((p) => p.orgId === o.id);
                return own.length === 0 ? null : (
                  <optgroup key={o.id} label={o.name}>
                    {own.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </optgroup>
                );
              })
            : list.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
        </select>
        <button
          type="button"
          className="chip"
          aria-pressed={onlyMine}
          onClick={() => update({ mine: onlyMine ? null : "1" })}
        >
          Bana ait
        </button>
      </div>
      {project ? (
        <TaskBoard key={project.id} project={project} onlyMine={onlyMine} onShowAll={() => update({ mine: null })} />
      ) : (
        wanted && (
          <div className="card">
            <Empty title="Proje bulunamadı">Bu projeye erişiminiz yok ya da proje silinmiş. Listeden başka bir proje seçin.</Empty>
          </div>
        )
      )}
    </div>
  );
}

type Editor = { task: Task | null; status?: TaskStatus };

function TaskBoard({ project, onlyMine, onShowAll }: { project: Project; onlyMine: boolean; onShowAll: () => void }) {
  const me = useMe();
  const toast = useToast();
  const { list, error, refresh, apply } = useTaskList(project.id);
  const members = useAsync<OrgMember[]>(() => tasksApi.members(project.orgId), [project.orgId]);
  const role = me.orgs.find((o) => o.id === project.orgId)?.role;
  const isManager = role === "owner" || role === "admin";

  // Açık form kendi kopyasıyla çalışır; arka plandaki yenileme yazılanları bozmaz.
  const [editor, setEditor] = useState<Editor | null>(null);
  const [toDelete, setToDelete] = useState<Task | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [allDone, setAllDone] = useState(false);

  // Kart sütun değiştirince basılan düğme kaybolur; odak kartın yeni yerine taşınır.
  const focusNext = useRef<{ id: string; scroll: boolean } | null>(null);
  useEffect(() => {
    const f = focusNext.current;
    if (!f) return;
    focusNext.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    document.getElementById(`task-${f.id}`)?.focus({ preventScroll: !f.scroll });
  }, [list]);

  const upsert = (task: Task) =>
    apply((xs) => (xs.some((x) => x.id === task.id) ? xs.map((x) => (x.id === task.id ? task : x)) : [task, ...xs]));

  async function run(e: MouseEvent, title: string, action: () => Promise<Task>, done: string) {
    const byKeyboard = e.detail === 0;
    try {
      const task = await action();
      setActionError(null);
      focusNext.current = { id: task.id, scroll: byKeyboard };
      upsert(task);
      toast(done);
    } catch (err) {
      setActionError(`“${title}”: ${errorMessage(err)}`);
      // Başkası üstlenmiş, değiştirmiş ya da silmiş olabilir: güncel durumu göster.
      if (err instanceof ApiError && [403, 404, 409].includes(err.status)) void refresh();
    }
  }

  async function remove() {
    if (!toDelete) return;
    const { id } = toDelete;
    setDeleting(true);
    setDeleteError(null);
    try {
      await tasksApi.remove(id);
    } catch (err) {
      // Zaten silinmişse amaç yerine gelmiştir.
      if (!(err instanceof ApiError && err.status === 404)) {
        setDeleteError(errorMessage(err));
        setDeleting(false);
        return;
      }
    }
    setDeleting(false);
    setToDelete(null);
    apply((xs) => xs.filter((x) => x.id !== id));
    toast("Görev silindi");
  }

  if (!list) {
    return error ? (
      <ErrorState message={error} onRetry={() => void refresh()} />
    ) : (
      <div className="card">
        <Loading rows={5} />
      </div>
    );
  }

  const shown = onlyMine ? list.tasks.filter((t) => t.assigneeUserId === me.user.id) : list.tasks;
  const newButton = (
    <Button variant="primary" icon="plus" onClick={() => setEditor({ task: null })}>
      Yeni görev
    </Button>
  );

  return (
    <section className="section" aria-labelledby="task-board">
      <div className="section-head task-head">
        <h2 id="task-board">{project.name}</h2>
        {newButton}
      </div>
      {actionError && (
        <div className="task-notice">
          <Alert tone="error">{actionError}</Alert>
          <Button size="sm" variant="ghost" onClick={() => setActionError(null)}>
            Kapat
          </Button>
        </div>
      )}
      {error && <p className="small muted">Liste yenilenemedi, gösterilenler eski olabilir. Birazdan yeniden denenecek.</p>}
      {list.truncated && <p className="small muted">Çok fazla görev var; en eski tamamlananlar listelenmiyor.</p>}

      {shown.length === 0 ? (
        <div className="card">
          {onlyMine && list.tasks.length > 0 ? (
            <Empty title="Size ait görev yok" action={<Button onClick={onShowAll}>Tüm görevleri göster</Button>}>
              Listeden bir görev üstlenince burada görünür.
            </Empty>
          ) : (
            <Empty title="Henüz görev yok" action={newButton}>
              İlk görevi siz ekleyin ya da bağlı aracınıza “bu işi görevlere böl” deyin.
            </Empty>
          )}
        </div>
      ) : (
        <div className="task-board">
          {TASK_STATUSES.map((status) => {
            const all = shown.filter((t) => t.status === status);
            const tasks = status === "done" && !allDone ? all.slice(0, DONE_PREVIEW) : all;
            return (
              <section key={status} className={`task-col task-col-${status}`} aria-labelledby={`task-col-${status}`}>
                <h3 id={`task-col-${status}`}>
                  {STATUS_LABELS[status]} <span className="muted">{formatNumber(all.length)}</span>
                </h3>
                {all.length === 0 ? (
                  <p className="small muted">Görev yok</p>
                ) : (
                  <ul className="task-list">
                    {tasks.map((t) => (
                      <TaskCard
                        key={t.id}
                        task={t}
                        myId={me.user.id}
                        isManager={isManager}
                        onRun={run}
                        onEdit={(preset) => setEditor({ task: t, status: preset })}
                        onDelete={() => setToDelete(t)}
                      />
                    ))}
                  </ul>
                )}
                {tasks.length < all.length && (
                  <Button size="sm" variant="ghost" onClick={() => setAllDone(true)}>
                    Tümünü göster ({formatNumber(all.length)})
                  </Button>
                )}
              </section>
            );
          })}
        </div>
      )}

      {editor && (
        <TaskDialog
          project={project}
          task={editor.task}
          initialStatus={editor.status}
          members={members.state.data ?? null}
          myId={me.user.id}
          isManager={isManager}
          onSaved={(task) => {
            upsert(task);
            setActionError(null);
            toast(editor.task ? "Görev güncellendi" : "Görev eklendi");
          }}
          onConflict={() => void refresh()}
          onClose={() => setEditor(null)}
        />
      )}
      <ConfirmDialog
        open={toDelete !== null}
        title="Bu görev silinsin mi?"
        confirmLabel="Görevi sil"
        busy={deleting}
        error={deleteError}
        onConfirm={() => void remove()}
        onClose={() => {
          setToDelete(null);
          setDeleteError(null);
        }}
      >
        {toDelete && `“${toDelete.title}” herkes için kalıcı olarak silinir.`}
      </ConfirmDialog>
    </section>
  );
}

function TaskCard({
  task: t,
  myId,
  isManager,
  onRun,
  onEdit,
  onDelete,
}: {
  task: Task;
  myId: string;
  isManager: boolean;
  onRun: (e: MouseEvent, title: string, action: () => Promise<Task>, done: string) => Promise<void>;
  onEdit: (status?: TaskStatus) => void;
  onDelete: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const mine = t.assigneeUserId === myId;
  const free = !t.assigneeUserId || !t.assigneeIsMember;

  /** Aynı ada sahip düğmeler ekran okuyucuda görev adıyla ayrışır. */
  const action = (label: string, call: () => Promise<Task>, done: string, primary = false) => (
    <Button
      size="sm"
      variant={primary ? "primary" : "default"}
      loading={busy === label}
      disabled={busy !== null}
      aria-label={`${label}: ${t.title}`}
      onClick={async (e) => {
        setBusy(label);
        await onRun(e, t.title, call, done);
        setBusy(null);
      }}
    >
      {label}
    </Button>
  );
  const claim = (label: string) => action(label, () => tasksApi.claim(t.id), "Görev sizde", true);
  const finish = () => action("Tamamla", () => tasksApi.update(t.id, { status: "done" }), "Görev tamamlandı");

  const longText = t.description !== null && (t.description.length > SHORT_DESCRIPTION || t.description.includes("\n"));

  return (
    <li id={`task-${t.id}`} className="task card" tabIndex={-1} aria-labelledby={`task-title-${t.id}`}>
      <div className="task-title">
        <h4 id={`task-title-${t.id}`}>{t.title}</h4>
        {t.priority !== "normal" && (
          <span className={`badge ${t.priority === "high" ? "badge-admin" : "badge-muted"}`}>
            <span className="sr-only">Öncelik: </span>
            {PRIORITY_LABELS[t.priority]}
          </span>
        )}
      </div>
      {t.description &&
        (longText ? (
          <details className="task-details">
            <summary>Açıklama</summary>
            <p className="task-text">{t.description}</p>
          </details>
        ) : (
          <p className="task-text">{t.description}</p>
        ))}
      {t.statusNote && (
        <p className="task-text task-note">
          <span className="muted">Not: </span>
          {t.statusNote}
        </p>
      )}
      <p className="small muted task-meta">
        <span className="task-who">
          {t.assigneeUserId ? (mine ? "Siz" : (t.assigneeName ?? "Başka bir üye")) : t.status !== "done" && "Kimsede değil"}
          {t.assigneeUserId && !t.assigneeIsMember && " (ekipten ayrıldı)"}
          {t.claimedByTool && ` · ${toolLabel(t.claimedByTool)}`}
        </span>
        <time dateTime={t.completedAt ?? t.updatedAt} title={formatDateTime(t.completedAt ?? t.updatedAt)}>
          {formatRelative(t.completedAt ?? t.updatedAt)}
        </time>
      </p>
      <div className="task-actions">
        {t.status === "todo" && (free || mine) && claim(mine ? "Başla" : "Üstlen")}
        {t.status === "blocked" && (free || mine) && claim(mine ? "Devam et" : "Üstlen")}
        {t.status === "in_progress" && free && claim("Üstlen")}
        {mine && t.status !== "done" && t.status !== "todo" && finish()}
        {mine && t.status === "in_progress" && (
          <Button size="sm" aria-label={`Takıldı: ${t.title}`} disabled={busy !== null} onClick={() => onEdit("blocked")}>
            Takıldı
          </Button>
        )}
        {t.assigneeUserId && t.status !== "done" && (mine || isManager) &&
          action("Bırak", () => tasksApi.release(t.id), "Görev bırakıldı")}
        {t.status === "done" && action("Yeniden aç", () => tasksApi.update(t.id, { status: "todo" }), "Görev yeniden açıldı")}
        <Button size="sm" variant="ghost" aria-label={`Düzenle: ${t.title}`} disabled={busy !== null} onClick={() => onEdit()}>
          Düzenle
        </Button>
        {(t.createdBy === myId || isManager) && (
          <Button size="sm" variant="ghost" aria-label={`Sil: ${t.title}`} disabled={busy !== null} onClick={onDelete}>
            Sil
          </Button>
        )}
      </div>
    </li>
  );
}

/** Oluşturma ve düzenleme penceresi. Düzenlemede yalnızca değişen alanlar gönderilir. */
function TaskDialog({
  project,
  task,
  initialStatus,
  members,
  myId,
  isManager,
  onSaved,
  onConflict,
  onClose,
}: {
  project: Project;
  task: Task | null;
  initialStatus?: TaskStatus;
  members: OrgMember[] | null;
  myId: string;
  isManager: boolean;
  onSaved: (task: Task) => void;
  onConflict: () => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const titleId = useId();
  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const [priority, setPriority] = useState<TaskPriority>(task?.priority ?? "normal");
  const [status, setStatus] = useState<TaskStatus>(initialStatus ?? task?.status ?? "todo");
  const [note, setNote] = useState(task?.statusNote ?? "");
  const [assignee, setAssignee] = useState(task?.assigneeUserId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (ref.current && !ref.current.open) ref.current.showModal();
    // "Takıldı" ile açıldıysa beklenen şey nedenidir.
    if (initialStatus) noteRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** close() odağı açan düğmeye verir; tarayıcının close olayı gecikebildiği için beklenmez. */
  const close = () => {
    ref.current?.close();
    onClose();
  };

  // Başkasının üstündeki görevin atamasını yalnızca o ya da yönetici değiştirebilir (sunucu kuralı).
  const assignLocked =
    task !== null && task.assigneeUserId !== null && task.assigneeIsMember && task.assigneeUserId !== myId && !isManager;
  const people = (members ?? []).filter((m) => m.status !== "suspended" || m.id === task?.assigneeUserId);
  const assigneeListed = !assignee || people.some((m) => m.id === assignee);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim() || busy) return;
    const next = {
      title: title.trim(),
      description: description.trim() || null,
      priority,
      assigneeUserId: assignee || null,
      ...(task ? { status, statusNote: note.trim() || null } : {}),
    } satisfies TaskInput;
    const body: TaskInput = task
      ? Object.fromEntries(Object.entries(next).filter(([k, v]) => v !== task[k as keyof Task]))
      : next;
    if (task && Object.keys(body).length === 0) {
      close();
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onSaved(task ? await tasksApi.update(task.id, body) : await tasksApi.create(project.id, body));
      close();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      if (err instanceof ApiError && [403, 404, 409].includes(err.status)) onConflict();
    }
  }

  return (
    <dialog
      ref={ref}
      className="dialog task-dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <form onSubmit={submit}>
        <div className="dialog-body">
          <h2 id={titleId}>{task ? "Görevi düzenle" : "Yeni görev"}</h2>
          {error && <Alert tone="error">{error}</Alert>}
          <Field label="Başlık">
            {(p) => (
              <input
                {...p}
                className="input"
                required
                maxLength={200}
                placeholder="Örn. Giriş ekranına hata mesajı ekle"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            )}
          </Field>
          <Field label="Açıklama (isteğe bağlı)" hint="Şifre ve anahtar yazmayın.">
            {(p) => (
              <textarea
                {...p}
                className="textarea"
                rows={5}
                maxLength={10_000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            )}
          </Field>
          <div className="task-fields">
            <Field label="Öncelik">
              {(p) => (
                <select {...p} className="select" value={priority} onChange={(e) => setPriority(e.target.value as TaskPriority)}>
                  {(["high", "normal", "low"] as const).map((v) => (
                    <option key={v} value={v}>
                      {PRIORITY_LABELS[v]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Atanan kişi" hint={assignLocked ? "Yalnızca üstlenen kişi ya da yönetici değiştirebilir." : undefined}>
              {(p) => (
                <select
                  {...p}
                  className="select"
                  value={assignee}
                  disabled={assignLocked || members === null}
                  onChange={(e) => setAssignee(e.target.value)}
                >
                  <option value="">Kimsede değil</option>
                  {!assigneeListed && <option value={assignee}>{task?.assigneeName ?? "Başka bir üye"}</option>}
                  {people.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.id === myId ? `${m.displayName} (siz)` : m.displayName}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            {task && (
              <Field label="Durum" hint={!assignee && status !== "in_progress" ? "Başlatmak için önce bir kişi atayın." : undefined}>
                {(p) => (
                  <select {...p} className="select" value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)}>
                    {TASK_STATUSES.map((v) => (
                      <option key={v} value={v} disabled={v === "in_progress" && !assignee}>
                        {STATUS_LABELS[v]}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            )}
          </div>
          {task && (
            <Field label="Durum notu (isteğe bağlı)" hint="Örn. neden takıldığı ya da sonucun nerede olduğu.">
              {(p) => (
                <textarea
                  {...p}
                  ref={noteRef}
                  className="textarea"
                  rows={2}
                  maxLength={2000}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              )}
            </Field>
          )}
        </div>
        <div className="dialog-actions">
          <Button onClick={close} disabled={busy}>
            Vazgeç
          </Button>
          <Button type="submit" variant="primary" loading={busy} disabled={!title.trim()}>
            {task ? "Kaydet" : "Görevi ekle"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
