import { Conflict } from "@mindcore/core";
import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";
import { generateToken } from "../../lib/session-cookie.ts";

/** Davet 7 gün, şifre sıfırlama 24 saat geçerlidir. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const RESET_TTL_MS = 24 * 60 * 60 * 1000;

/** Panelin davet sayfası; sıfırlama da aynı sayfayı kullanır (kind ile ayrılır). */
export const invitationUrl = (publicUrl: string, token: string) => `${publicUrl}/invite/${token}`;

/**
 * Davet bağlantısı üretir (yönetim paneli ve CLI ortak kullanır).
 * Kullanıcı yoksa 'invited' durumunda hemen oluşturulur; zaten davetliyse eski bağlantılar
 * iptal edilip yenisi verilir; etkin ya da askıdaki hesap davet edilemez.
 */
export async function inviteUser(
  db: Db,
  publicUrl: string,
  input: { email: string; displayName?: string; isAdmin?: boolean; orgId?: string | null; invitedBy?: string | null },
) {
  let user = await repo.findUserByEmail(db, input.email);
  if (!user) {
    user = await repo.createUser(db, input.email, input.displayName ?? input.email.split("@")[0]!, {
      status: "invited",
      isAdmin: input.isAdmin ?? false,
    });
  } else if (user.status !== "invited") {
    throw new Conflict("Bu e-posta ile kayıtlı bir hesap zaten var");
  } else {
    if (input.displayName !== undefined || input.isAdmin !== undefined) {
      user = (await repo.updateUser(db, user.id, { displayName: input.displayName, isAdmin: input.isAdmin }))!;
    }
    await repo.revokePendingInvitations(db, user.id);
  }
  const { token, hash } = generateToken();
  const invitation = await repo.createInvitation(db, {
    tokenHash: hash,
    email: user.email,
    kind: "invite",
    userId: user.id,
    orgId: input.orgId ?? null,
    invitedBy: input.invitedBy ?? null,
    ttlMs: INVITE_TTL_MS,
  });
  return { user, invitation, url: invitationUrl(publicUrl, token) };
}

/** Etkin kullanıcı için şifre sıfırlama bağlantısı üretir; bekleyen eski bağlantılar iptal edilir. */
export async function issueResetLink(db: Db, publicUrl: string, user: repo.User, invitedBy?: string | null) {
  if (user.status !== "active") {
    throw new Conflict("Şifre sıfırlama bağlantısı yalnızca etkin hesaplar için üretilebilir");
  }
  await repo.revokePendingInvitations(db, user.id);
  const { token, hash } = generateToken();
  const invitation = await repo.createInvitation(db, {
    tokenHash: hash,
    email: user.email,
    kind: "reset",
    userId: user.id,
    invitedBy: invitedBy ?? null,
    ttlMs: RESET_TTL_MS,
  });
  return { invitation, url: invitationUrl(publicUrl, token) };
}
