import * as repo from "@mindcore/db";
import type { Db } from "@mindcore/db";

/**
 * Bir kullanıcının erişim yollarını toplu iptal eder (tek yer: askıya alma ve şifre sıfırlama).
 *  - webSessions: tüm web oturumları (exceptSessionId hariç)
 *  - apiKeys: tüm API anahtarları
 *  - oauth: tüm MCP OAuth izinleri (grant) ve belirteçleri
 */
export async function revokeUserAccess(
  db: Db,
  userId: string,
  what: { webSessions?: boolean; apiKeys?: boolean; oauth?: boolean; exceptSessionId?: string },
): Promise<void> {
  if (what.webSessions) await repo.revokeUserWebSessions(db, userId, what.exceptSessionId);
  if (what.apiKeys) await repo.revokeUserApiKeys(db, userId);
  if (what.oauth) await repo.revokeAllOAuthGrantsForUser(db, userId);
}
