import { createHash } from "node:crypto";
import { z } from "zod";
import { BadRequest, Platform, Scope, type AccessContext } from "@mindcore/core";
import { findPersonalOrgId } from "@mindcore/db";
import type { Deps } from "../../deps.ts";
import { memoryService } from "../memory/service.ts";
import { projectsService } from "../projects/service.ts";

/** Tek mesajın saklanan en fazla uzunluğu; fazlası kesilir (kanca çıktısı hata vermemeli). */
const MAX_CONTENT = 8_000;

/**
 * capture_messages girdi şeması. İstemci kancaları değişken yerine boş dize veya "null"
 * gönderebilir; bunlar hata değil, atlanan kayıttır.
 */
export const CaptureMessagesInput = {
  platform: Platform,
  sessionExternalId: z.string().min(1).max(300),
  orgId: z.uuid().optional().describe("Verilmezse projenin org'u, o da yoksa kullanıcının kişisel org'u"),
  projectId: z.uuid().optional(),
  scope: Scope.optional().describe("personal (varsayılan), team veya org"),
  items: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(1_000_000).nullable().optional(),
        sourceRef: z.string().max(300).nullable().optional(),
        occurredAt: z.string().max(64).nullable().optional(),
      }),
    )
    .min(1)
    .max(200),
};

export const CaptureMessagesOutput = { inserted: z.number().int(), skipped: z.number().int() };

type Args = z.infer<z.ZodObject<typeof CaptureMessagesInput>>;

const isoOrUndefined = (v: string | null | undefined) =>
  v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : undefined;

/**
 * Otomatik kayıt: REST /v1/memories/batch ile aynı servis yolu (yetki, gizli bilgi maskeleme,
 * (kullanıcı, platform, sourceRef) tekilleştirme). Vektörler eşzamanlı üretilmez; işçi sonradan yapar.
 */
export async function captureMessages(deps: Deps, ctx: AccessContext, args: Args) {
  const memory = memoryService(deps);
  let orgId = args.orgId;
  if (!orgId && args.projectId) orgId = (await projectsService(deps).getAccessible(ctx, args.projectId)).orgId;
  if (!orgId) orgId = (await findPersonalOrgId(deps.db, ctx.userId)) ?? soleOrg(ctx);

  let skipped = 0;
  const items = [];
  for (const m of args.items) {
    const content = (m.content ?? "").trim().slice(0, MAX_CONTENT);
    if (!content || content === "null" || content === "undefined") {
      skipped++;
      continue;
    }
    // Kancalar sourceRef göndermez: oturum + rol + içerikten türetilir; böylece çift tetiklenen
    // Stop/UserPromptSubmit, (kullanıcı, platform, source_ref) tekilliğiyle atlanır.
    const sourceRef =
      m.sourceRef && m.sourceRef !== "null"
        ? m.sourceRef
        : "h:" + createHash("sha256").update(`${args.sessionExternalId}|${m.role}|${content}`).digest("hex");
    items.push({
      kind: "message" as const,
      scope: args.scope ?? ("personal" as const),
      title: m.role === "user" ? "Kullanıcı" : "Asistan",
      content,
      tags: [],
      metadata: { role: m.role },
      sourceRef,
      occurredAt: isoOrUndefined(m.occurredAt),
    });
  }
  if (items.length === 0) return { inserted: 0, skipped };

  const res = await memory.ingest(ctx, {
    orgId,
    projectId: args.projectId,
    platform: args.platform,
    session: { externalId: args.sessionExternalId },
    items,
  });
  return { inserted: res.inserted, skipped: skipped + res.skipped };
}

function soleOrg(ctx: AccessContext): string {
  if (ctx.orgs.size === 1) return [...ctx.orgs.keys()][0]!;
  throw new BadRequest("Kişisel organizasyon bulunamadı; orgId belirtin");
}
