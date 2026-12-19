import type { FastifyPluginAsync } from "fastify";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { Deps } from "../../deps.ts";
import { createMcpServer } from "./server.ts";
import { mcpAuthChallenge } from "../oauth/routes.ts";

/**
 * MCP Streamable HTTP uç noktası (durumsuz mod). Claude Code, Codex, Cursor ve
 * Antigravity aynı URL'ye "Authorization: Bearer <anahtar>" başlığıyla bağlanır.
 */
export const mcpModule =
  (deps: Deps): FastifyPluginAsync =>
  async (app) => {
    // 401'lerde OAuth keşfi için WWW-Authenticate (RFC 9728 §5.1); istemci tek tıkla bağlanır.
    app.addHook("onSend", mcpAuthChallenge(deps));

    app.post("/mcp", async (req, reply) => {
      const server = createMcpServer(deps, req.auth.access);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });
      reply.hijack();
      reply.raw.on("close", () => {
        void transport.close();
        void server.close();
      });
      await server.connect(transport);
      await transport.handleRequest(req.raw, reply.raw, req.body);
    });

    // Durumsuz modda sunucu-başlatımlı akış ve oturum silme yok.
    const notAllowed = async (_req: unknown, reply: import("fastify").FastifyReply) =>
      reply.status(405).header("allow", "POST").send({ error: "method_not_allowed" });
    app.get("/mcp", notAllowed);
    app.delete("/mcp", notAllowed);
  };
