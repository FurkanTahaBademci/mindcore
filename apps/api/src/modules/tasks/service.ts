import {
  BadRequest,
  Conflict,
  Forbidden,
  NotFound,
  redactSecrets,
  TASK_DESCRIPTION_MAX,
  TASK_NOTE_MAX,
  TASK_TITLE_MAX,
  type AccessContext,
  type ClaimTaskInput,
  type CreateTaskInput,
  type ListTasksQuery,
  type UpdateTaskInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { projectsService } from "../projects/service.ts";

/** Maskeleme metni uzatabilir; sütun sınırı aşılmasın. */
const clean = (text: string, max: number) => redactSecrets(text).text.slice(0, max);
/** Boş metin "yok" demektir. */
const cleanOptional = (text: string | null | undefined, max: number) => (text ? clean(text, max) : null);

/** "Claude Code" ile "claude-code" aynı araç sayılsın. */
const normalizeTool = (tool: string | null | undefined) =>
  tool ? tool.trim().toLowerCase().replace(/[\s_]+/g, "-") : null;

const isManager = (ctx: AccessContext, orgId: string) => {
  const role = ctx.orgs.get(orgId);
  return role === "owner" || role === "admin";
};

const assigneeLabel = (t: repo.ProjectTask) => t.assigneeName ?? "başka bir üye";

export function tasksService(deps: Deps) {
  const { db } = deps;
  const projects = projectsService(deps);

  /** Başka org'un görevi ile var olmayan görev aynı 404'ü alır. */
  async function getAccessible(ctx: AccessContext, id: string): Promise<repo.ProjectTask> {
    const task = await repo.getTask(db, id);
    if (!task || !ctx.orgs.has(task.orgId)) throw new NotFound("Görev bulunamadı");
    return task;
  }

  async function assertAssignable(orgId: string, userId: string) {
    if (!(await repo.isOrgMember(db, orgId, userId))) {
      throw new BadRequest("Atanacak kişi bu organizasyonun üyesi değil");
    }
  }

  return {
    get: getAccessible,

    async list(ctx: AccessContext, projectId: string, query: ListTasksQuery) {
      const project = await projects.getAccessible(ctx, projectId);
      const rows = await repo.listTasks(db, project.id, {
        status: query.status,
        assigneeUserId: query.assignee === "me" ? ctx.userId : query.assignee === "none" ? null : undefined,
        limit: query.limit + 1,
      });
      return { tasks: rows.slice(0, query.limit), truncated: rows.length > query.limit };
    },

    async create(ctx: AccessContext, projectId: string, input: CreateTaskInput) {
      const project = await projects.getAccessible(ctx, projectId);
      if (input.assigneeUserId) await assertAssignable(project.orgId, input.assigneeUserId);
      return repo.createTask(db, {
        orgId: project.orgId,
        projectId: project.id,
        title: clean(input.title, TASK_TITLE_MAX),
        description: cleanOptional(input.description, TASK_DESCRIPTION_MAX),
        priority: input.priority,
        assigneeUserId: input.assigneeUserId ?? null,
        createdBy: ctx.userId,
      });
    },

    async update(ctx: AccessContext, id: string, input: UpdateTaskInput) {
      const task = await getAccessible(ctx, id);
      const patch: repo.TaskPatch = { status: input.status, priority: input.priority };
      if (input.title !== undefined) patch.title = clean(input.title, TASK_TITLE_MAX);
      if (input.description !== undefined) patch.description = cleanOptional(input.description, TASK_DESCRIPTION_MAX);
      if (input.statusNote !== undefined) patch.statusNote = cleanOptional(input.statusNote, TASK_NOTE_MAX);

      const reassigns = input.assigneeUserId !== undefined && input.assigneeUserId !== task.assigneeUserId;
      if (reassigns) {
        // Üstlenilmiş işi başkasının elinden almak, bırakma (release) ile aynı yetkiyi ister.
        if (task.assigneeIsMember && task.assigneeUserId !== ctx.userId && !isManager(ctx, task.orgId)) {
          throw new Forbidden(`Görev ${assigneeLabel(task)} üzerinde; atamayı yalnızca o ya da bir yönetici değiştirebilir`);
        }
        if (input.assigneeUserId) await assertAssignable(task.orgId, input.assigneeUserId);
        patch.assigneeUserId = input.assigneeUserId;
        patch.claimedByTool = null;
        // Sahipsiz kalan ya da el değiştiren iş, yeni sahibi üstlenene kadar başlamamış sayılır.
        if (task.status === "in_progress" && !input.status) patch.status = "todo";
      }

      const assignee = reassigns ? input.assigneeUserId : task.assigneeUserId;
      const starts = input.status === "in_progress" && task.status !== "in_progress";
      // Sürmekte olan işin her zaman bir sahibi olur; yoksa iki kişi aynı işe başlayabilir.
      if (input.status === "in_progress" && !assignee && (starts || reassigns)) {
        throw new Conflict("Görev kimsede değil. Başlamak için önce görevi üstlenin");
      }
      if (patch.status === "todo") patch.claimedByTool = null;

      const updated = await repo.updateTask(
        db,
        id,
        patch,
        reassigns || starts ? { userId: task.assigneeUserId } : undefined,
      );
      if (updated) return updated;
      await getAccessible(ctx, id); // bu arada silindiyse 404
      throw new Conflict("Görevin ataması bu arada değişti; yenileyip tekrar deneyin");
    },

    async claim(ctx: AccessContext, id: string, input: ClaimTaskInput) {
      await getAccessible(ctx, id);
      const claimed = await repo.claimTask(db, {
        id,
        userId: ctx.userId,
        tool: normalizeTool(input.tool),
        force: input.force,
      });
      if (claimed) return claimed;
      // Neden olmadığını güncel satırdan söyle.
      const now = await getAccessible(ctx, id);
      if (now.status === "done") throw new Conflict("Görev tamamlanmış; üstlenilemez");
      if (now.assigneeUserId === ctx.userId) {
        throw new Conflict(
          `Bu görev sizde ve başka bir aracınızda sürüyor: ${now.claimedByTool ?? "bilinmeyen araç"}. ` +
            "Oradaki iş bittiyse force ile devralabilirsiniz",
        );
      }
      if (now.assigneeUserId) throw new Conflict(`Görev şu anda ${assigneeLabel(now)} üzerinde`);
      throw new Conflict("Görev bu arada değişti; yenileyip tekrar deneyin");
    },

    async release(ctx: AccessContext, id: string) {
      const task = await getAccessible(ctx, id);
      const asManager = isManager(ctx, task.orgId);
      const released = await repo.releaseTask(db, { id, userId: ctx.userId, asManager });
      if (released) return released;
      const now = await getAccessible(ctx, id);
      if (now.assigneeUserId && now.assigneeUserId !== ctx.userId && !asManager) {
        throw new Forbidden("Görevi yalnızca üstlenen kişi ya da bir organizasyon yöneticisi bırakabilir");
      }
      if (now.status === "done") throw new Conflict("Tamamlanmış görev bırakılamaz; önce durumunu değiştirin");
      throw new Conflict("Görev zaten kimsede değil");
    },

    async remove(ctx: AccessContext, id: string): Promise<void> {
      const task = await getAccessible(ctx, id);
      if (task.createdBy !== ctx.userId && !isManager(ctx, task.orgId)) {
        throw new Forbidden("Görevi yalnızca oluşturan kişi ya da bir organizasyon yöneticisi silebilir");
      }
      await repo.deleteTask(db, id);
    },
  };
}
