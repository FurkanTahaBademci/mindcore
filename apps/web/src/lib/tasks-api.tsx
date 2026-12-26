/** Ortak proje görevleri: tipler, çağrılar ve sessiz yenilenen liste. Sözleşme: docs/TASKS.md. */
import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, errorMessage, request, type UserStatus } from "./api.tsx";
import { PLATFORM_LABELS } from "./format.tsx";

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export type TaskPriority = "low" | "normal" | "high";

export interface Task {
  id: string;
  orgId: string;
  projectId: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeUserId: string | null;
  assigneeName: string | null;
  /** Atanan kişi hâlâ organizasyonun üyesi mi. */
  assigneeIsMember: boolean;
  /** Görevi üstlenen aracın kendi bildirdiği ad. */
  claimedByTool: string | null;
  statusNote: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface TaskList {
  tasks: Task[];
  truncated: boolean;
}

export interface OrgMember {
  id: string;
  displayName: string;
  status: UserStatus;
}

export interface TaskInput {
  title?: string;
  description?: string | null;
  priority?: TaskPriority;
  status?: TaskStatus;
  statusNote?: string | null;
  assigneeUserId?: string | null;
}

export const STATUS_LABELS: Record<TaskStatus, string> = {
  todo: "Yapılacak",
  in_progress: "Devam ediyor",
  blocked: "Takıldı",
  done: "Tamamlandı",
};

export const PRIORITY_LABELS: Record<TaskPriority, string> = { low: "Düşük", normal: "Normal", high: "Yüksek" };

const TOOL_LABELS: Record<string, string> = { ...PLATFORM_LABELS, vscode: "VS Code", "vs-code": "VS Code" };
export const toolLabel = (tool: string) => TOOL_LABELS[tool] ?? tool;

const enc = encodeURIComponent;
const LIST_LIMIT = 500;

export const tasksApi = {
  list: (projectId: string) =>
    request<TaskList>("GET", `/v1/projects/${enc(projectId)}/tasks?limit=${LIST_LIMIT}`),
  create: (projectId: string, body: TaskInput) =>
    request<Task>("POST", `/v1/projects/${enc(projectId)}/tasks`, { body }),
  update: (id: string, body: TaskInput) => request<Task>("PATCH", `/v1/tasks/${enc(id)}`, { body }),
  claim: (id: string) => request<Task>("POST", `/v1/tasks/${enc(id)}/claim`, { body: {} }),
  release: (id: string) => request<Task>("POST", `/v1/tasks/${enc(id)}/release`),
  remove: (id: string) => request<void>("DELETE", `/v1/tasks/${enc(id)}`),
  members: (orgId: string) => request<OrgMember[]>("GET", `/v1/orgs/${enc(orgId)}/members`),
};

const REFRESH_MS = 20_000;

/**
 * Projenin görev listesi. Sekme görünürken ~20 saniyede bir ve pencere öne gelince sessizce
 * yenilenir: eldeki liste ekranda kalır, yükleniyor durumuna dönülmez.
 */
export function useTaskList(projectId: string) {
  const [list, setList] = useState<TaskList | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Sıra numarası: değişiklikten önce başlamış bir yenileme, yeni durumu eskisiyle ezmesin.
  const seq = useRef(0);
  const lastStart = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++seq.current;
    lastStart.current = Date.now();
    try {
      const next = await tasksApi.list(projectId);
      if (id !== seq.current) return;
      setList(next);
      setError(null);
    } catch (err) {
      if (id !== seq.current) return;
      // Projeye erişim kalktıysa eski liste gösterilmez.
      if (err instanceof ApiError && (err.status === 404 || err.status === 403)) setList(null);
      setError(errorMessage(err));
    }
  }, [projectId]);

  /** Sunucunun döndürdüğü değişikliği hemen uygular, ardından sırayı sunucudan tazeler. */
  const apply = useCallback(
    (update: (tasks: Task[]) => Task[]) => {
      setList((l) => (l ? { ...l, tasks: update(l.tasks) } : l));
      void refresh();
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
    const tick = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    // Sekme değişiminde focus ve visibilitychange birlikte gelir; tek istek yeter.
    const onFront = () => {
      if (Date.now() - lastStart.current > 1000) tick();
    };
    const timer = setInterval(tick, REFRESH_MS);
    window.addEventListener("focus", onFront);
    document.addEventListener("visibilitychange", onFront);
    return () => {
      seq.current++;
      clearInterval(timer);
      window.removeEventListener("focus", onFront);
      document.removeEventListener("visibilitychange", onFront);
    };
  }, [refresh]);

  return { list, error, refresh, apply };
}
