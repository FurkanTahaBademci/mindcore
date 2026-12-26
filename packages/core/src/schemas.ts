import { z } from "zod";
import { SearchMode as SearchModes } from "./embedding.ts";

/** Hafıza kaydının kimler tarafından görülebileceği. */
export const Scope = z.enum(["personal", "team", "org"]);
export type Scope = z.infer<typeof Scope>;

/** Kaydın türü. Yeni türler eklenirken migration'daki CHECK de güncellenmeli. */
export const MemoryKind = z.enum([
  "message",
  "conversation",
  "code",
  "file",
  "decision",
  "note",
  "summary",
]);
export type MemoryKind = z.infer<typeof MemoryKind>;

/** Kaydın geldiği platform. */
export const Platform = z.enum([
  "claude-code",
  "codex",
  "antigravity",
  "cursor",
  "mcp",
  "api",
]);
export type Platform = z.infer<typeof Platform>;

export const OrgRole = z.enum(["owner", "admin", "member"]);
export type OrgRole = z.infer<typeof OrgRole>;

export const TeamRole = z.enum(["maintainer", "member"]);
export type TeamRole = z.infer<typeof TeamRole>;

export const Slug = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9][a-z0-9-]*$/, "küçük harf, rakam ve '-' kullanılabilir");

/** Türkçe karakterleri sadeleştirip proje/org kısa adı üretir. */
export function slugify(input: string): string {
  const map: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", â: "a", î: "i", û: "u" };
  return input
    .toLocaleLowerCase("tr-TR")
    .replace(/[çğıöşüâîû]/g, (c) => map[c] ?? c)
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

/**
 * E-posta: RFC 5321 üst sınırı 254. Uzunluk biçim denetiminden önce kontrol edilir (pipe),
 * böylece aşırı uzun girdi regex'e hiç girmez.
 */
export const Email = z.string().max(254).pipe(z.email());

export const CreateOrgInput = z.object({
  name: z.string().min(1).max(120),
  slug: Slug,
});
export type CreateOrgInput = z.infer<typeof CreateOrgInput>;

export const AddOrgMemberInput = z.object({
  email: Email,
  role: OrgRole.default("member"),
});
export type AddOrgMemberInput = z.infer<typeof AddOrgMemberInput>;

export const CreateTeamInput = z.object({
  orgId: z.uuid(),
  name: z.string().min(1).max(120),
});
export type CreateTeamInput = z.infer<typeof CreateTeamInput>;

export const AddTeamMemberInput = z.object({
  userId: z.uuid(),
  role: TeamRole.default("member"),
});
export type AddTeamMemberInput = z.infer<typeof AddTeamMemberInput>;

export const CreateProjectInput = z.object({
  orgId: z.uuid(),
  name: z.string().min(1).max(120),
  slug: Slug,
  teamId: z.uuid().optional(),
  repoUrl: z.string().max(500).optional(),
});
export type CreateProjectInput = z.infer<typeof CreateProjectInput>;

/** Eklentilerin gönderdiği tek bir hafıza kaydı. */
export const IngestMemoryInput = z.object({
  kind: MemoryKind,
  scope: Scope.default("personal"),
  teamId: z.uuid().optional(),
  title: z.string().max(300).optional(),
  content: z.string().min(1).max(200_000),
  filePath: z.string().max(1000).optional(),
  tags: z.array(z.string().max(64)).max(32).default([]),
  metadata: z.record(z.string(), z.unknown()).default({}),
  /** Platformdaki özgün kimlik (ör. mesaj uuid'si). Aynı kayıt iki kez yazılmaz. */
  sourceRef: z.string().max(300).optional(),
  occurredAt: z.iso.datetime().optional(),
});
export type IngestMemoryInput = z.infer<typeof IngestMemoryInput>;

export const IngestBatchInput = z.object({
  orgId: z.uuid(),
  projectId: z.uuid().optional(),
  platform: Platform,
  session: z
    .object({
      externalId: z.string().min(1).max(300),
      title: z.string().max(300).optional(),
    })
    .optional(),
  items: z.array(IngestMemoryInput).min(1).max(500),
});
export type IngestBatchInput = z.infer<typeof IngestBatchInput>;

export const SearchInput = z.object({
  query: z.string().min(1).max(1000),
  orgId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  kinds: z.array(MemoryKind).optional(),
  limit: z.number().int().min(1).max(50).default(10),
  /** hybrid: kelime + anlamsal (varsayılan); keyword / semantic: yalnızca biri (deney için). */
  mode: z.enum(SearchModes).default("hybrid"),
});
export type SearchInput = z.infer<typeof SearchInput>;

export const ContextInput = SearchInput.extend({
  /** Yanıta konacak en fazla yaklaşık token. */
  tokenBudget: z.number().int().min(100).max(32_000).optional(),
});
export type ContextInput = z.infer<typeof ContextInput>;

// Web paneli kimliği ve yönetimi ------------------------------------------

/** Şifre kuralı: en az 10 karakter (üst sınır scrypt'e aşırı yük bindirmemek için). */
export const Password = z.string().min(10, "Şifre en az 10 karakter olmalı").max(256);

export const LoginInput = z.object({
  email: Email,
  // Girişte kural uygulanmaz: eski/kısa şifre de "geçersiz kimlik" olarak döner.
  password: z.string().min(1).max(256),
});
export type LoginInput = z.infer<typeof LoginInput>;

export const AcceptInvitationInput = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  password: Password,
});
export type AcceptInvitationInput = z.infer<typeof AcceptInvitationInput>;

