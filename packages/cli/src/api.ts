/**
 * MINDCORE HTTP katmanı. Sunucu uç noktalarının yolları ve yanıt biçimleri yalnızca burada bilinir
 * (docs/CODE-GRAPH.md); sunucu değişirse düzeltilecek tek yer burasıdır.
 *
 * OAuth erişim belirteçleri (mco_) bugün yalnızca /mcp'de ve yükleme adresi oluşturma ucunda geçerli.
 * Bu yüzden proje listesi, kimlik ve grafik durumu önce REST'ten istenir; REST 401 dönerse aynı
 * bilgi /mcp üzerinden (list_projects, code_graph_status) alınır. /mcp de 401 dönerse oturum geçersizdir.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Readable } from "node:stream";
import { AuthRequired, CliError } from "./errors.ts";
import {
  credentialsPath,
  needsRefresh,
  readCredentials,
  setServer,
  withFileLock,
  writeCredentials,
  type ServerCredentials,
} from "./credentials.ts";
import { discover, refreshTokens, resourceFor, type AuthServerMetadata } from "./oauth.ts";
import type { ProjectRef } from "./project.ts";

export const USER_AGENT = "mindcore-cli/0.1.0";

export interface UploadTicket {
  /** Yükleme kökü: `<base>/v1/graph-uploads/<token>`; parçalar `/graph`, `/source`, `/complete`. */
  base: string;
  expiresAt?: string;
}

export interface MeInfo {
  email?: string;
  name?: string;
  orgs: Array<{ name?: string; slug?: string; role?: string }>;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`HTTP ${status}`);
  }
}

/** Sunucu hata gövdesinden kullanıcıya gösterilebilir ileti. */
export function errorMessage(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    for (const k of ["message", "error_description", "error"]) {
      if (typeof b[k] === "string" && b[k]) return `${b[k] as string} (${status})`;
    }
  }
  return `Sunucu hatası (${status})`;
}

/**
 * Yükleme adresini yükleme köküne çevirir: göreli adres sunucuya göre çözülür, sonda `/graph`,
 * `/source` ya da `/complete` varsa atılır.
 */
export function uploadBase(uploadUrl: string, serverUrl: string): string {
  const u = new URL(uploadUrl, `${serverUrl}/`);
  u.pathname = u.pathname.replace(/\/+$/, "").replace(/\/(graph|source|complete)$/, "");
  return u.toString().replace(/\/+$/, "");
}

export class Session {
  private meta: AuthServerMetadata | null = null;
  private creds: ServerCredentials;

  constructor(
    readonly serverUrl: string,
    creds: ServerCredentials,
    private readonly credsPath = credentialsPath(),
  ) {
    this.creds = creds;
  }

  /** Kayıtlı kimlikle oturum; yoksa AuthRequired. */
  static load(serverUrl: string, path = credentialsPath()): Session {
    const creds = readCredentials(path).servers[serverUrl];
    if (!creds) throw new AuthRequired(`${serverUrl} için giriş yapılmamış. \`mindcore login\` çalıştırın.`);
    return new Session(serverUrl, creds, path);
  }

  private async metadata() {
    return (this.meta ??= await discover(this.serverUrl));
  }

  /**
   * Belirteci gerekirse yeniler. Kilit altında dosya yeniden okunur: başka bir süreç az önce
   * yenilediyse onun belirteci kullanılır (dönüşümlü yenileme belirteci iki kez harcanmaz).
   */
  private async refresh(force: boolean): Promise<void> {
    await withFileLock(`${this.credsPath}.lock`, async () => {
      const onDisk = readCredentials(this.credsPath).servers[this.serverUrl];
      if (onDisk && onDisk.accessToken !== this.creds.accessToken && !needsRefresh(onDisk)) {
        this.creds = onDisk;
        return;
      }
      const current = onDisk ?? this.creds;
      if (!force && !needsRefresh(current)) {
        this.creds = current;
        return;
      }
      const next = await refreshTokens(await this.metadata(), current, resourceFor(this.serverUrl));
      if (!next) throw new AuthRequired();
      this.creds = next;
      const file = readCredentials(this.credsPath);
      writeCredentials(this.credsPath, setServer(file, this.serverUrl, next));
    });
  }

