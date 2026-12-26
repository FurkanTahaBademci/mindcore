/**
 * MINDCORE API istemcisi. Panel API ile aynı alan adında çalışır (göreli yollar, çerezle oturum).
 * Sözleşme: docs/WEB-API.md ve docs/ARCHITECTURE.md §5.
 */

/** pending/rejected: kendi kendine kayıt başvurusu (yönetici onayı bekliyor / reddedildi). */
export type UserStatus = "invited" | "active" | "suspended" | "pending" | "rejected";

export interface User {
  id: string;
  email: string;
  displayName: string;
  status: UserStatus;
  isAdmin: boolean;
  createdAt: string;
  lastLoginAt: string | null;
}

export type OrgRole = "owner" | "admin" | "member";

export interface Org {
  id: string;
  name: string;
  slug: string;
  role?: OrgRole;
}

export interface TeamMembership {
  id: string;
  orgId: string;
  role: "maintainer" | "member";
}

export interface Me {
  user: User;
  orgs: Org[];
  teams: TeamMembership[];
  /** Arka uç eklediğinde: kullanıcıya ait kayıt sayısı. */
  stats?: { memoryCount?: number };
}

export type Scope = "personal" | "team" | "org";
export const MEMORY_KINDS = ["message", "conversation", "code", "file", "decision", "note", "summary"] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];
export type SearchMode = "hybrid" | "keyword" | "semantic";

export interface Memory {
  id: string;
  orgId: string;
  ownerUserId: string;
  projectId: string | null;
  teamId: string | null;
  sessionId: string | null;
  scope: Scope;
  kind: MemoryKind;
  sourcePlatform: string;
  title: string | null;
  content: string;
  filePath: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  tokenCount: number;
  occurredAt: string;
  createdAt: string;
  /** Arka uç eklediğinde: kaydın sahibinin görünen adı. */
  ownerName?: string | null;
}

export interface SearchHit {
  id: string;
  kind: MemoryKind;
  scope: Scope;
  title: string | null;
  filePath: string | null;
  projectId: string | null;
  platform: string;
  occurredAt: string;
  tokenCount: number;
  score: number;
  matchedBy: string[];
  similarity: number | null;
  snippet: string;
}

export interface Project {
  id: string;
  orgId: string;
  teamId: string | null;
  name: string;
  slug: string;
  repoUrl: string | null;
  createdAt: string;
}

