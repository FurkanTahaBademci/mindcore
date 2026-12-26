/** Projenin ortak görev listesi: istek şemaları. */
import { z } from "zod";

export const TASK_STATUSES = ["todo", "in_progress", "blocked", "done"] as const;
export const TaskStatus = z.enum(TASK_STATUSES);
export type TaskStatus = z.infer<typeof TaskStatus>;

export const TASK_PRIORITIES = ["low", "normal", "high"] as const;
export const TaskPriority = z.enum(TASK_PRIORITIES);
export type TaskPriority = z.infer<typeof TaskPriority>;

export const TASK_TITLE_MAX = 200;
export const TASK_DESCRIPTION_MAX = 10_000;
export const TASK_NOTE_MAX = 2_000;

/** PostgreSQL text alanı NUL karakteri kabul etmez; 500 yerine anlaşılır 400 dönsün. */
const noNul = (s: string) => !s.includes("\u0000");
const NUL_MESSAGE = "Metin geçersiz karakter (NUL) içeriyor";

export const TaskTitle = z.string().trim().min(1).max(TASK_TITLE_MAX).refine(noNul, NUL_MESSAGE);
export const TaskDescription = z.string().trim().max(TASK_DESCRIPTION_MAX).refine(noNul, NUL_MESSAGE);
export const TaskNote = z.string().trim().max(TASK_NOTE_MAX).refine(noNul, NUL_MESSAGE);
/** Aracın kendi bildirdiği ad (ör. claude-code); doğrulanmaz, yalnızca çakışmayı fark etmek içindir. */
export const TaskTool = z.string().trim().min(1).max(40).refine(noNul, NUL_MESSAGE);

export const CreateTaskInput = z.object({
  title: TaskTitle,
  description: TaskDescription.nullish(),
  priority: TaskPriority.default("normal"),
  assigneeUserId: z.uuid().nullish(),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInput>;

export const UpdateTaskInput = z
  .object({
    title: TaskTitle.optional(),
    description: TaskDescription.nullable().optional(),
    status: TaskStatus.optional(),
    priority: TaskPriority.optional(),
    statusNote: TaskNote.nullable().optional(),
    assigneeUserId: z.uuid().nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), "Değiştirilecek en az bir alan verin");
export type UpdateTaskInput = z.infer<typeof UpdateTaskInput>;

export const ClaimTaskInput = z.object({
  tool: TaskTool.nullish(),
  /** Yalnızca kullanıcının kendi görevini başka bir aracından devralması içindir. */
  force: z.boolean().default(false),
});
export type ClaimTaskInput = z.infer<typeof ClaimTaskInput>;

/** `open`: tamamlanmamış tüm görevler. */
export const TaskStatusFilter = z.enum(["open", ...TASK_STATUSES]);
export type TaskStatusFilter = z.infer<typeof TaskStatusFilter>;

export const ListTasksQuery = z.object({
  status: TaskStatusFilter.optional(),
  assignee: z.enum(["me", "none"]).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(300),
});
export type ListTasksQuery = z.infer<typeof ListTasksQuery>;