  async accessToken(): Promise<string> {
    if (needsRefresh(this.creds)) await this.refresh(false);
    return this.creds.accessToken;
  }

  /**
   * Kimlikli JSON isteği. `retry401`: 401'de belirteci zorla yenileyip bir kez yeniden dener. mco_
   * belirtecini kabul etmeyen REST uçlarında kapalıdır; yoksa her çağrı gereksiz yere belirteç döndürür.
   */
  private async authed(
    method: string,
    url: string,
    body: unknown,
    extra: Record<string, string>,
    retry401: boolean,
  ): Promise<Response> {
    const send = async () =>
      fetch(url, {
        method,
        headers: {
          authorization: `Bearer ${await this.accessToken()}`,
          accept: "application/json",
          "user-agent": USER_AGENT,
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...extra,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
    let res = await send();
    if (res.status === 401 && retry401) {
      await res.body?.cancel();
      await this.refresh(true);
      res = await send();
    }
    return res;
  }

  async rest<T>(method: string, path: string, body?: unknown, retry401 = false): Promise<T> {
    const res = await this.authed(method, `${this.serverUrl}${path}`, body, {}, retry401);
    const text = await res.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    if (!res.ok) throw new HttpError(res.status, parsed);
    return parsed as T;
  }

  /** MCP aracı çağırır (durumsuz Streamable HTTP, JSON yanıt). Metin içeriği döner. */
  async mcpTool(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    const res = await this.authed(
      "POST",
      `${this.serverUrl}/mcp`,
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
      { accept: "application/json, text/event-stream", "mcp-protocol-version": "2025-06-18" },
      true,
    );
    if (res.status === 401) throw new AuthRequired();
    const raw = await res.text();
    if (!res.ok) throw new CliError(`MCP isteği başarısız (${res.status}).`);
    // Sunucu SSE ile yanıt verirse son `data:` satırı alınır.
    const jsonText = raw.trimStart().startsWith("{")
      ? raw
      : (raw
          .split(/\r?\n/)
          .filter((l) => l.startsWith("data:"))
          .at(-1)
          ?.slice(5) ?? "{}");
    const msg = JSON.parse(jsonText) as {
      result?: { content?: Array<{ type: string; text?: string }>; isError?: boolean };
      error?: { message?: string };
    };
    if (msg.error) throw new CliError(`MCP hatası: ${msg.error.message ?? "bilinmiyor"}`);
    const text = (msg.result?.content ?? [])
      .filter((c) => c.type === "text")
      .map((c) => c.text ?? "")
      .join("\n");
    return { text, isError: Boolean(msg.result?.isError) };
  }

  /** REST dener; yalnızca 401/403'te (mco_ belirteci REST'te geçmiyorsa) MCP yedeğine geçer. */
  private async restOrMcp<T>(rest: () => Promise<T>, mcp: () => Promise<T>): Promise<T> {
    try {
      return await rest();
    } catch (err) {
      if (err instanceof HttpError && (err.status === 401 || err.status === 403)) return mcp();
      if (err instanceof HttpError) throw new CliError(errorMessage(err.body, err.status));
      throw err;
    }
  }

  async me(): Promise<MeInfo | null> {
    return this.restOrMcp(
      async () => {
        const body = await this.rest<{ user?: { email?: string; name?: string }; orgs?: MeInfo["orgs"] }>("GET", "/v1/me");
        return { email: body.user?.email, name: body.user?.name, orgs: body.orgs ?? [] };
      },
      async () => {
        // REST kapalı: belirtecin geçerli olduğunu MCP ile doğrula, kimlik ayrıntısı yok.
        await this.listProjectsViaMcp();
        return null;
      },
    );
  }

  private async listProjectsViaMcp(): Promise<ProjectRef[]> {
    const { text, isError } = await this.mcpTool("list_projects", {});
    if (isError) throw new CliError(`Projeler alınamadı: ${text}`);
    const parsed = JSON.parse(text) as unknown;
    const list = Array.isArray(parsed) ? parsed : ((parsed as { projects?: unknown[] }).projects ?? []);
    return list as ProjectRef[];
  }

  listProjects(): Promise<ProjectRef[]> {
    return this.restOrMcp(
      () => this.rest<ProjectRef[]>("GET", "/v1/projects"),
      () => this.listProjectsViaMcp(),
    );
  }

  /** POST /v1/projects/:id/graph/uploads → { uploadUrl, expiresAt } (mco_ belirteciyle de geçerli). */
  async createUpload(projectId: string): Promise<UploadTicket> {
    try {
      const body = await this.rest<{ uploadUrl?: string; url?: string; expiresAt?: string }>(
        "POST",
        `/v1/projects/${encodeURIComponent(projectId)}/graph/uploads`,
        {},
        true,
      );
      const url = body.uploadUrl ?? body.url;
      if (!url) throw new CliError("Sunucu yükleme adresi döndürmedi.");
      return { base: uploadBase(url, this.serverUrl), expiresAt: body.expiresAt };
    } catch (err) {
      if (err instanceof HttpError) {
        if (err.status === 401) throw new AuthRequired();
        if (err.status === 404) throw new CliError("Proje bulunamadı ya da sunucu kod grafiğini desteklemiyor (404).");
        throw new CliError(`Yükleme adresi alınamadı: ${errorMessage(err.body, err.status)}`);
      }
      throw err;
    }
  }

  /**
   * Grafik durumu. REST (GET /v1/projects/:id/graph) yalnızca oturumla açıksa MCP
   * `code_graph_status` aracına düşülür; o da yorumlanamazsa `null`.
   */
  async graphStatus(projectId: string): Promise<unknown> {
    return this.restOrMcp(
      () => this.rest<unknown>("GET", `/v1/projects/${encodeURIComponent(projectId)}/graph`),
      async () => {
        const { text } = await this.mcpTool("code_graph_status", { project: projectId });
        try {
          return JSON.parse(text) as unknown;
        } catch {
          return { text };
        }
      },
    );
  }
}

/** Yükleme adresine kimliksiz akış gönderimi (token adreste). Gövde bellekte tutulmaz. */
export function streamUpload(
  url: string,
  source: Readable,
  headers: Record<string, string>,
): Promise<{ status: number; body: unknown }> {
  const u = new URL(url);
  const send = u.protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        fn();
      }
    };
    const req = send(
      u,
      { method: "PUT", headers: { "user-agent": USER_AGENT, "transfer-encoding": "chunked", ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let body: unknown = text;
          try {
            body = text ? JSON.parse(text) : null;
          } catch {
            /* düz metin */
          }
          // Sunucu gövde bitmeden yanıt verdiyse (ör. 413) kaynağı durdur.
          source.unpipe(req);
          source.destroy();
          done(() => resolve({ status: res.statusCode ?? 0, body }));
        });
        res.on("error", (e) => done(() => reject(e)));
      },
    );
    req.on("error", (e) => done(() => reject(new CliError(`Yükleme bağlantısı koptu: ${e.message}`))));
    source.on("error", (e) => {
      req.destroy();
      done(() => reject(e));
    });
    source.pipe(req);
  });
}

/** POST <base>/complete → { snapshotId }. */
export async function completeUpload(base: string): Promise<{ snapshotId?: string }> {
  const res = await fetch(`${base}/complete`, {
    method: "POST",
    headers: { "user-agent": USER_AGENT, accept: "application/json", "content-type": "application/json" },
    body: "{}",
  });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  if (!res.ok) throw new CliError(`İşleme başlatılamadı: ${errorMessage(body, res.status)}`);
  const b = (body ?? {}) as { snapshotId?: unknown; id?: unknown };
  const id = typeof b.snapshotId === "string" ? b.snapshotId : typeof b.id === "string" ? b.id : undefined;
  return id ? { snapshotId: id } : {};
}
