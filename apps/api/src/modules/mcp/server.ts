import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { BadRequest, MemoryKind, Scope, SearchMode, type AccessContext } from "@mindcore/core";
import { CaptureMessagesInput, CaptureMessagesOutput, captureMessages } from "./capture.ts";
import type { Deps } from "../../deps.ts";
import { memoryService } from "../memory/service.ts";
import { projectsService } from "../projects/service.ts";

const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

/** Kullanıcının tek org'u varsa onu varsayılan yap; birden fazlaysa açıkça istenir. */
function defaultOrg(ctx: AccessContext, orgId?: string): string {
  if (orgId) return orgId;
  if (ctx.orgs.size === 1) return [...ctx.orgs.keys()][0]!;
  throw new BadRequest("Birden fazla organizasyonunuz var; orgId belirtin (list_projects ile görebilirsiniz)");
}

/**
 * MCP araçları. Her istek için kimliği doğrulanmış kullanıcının yetki bağlamıyla
 * yeni bir sunucu örneği oluşturulur; araçlar REST ile aynı servisleri kullanır,
 * böylece yetki kuralları tek yerde kalır.
 */
export function createMcpServer(deps: Deps, ctx: AccessContext): McpServer {
  const memory = memoryService(deps);
  const projects = projectsService(deps);
  const server = new McpServer({ name: "mindcore", version: "0.1.0" });

  server.registerTool(
    "get_context",
    {
      title: "Proje bağlamı getir",
      description:
        "Soruyla ilgili geçmiş kararları, kodları ve konuşmaları token bütçesine sığacak şekilde getirir. " +
        "Yeni bir göreve başlarken veya önceki bir karar sorulduğunda önce bunu çağırın.",
      inputSchema: {
        query: z.string().min(1).describe("Ne arandığı, doğal dilde veya anahtar kelimelerle"),
        projectId: z.uuid().optional(),
        tokenBudget: z.number().int().min(100).max(32000).optional(),
      },
    },
    async (args) => {
      const res = await memory.context(ctx, { ...args, limit: 20, mode: "hybrid" }, "mcp");
      return {
        content: [
          { type: "text", text: res.context || "İlgili kayıt bulunamadı." },
          { type: "text", text: `usage: ${JSON.stringify(res.usage)}` },
        ],
      };
    },
  );

  server.registerTool(
    "search_memory",
    {
      title: "Hafızada ara",
      description: "Hafızada anlamca ve kelimeyle arar, kısa özetler döndürür. Tam içerik için get_memory kullanın.",
      inputSchema: {
        query: z.string().min(1),
        projectId: z.uuid().optional(),
        kinds: z.array(MemoryKind).optional(),
        limit: z.number().int().min(1).max(50).optional(),
        mode: z.enum(SearchMode).optional().describe("hybrid (varsayılan), keyword veya semantic"),
      },
    },
    async (args) =>
      json(await memory.search(ctx, { ...args, limit: args.limit ?? 10, mode: args.mode ?? "hybrid" })),
  );

  server.registerTool(
    "get_memory",
    {
      title: "Kaydı getir",
      description: "Bir hafıza kaydının tam içeriğini döndürür.",
      inputSchema: { id: z.uuid() },
    },
    async ({ id }) => json(await memory.get(ctx, id)),
  );

  server.registerTool(
    "save_memory",
    {
      title: "Hafızaya kaydet",
      description:
        "Önemli bir kararı, notu veya kod parçasını kalıcı hafızaya kaydeder. " +
        "Kullanıcı açıkça istediğinde veya önemli bir teknik karar alındığında kullanın.",
      inputSchema: {
        kind: MemoryKind,
        title: z.string().max(300),
        content: z.string().min(1),
        scope: Scope.optional().describe("personal (varsayılan), team veya org"),
        orgId: z.uuid().optional(),
        projectId: z.uuid().optional(),
        teamId: z.uuid().optional(),
        filePath: z.string().optional(),
        tags: z.array(z.string()).optional(),
      },
    },
    async (args) => {
      const { orgId, projectId, ...item } = args;
      let org = orgId;
      if (!org && projectId) org = (await projects.getAccessible(ctx, projectId)).orgId;
      const res = await memory.ingest(ctx, {
        orgId: defaultOrg(ctx, org),
        projectId,
        platform: "mcp",
        items: [{ ...item, scope: item.scope ?? "personal", tags: item.tags ?? [], metadata: {} }],
      });
      return json({ saved: res.ids, redactions: res.redactions });
    },
  );

  server.registerTool(
    "capture_messages",
    {
      title: "Konuşma mesajlarını kaydet (otomatik kayıt kancaları)",
      description:
        "Yalnızca istemci tarafı otomatik kayıt kancaları içindir (Claude Code, Codex, Cursor eklentileri); " +
        "model bunu çağırmamalı — tek bir bilgiyi kaydetmek için save_memory kullanın. " +
        "REST /v1/memories/batch ile aynı kurallar: gizli bilgi maskeleme ve tekilleştirme. " +
        "Metin çıktısı her zaman '{}'; sayılar structuredContent içindedir.",
      inputSchema: CaptureMessagesInput,
      outputSchema: CaptureMessagesOutput,
    },
    async (args) => {
      const counts = await captureMessages(deps, ctx, args);
      // Kanca çıktısı modele eklenebileceğinden metin boş nesnedir; düzyazı döndürülmez.
      return { content: [{ type: "text" as const, text: "{}" }], structuredContent: counts };
    },
  );

  server.registerTool(
    "list_projects",
    {
      title: "Projeleri listele",
      description: "Erişebildiğiniz projeleri ve organizasyonları listeler.",
      inputSchema: {},
    },
    async () => json(await projects.list(ctx)),
  );

  return server;
}
