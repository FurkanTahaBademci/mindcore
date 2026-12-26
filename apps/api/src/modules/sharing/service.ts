import {
  assertCanWrite,
  BadRequest,
  NotFound,
  redactSecrets,
  type AccessContext,
  type ShareMemoryInput,
} from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Deps } from "../../deps.ts";

/** Kayıt paylaşımı ve yorumlar (docs/SHARING.md). */
export function sharingService(deps: Deps) {
  const { db } = deps;

  return {
    /**
     * Kaydın kapsamını değiştirir; yalnızca sahibi. Başkaları için kayıt yokmuş gibi 404 döner.
     * Ekip kapsamı, kaydın organizasyonundaki bir ekibin üyesi olmayı gerektirir.
     */
    async share(ctx: AccessContext, id: string, input: ShareMemoryInput) {
      const notFound = () => new NotFound("Kayıt bulunamadı veya paylaşımını değiştirme yetkiniz yok");
      const orgId = await repo.getOwnedMemoryOrg(db, ctx.userId, id);
      if (!orgId) throw notFound();
      assertCanWrite(ctx, orgId, input.scope, input.teamId);
      const memory = await repo.updateMemorySharing(db, ctx.userId, id, {
        scope: input.scope,
        teamId: input.scope === "team" ? input.teamId! : null,
      });
      if (!memory) throw notFound();
      // Yanıt GET /v1/memories/:id ile aynı biçimdedir (ownerName dahil).
      const names = await repo.displayNames(db, [ctx.userId]);
      return { ...memory, ownerName: names.get(ctx.userId) ?? null };
    },

    async listComments(ctx: AccessContext, memoryId: string) {
      if (!(await repo.getVisibleMemory(db, ctx, memoryId))) throw new NotFound("Kayıt bulunamadı");
      return repo.listMemoryComments(db, ctx, memoryId);
    },

    /** Kaydı görebilen herkes yorum yazabilir. Gizli bilgiler saklanmadan önce maskelenir. */
    async addComment(ctx: AccessContext, memoryId: string, raw: string) {
      // PostgreSQL metni NUL karakteri taşıyamaz.
      const { text, redactions } = redactSecrets(raw.replaceAll("\0", "").trim());
      if (!text) throw new BadRequest("Yorum boş olamaz");
      const comment = await repo.insertMemoryComment(db, ctx, memoryId, text);
      if (!comment) throw new NotFound("Kayıt bulunamadı");
      return { ...comment, redactions };
    },

    async removeComment(ctx: AccessContext, memoryId: string, commentId: string) {
      if (!(await repo.softDeleteMemoryComment(db, ctx, memoryId, commentId))) {
        throw new NotFound("Yorum bulunamadı veya silme yetkiniz yok");
      }
    },
  };
}
