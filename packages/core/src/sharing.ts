import { z } from "zod";
import { Scope } from "./schemas.ts";

/** Kayıt paylaşımı ve yorumlar: istek şemaları. */

/** PATCH /v1/memories/:id/sharing. teamId yalnızca ekip kapsamında ve orada zorunludur. */
export const ShareMemoryInput = z
  .object({ scope: Scope, teamId: z.uuid().optional() })
  .refine((v) => v.scope !== "team" || v.teamId !== undefined, {
    path: ["teamId"],
    message: "Ekip kapsamı için teamId gerekli",
  })
  .refine((v) => v.scope === "team" || v.teamId === undefined, {
    path: ["teamId"],
    message: "teamId yalnızca ekip kapsamında verilebilir",
  });
export type ShareMemoryInput = z.infer<typeof ShareMemoryInput>;

export const COMMENT_MAX_LENGTH = 4000;
export const CommentContent = z.string().trim().min(1).max(COMMENT_MAX_LENGTH);

export const AddCommentInput = z.object({ content: CommentContent });
export type AddCommentInput = z.infer<typeof AddCommentInput>;