export interface ApiKey {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiKey {
  id: string;
  name: string;
  key: string;
  note?: string;
}

export type EmbeddingStatus =
  | { enabled: false }
  | { enabled: true; model: string; minSimilarity: number; done: number; failed: number; pending: number };

export interface RetrievalStats {
  requests: number;
  returned_tokens: number;
  baseline_tokens: number;
  avg_latency_ms: number;
}

export interface InvitationInfo {
  email: string;
  displayName: string | null;
  kind: "invite" | "reset";
  expiresAt: string;
}

export interface AdminStats {
  users: {
    total: number;
    active: number;
    invited: number;
    suspended: number;
    /** Kayıt onayı bekleyenler. */
    pending?: number;
    rejected?: number;
    admins: number;
  };
  orgs: number;
  projects: number;
  memories: number;
  apiKeys: number;
  /** Etkin uygulama bağlantısı (MCP OAuth izni) sayısı. */
  oauthGrants?: number;
  /** En az bir uygulama bağlantısı olan kullanıcı sayısı. */
  connectedUsers?: number;
}

export type AdminUser = User & {
  apiKeyCount: number;
  memoryCount: number;
  oauthGrantCount?: number;
  legacyApiKeyCount?: number;
  /** Son giriş, panel etkinliği, uygulama ya da API anahtarı kullanımının en yenisi. */
  lastSeenAt?: string | null;
};

export interface AdminConnectionUser {
  id: string;
  email: string;
  displayName: string;
}

/** Yönetim: bir kullanıcının bir uygulamaya verdiği etkin izin. */
export interface AdminConnection {
  grantId: string;
  user: AdminConnectionUser;
  client: {
    clientId: string;
    name: string;
    /** Üst veri belgesi (CIMD) ile doğrulanmış istemci. */
    verified: boolean;
    redirectHost: string | null;
    redirectHosts?: string[];
    registeredAt: string;
  };
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
  refreshExpiresAt: string | null;
}

export interface AdminApiKey {
  id: string;
  user: AdminConnectionUser;
  name: string;
  keyPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface AdminConnectionsPage {
  connections: AdminConnection[];
  nextCursor: string | null;
  apiKeys: AdminApiKey[];
}

export interface MemoryPage {
  items: Memory[];
  /** Arka uç sayfalamayı desteklediğinde dolu gelir; yoksa "Daha fazla yükle" gösterilmez. */
  nextCursor: string | null;
}

export interface PendingInvitation {
  id: string;
  email: string;
  kind: "invite" | "reset";
  createdAt: string;
  expiresAt: string;
  invitedBy: { id: string; displayName: string } | null;
}

/** Kayıt modu: approval — /register açık, yönetici onaylar; invite — yalnızca davet. */
export type RegistrationMode = "approval" | "invite";

export interface RegisterInput {
  email: string;
  displayName: string;
  password: string;
  note?: string;
}

/** Onay bekleyen kayıt başvurusu (yönetim paneli). */
export interface Registration {
  id: string;
  email: string;
  displayName: string;
  status: "pending" | "rejected";
  note: string | null;
  createdAt: string;
  appliedAt: string;
  applicationCount: number;
  reviewedAt: string | null;
}

export interface OAuthRequest {
  id: string;
  client: { name: string; uri?: string | null };
  /** CIMD: istemci adı client_id adresinin alan adındaki belgeden gelir (alan adı doğrulanmış). */
  verified?: boolean;
  clientIdHost?: string;
  redirectHost: string;
  scopes: string[];
  expiresAt: string;
}

export interface OAuthGrant {
  id: string;
  client: { name: string };
  createdAt: string;
  lastUsedAt: string | null;
}

/** API'nin `{ error, message }` hata biçimi. `message` zaten Türkçedir. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

type UnauthorizedHandler = (reason: "expired" | "suspended") => void;
let onUnauthorized: UnauthorizedHandler | null = null;

/** Oturum düştüğünde (401) çağrılacak işleyici; AuthProvider kaydeder. */
export function setUnauthorizedHandler(fn: UnauthorizedHandler | null) {
  onUnauthorized = fn;
}

interface RequestOptions {
  body?: unknown;
  /** 401'de genel oturum düşme işleyicisini tetikleme (giriş formu, oturum kontrolü). */
  silent401?: boolean;
  signal?: AbortSignal;
}

const FALLBACK_MESSAGES: Record<number, string> = {
  0: "Sunucuya ulaşılamadı. Bağlantınızı kontrol edip tekrar deneyin.",
  401: "Oturumunuz sona erdi. Lütfen yeniden giriş yapın.",
  403: "Bu işlem için yetkiniz yok.",
  404: "İstenen kayıt bulunamadı.",
  429: "Çok fazla deneme yapıldı. Biraz bekleyip tekrar deneyin.",
};

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (method !== "GET") headers["x-requested-with"] = "mindcore-web";
  // Gövdesiz isteklerde content-type gönderilmez (API boş JSON gövdesini reddeder).
  if (opts.body !== undefined) headers["content-type"] = "application/json";

  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "include",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "network", FALLBACK_MESSAGES[0]!);
  }

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }

  if (!res.ok) {
    const body = (data ?? {}) as { error?: string; message?: string };
    const err = new ApiError(
      res.status,
      body.error ?? `http_${res.status}`,
      body.message ?? FALLBACK_MESSAGES[res.status] ?? `Beklenmeyen bir hata oluştu (${res.status}).`,
    );
    if (!opts.silent401) {
      if (res.status === 401) onUnauthorized?.("expired");
      else if (err.code === "account_suspended") onUnauthorized?.("suspended");
    }
    throw err;
  }
  return data as T;
}

const enc = encodeURIComponent;

function query(params: Record<string, string | number | undefined>) {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : "";
}

