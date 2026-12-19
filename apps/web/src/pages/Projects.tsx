import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { api, errorMessage, type Org, type Project } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatDate, ROLE_LABELS, slugify } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { CaptureInstructions } from "../components/Capture.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, Empty, ErrorState, Field, Loading, useToast } from "../components/ui.tsx";

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

/** Proje oluşturma formu; kurulum rehberinde de kullanılır. */
export function ProjectForm({ orgs, onCreated, compact }: { orgs: Org[]; onCreated: (p: Project) => void; compact?: boolean }) {
  const [orgId, setOrgId] = useState(orgs[0]?.id ?? "");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [repoUrl, setRepoUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const effectiveSlug = slugTouched ? slug : slugify(name);
  const slugError =
    effectiveSlug && (effectiveSlug.length < 2 || !SLUG_RE.test(effectiveSlug))
      ? "En az 2 karakter; küçük harf, rakam ve '-' kullanılabilir, harf ya da rakamla başlamalı."
      : null;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!orgId || !name.trim() || !effectiveSlug || slugError) return;
    setBusy(true);
    setError(null);
    try {
      const p = await api.createProject({
        orgId,
        name: name.trim(),
        slug: effectiveSlug,
        ...(repoUrl.trim() ? { repoUrl: repoUrl.trim() } : {}),
      });
      setName("");
      setSlug("");
      setSlugTouched(false);
      setRepoUrl("");
      onCreated(p);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (orgs.length === 0) {
    return <Alert tone="warn">Proje oluşturmak için bir organizasyona üye olmanız gerekir. Yöneticinizle görüşün.</Alert>;
  }

  return (
    <form className={compact ? "form" : "card card-pad form"} onSubmit={submit}>
      {error && <Alert tone="error">{error}</Alert>}
      <div className="form-grid">
        {orgs.length > 1 && (
          <Field label="Organizasyon">
            {(p) => (
              <select {...p} className="select" value={orgId} onChange={(e) => setOrgId(e.target.value)}>
                {orgs.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            )}
          </Field>
        )}
        <Field label="Proje adı">
          {(p) => (
            <input
              {...p}
              className="input"
              required
              maxLength={120}
              placeholder="Örn. Ödeme servisi"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <Field label="Kısa ad" hint="Adresler ve yapılandırma için." error={slugError}>
          {(p) => (
            <input
              {...p}
              className="input mono"
              required
              maxLength={64}
              placeholder="odeme-servisi"
              value={effectiveSlug}
              onChange={(e) => {
                setSlugTouched(true);
                setSlug(e.target.value.toLowerCase());
              }}
            />
          )}
        </Field>
        {!compact && (
          <Field label="Depo adresi (isteğe bağlı)">
            {(p) => (
              <input
                {...p}
                className="input"
                type="url"
                maxLength={500}
                placeholder="https://github.com/ekip/odeme-servisi"
                value={repoUrl}
                onChange={(e) => setRepoUrl(e.target.value)}
              />
            )}
          </Field>
        )}
      </div>
      <div className="form-actions">
        <Button type="submit" variant="primary" icon="plus" loading={busy} disabled={!name.trim() || !!slugError}>
          Proje oluştur
        </Button>
      </div>
    </form>
  );
}

export function Projects() {
  useTitle("Projeler");
  const me = useMe();
  const toast = useToast();
  const projects = useAsync<Project[]>(() => api.projects(), []);
  const [showForm, setShowForm] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const s = projects.state;
  return (
    <div className="page">
      <PageHead
        title="Projeler"
        lede="Kayıtları projelere bağlamak aramayı daraltır ve araçların doğru bağlamı bulmasını kolaylaştırır."
        actions={
          !showForm && (
            <Button variant="primary" icon="plus" onClick={() => setShowForm(true)}>
              Yeni proje
            </Button>
          )
        }
      />

      {showForm && (
        <section className="section" aria-labelledby="new-project">
          <div className="section-head">
            <h2 id="new-project">Yeni proje</h2>
            <Button size="sm" variant="ghost" onClick={() => setShowForm(false)}>
              Kapat
            </Button>
          </div>
          <ProjectForm
            orgs={me.orgs}
            onCreated={(p) => {
              projects.setData((xs) => [p, ...xs]);
              setShowForm(false);
              setOpenId(p.id);
              toast(`“${p.name}” oluşturuldu`);
            }}
          />
        </section>
      )}

      {s.status === "error" ? (
        <ErrorState message={s.error} onRetry={projects.reload} />
      ) : s.status === "loading" ? (
        <div className="card">
          <Loading rows={4} />
        </div>
      ) : s.data.length === 0 ? (
        <div className="card">
          <Empty
            title="Henüz proje yok"
            action={
              !showForm && (
                <Button variant="primary" icon="plus" onClick={() => setShowForm(true)}>
                  İlk projeyi oluştur
                </Button>
              )
            }
          >
            Proje olmadan da kayıt tutulabilir; ama her depoyu bir projeye bağlamak aramaları ve bağlamı netleştirir.
          </Empty>
        </div>
      ) : (
        me.orgs.map((org) => {
          const list = s.data.filter((p) => p.orgId === org.id);
          if (list.length === 0) return null;
          return (
            <section key={org.id} className="section" aria-label={org.name}>
              <div className="section-head">
                <h2>{org.name}</h2>
                {org.role && <span className="muted small">Rolünüz: {ROLE_LABELS[org.role] ?? org.role}</span>}
              </div>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Proje</th>
                      <th scope="col">Kısa ad</th>
                      <th scope="col">Oluşturulma</th>
                      <th scope="col" className="actions">
                        <span className="sr-only">İşlemler</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((p) => (
                      <ProjectRow
                        key={p.id}
                        project={p}
                        open={openId === p.id}
                        onToggle={() => setOpenId((x) => (x === p.id ? null : p.id))}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}

function ProjectRow({ project: p, open, onToggle }: { project: Project; open: boolean; onToggle: () => void }) {
  return (
    <>
      <tr>
        <td>
          <div style={{ fontWeight: 600 }}>{p.name}</div>
          {p.repoUrl && <div className="small muted" style={{ overflowWrap: "anywhere" }}>{p.repoUrl}</div>}
        </td>
        <td>
          <code>{p.slug}</code>
        </td>
        <td className="muted" data-label="Oluşturulma">{formatDate(p.createdAt)}</td>
        <td className="actions">
          <Link className="btn btn-sm btn-ghost" to={`/memories?project=${p.id}`}>
            Kayıtlar
          </Link>
          <Link className="btn btn-sm btn-ghost" to={`/projects/${p.id}/graph`}>
            Kod grafiği
          </Link>
          <Button size="sm" aria-expanded={open} onClick={onToggle}>
            {open ? "Gizle" : "Otomatik kaydetmeyi aç"}
          </Button>
        </td>
      </tr>
      {open && (
        <tr>
          <td colSpan={4} style={{ background: "var(--surface-2)" }}>
            <div className="stack">
              <p className="small muted">
                Bu projede oturumları kaydetmek için kullandığınız aracı seçin. Parçalarda bu projenin kimliği hazır:{" "}
                <code>{p.id}</code>. <code>scope</code> değerini <code>team</code> ya da <code>org</code> yaparak kayıtları
                paylaşabilirsiniz.
              </p>
              <CaptureInstructions projectId={p.id} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