/** Kendi kendine kayıt (yönetici onaylı); şifre kuralı davet kabulüyle aynı. */
export const RegisterInput = z.object({
  email: Email,
  displayName: z.string().trim().min(1, "Ad gerekli").max(120),
  password: Password,
  /** "MINDCORE'u ne için kullanacaksınız?" — yönetici onay ekranında görür. */
  note: z.string().trim().max(500, "Not en fazla 500 karakter olabilir").optional(),
});
export type RegisterInput = z.infer<typeof RegisterInput>;

export const ChangePasswordInput = z.object({
  currentPassword: z.string().min(1).max(256),
  newPassword: Password,
});
export type ChangePasswordInput = z.infer<typeof ChangePasswordInput>;

/**
 * Kontrol, görünmez ve yazı yönünü değiştiren (bidi) karakterler: adı başka biri gibi ya da boş
 * göstermeye yarar. Panel aynı kuralı apps/web/src/pages/Account.tsx içinde uygular.
 */
const HIDDEN_CHARS = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Default_Ignorable_Code_Point}\u2800]/u;

/** Kişinin kendi hesabında değiştirebildiği alanlar; uzunluk sınırı kayıttakiyle aynı. */
export const UpdateMeInput = z.object({
  displayName: z
    .string("Ad gerekli")
    .refine((s) => !HIDDEN_CHARS.test(s), "Ad görünmez ya da kontrol karakteri içeremez")
    .transform((s) => s.replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "Ad gerekli").max(120, "Ad en fazla 120 karakter olabilir")),
});
export type UpdateMeInput = z.infer<typeof UpdateMeInput>;

export const AdminUpdateUserInput = z.object({
  status: z.enum(["active", "suspended"]).optional(),
  isAdmin: z.boolean().optional(),
  displayName: z.string().trim().min(1).max(120).optional(),
});
export type AdminUpdateUserInput = z.infer<typeof AdminUpdateUserInput>;

export const CreateInvitationInput = z.object({
  email: Email,
  displayName: z.string().trim().min(1).max(120).optional(),
  isAdmin: z.boolean().optional(),
  orgId: z.uuid().optional(),
});
export type CreateInvitationInput = z.infer<typeof CreateInvitationInput>;