export const api = {
  // Kimlik
  me: (signal?: AbortSignal) => request<Me>("GET", "/v1/me", { silent401: true, signal }),
  updateMe: (body: { displayName: string }) => request<Me>("PATCH", "/v1/me", { body }),
  login: (email: string, password: string) =>
    request<{ user: User }>("POST", "/v1/auth/login", { body: { email, password }, silent401: true }),
  logout: () => request<void>("POST", "/v1/auth/logout", { silent401: true }),
  invitation: (token: string) =>
    request<InvitationInfo>("GET", `/v1/auth/invitations/${enc(token)}`, { silent401: true }),
  acceptInvitation: (token: string, body: { displayName?: string; password: string }) =>
    request<{ user: User }>("POST", `/v1/auth/invitations/${enc(token)}/accept`, { body, silent401: true }),
  authConfig: () => request<{ registrationMode: RegistrationMode }>("GET", "/v1/auth/config", { silent401: true }),
  register: (body: RegisterInput) =>
    request<{ status: "pending"; message: string }>("POST", "/v1/auth/register", { body, silent401: true }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<void>("POST", "/v1/auth/password", { body: { currentPassword, newPassword } }),

  // API anahtarları
  apiKeys: () => request<ApiKey[]>("GET", "/v1/api-keys"),
  revokeApiKey: (id: string) => request<void>("DELETE", `/v1/api-keys/${enc(id)}`),

  // Projeler
  projects: (orgId?: string) => request<Project[]>("GET", `/v1/projects${query({ orgId })}`),
  createProject: (body: { orgId: string; name: string; slug: string; repoUrl?: string }) =>
    request<Project>("POST", "/v1/projects", { body }),

  // Hafıza
  recentMemories: (params: { orgId?: string; projectId?: string; limit?: number }) =>
    request<Memory[]>("GET", `/v1/memories${query(params)}`),
  /** Son kayıtlar; hem eski (dizi) hem sayfalı (`{ items, nextCursor }`) yanıtı kabul eder. */
  async memoriesPage(params: { orgId?: string; projectId?: string; limit?: number; kinds?: string; cursor?: string }) {
    const r = await request<Memory[] | { items: Memory[]; nextCursor?: string | null }>(
      "GET",
      `/v1/memories${query(params)}`,
    );
    return Array.isArray(r) ? { items: r, nextCursor: null } : { items: r.items, nextCursor: r.nextCursor ?? null };
  },
  memory: (id: string) => request<Memory>("GET", `/v1/memories/${enc(id)}`),
  deleteMemory: (id: string) => request<void>("DELETE", `/v1/memories/${enc(id)}`),
  searchMemories: (body: {
    query: string;
    mode: SearchMode;
    orgId?: string;
    projectId?: string;
    kinds?: MemoryKind[];
    limit?: number;
  }) => request<SearchHit[]>("POST", "/v1/memories/search", { body }),
  embeddingStatus: () => request<EmbeddingStatus>("GET", "/v1/embeddings/status"),
  retrievalStats: () => request<RetrievalStats>("GET", "/v1/stats/retrieval"),

  // MCP OAuth (tek tıkla bağlantı)
  oauthRequest: (id: string) => request<OAuthRequest>("GET", `/v1/oauth/requests/${enc(id)}`),
  oauthApprove: (id: string) => request<{ redirectUrl: string }>("POST", `/v1/oauth/requests/${enc(id)}/approve`),
  oauthDeny: (id: string) => request<{ redirectUrl: string }>("POST", `/v1/oauth/requests/${enc(id)}/deny`),
  oauthGrants: () => request<{ grants: OAuthGrant[] }>("GET", "/v1/oauth/grants"),
  revokeOAuthGrant: (id: string) => request<void>("DELETE", `/v1/oauth/grants/${enc(id)}`),

  // Yönetim
  adminStats: () => request<AdminStats>("GET", "/v1/admin/stats"),
  adminUsers: () => request<{ users: AdminUser[] }>("GET", "/v1/admin/users"),
  adminUpdateUser: (id: string, body: { status?: "active" | "suspended"; isAdmin?: boolean; displayName?: string }) =>
    request<{ user: User }>("PATCH", `/v1/admin/users/${enc(id)}`, { body }),
  adminInvite: (body: { email: string; displayName?: string; isAdmin?: boolean; orgId?: string }) =>
    request<{ invitation: { id: string; email: string; kind: string; expiresAt: string }; url: string }>(
      "POST",
      "/v1/admin/invitations",
      { body },
    ),
  adminInvitations: () => request<{ invitations: PendingInvitation[] }>("GET", "/v1/admin/invitations"),
  adminRevokeInvitation: (id: string) => request<void>("DELETE", `/v1/admin/invitations/${enc(id)}`),
  adminRegistrations: () => request<{ registrations: Registration[] }>("GET", "/v1/admin/registrations"),
  adminApproveRegistration: (id: string) =>
    request<{ user: User }>("POST", `/v1/admin/registrations/${enc(id)}/approve`),
  adminRejectRegistration: (id: string) =>
    request<{ user: User }>("POST", `/v1/admin/registrations/${enc(id)}/reject`),
  adminConnections: (q: { userId?: string; clientQuery?: string; cursor?: string } = {}) => {
    const p = new URLSearchParams();
    if (q.userId) p.set("userId", q.userId);
    if (q.clientQuery) p.set("clientQuery", q.clientQuery);
    if (q.cursor) p.set("cursor", q.cursor);
    const qs = p.toString();
    return request<AdminConnectionsPage>("GET", `/v1/admin/connections${qs ? `?${qs}` : ""}`);
  },
  adminRevokeConnection: (grantId: string) => request<void>("DELETE", `/v1/admin/connections/${enc(grantId)}`),
  adminResetLink: (id: string) =>
    request<{ url: string; expiresAt: string }>("POST", `/v1/admin/users/${enc(id)}/reset-link`),
};

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof Error) return err.message;
  return "Beklenmeyen bir hata oluştu.";
}
