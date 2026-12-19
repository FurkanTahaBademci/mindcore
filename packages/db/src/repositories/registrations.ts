import type { Db } from "../pool.ts";
import { mapUser, type User } from "./users.ts";

/**
 * Kendi kendine kayıt (yönetici onaylı) — docs/WEB-API.md "Kayıt ve onay".
 * Hesap 'pending' durumunda açılır; yönetici onaylayınca 'active', reddedince 'rejected' olur.
 */

export interface Registration {
  id: string;
  email: string;
  displayName: string;
  status: "pending" | "rejected";
  note: string | null;
  createdAt: Date;
  appliedAt: Date;
  applicationCount: number;
  reviewedAt: Date | null;
}

const mapRegistration = (r: any): Registration => ({
  id: r.id,
  email: r.email,
  displayName: r.display_name,
  status: r.status,
  note: r.registration_note ?? null,
  createdAt: r.created_at,
  appliedAt: r.applied_at ?? r.created_at,
  applicationCount: r.application_count,
  reviewedAt: r.reviewed_at ?? null,
});

/**
 * Başvuru kaydeder. Sonuç:
 *  - "created"   : yeni 'pending' hesap açıldı
 *  - "reapplied" : reddedilmiş hesap yeniden 'pending' oldu (şifre/ad/not güncellendi)
 *  - "exists"    : e-posta başka bir durumda (pending/invited/active/suspended); hiçbir şey değişmedi
 * Eşzamanlı aynı e-posta kayıtlarında benzersizlik hatası atılmaz (ON CONFLICT DO NOTHING).
 */
export async function registerPendingUser(
  db: Db,
  input: { email: string; displayName: string; passwordHash: string; note: string | null },
): Promise<"created" | "reapplied" | "exists"> {
  const inserted = await db.query(
    `INSERT INTO users(email, display_name, status, password_hash, registration_note, applied_at, application_count)
     VALUES ($1, $2, 'pending', $3, $4, now(), 1)
     ON CONFLICT (email) DO NOTHING RETURNING id`,
    [input.email, input.displayName, input.passwordHash, input.note],
  );
  if (inserted.rows.length) return "created";
  const updated = await db.query(
    `UPDATE users SET status = 'pending', display_name = $2, password_hash = $3, registration_note = $4,
       applied_at = now(), application_count = application_count + 1, reviewed_at = NULL, reviewed_by = NULL
     WHERE email = $1 AND status = 'rejected' RETURNING id`,
    [input.email, input.displayName, input.passwordHash, input.note],
  );
  return updated.rows.length ? "reapplied" : "exists";
}

export async function countPendingRegistrations(db: Db): Promise<number> {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM users WHERE status = 'pending'");
  return rows[0].n;
}

/** Onay bekleyen başvurular (en eskisi önce). */
export async function listPendingRegistrations(db: Db): Promise<Registration[]> {
  const { rows } = await db.query(
    "SELECT * FROM users WHERE status = 'pending' ORDER BY COALESCE(applied_at, created_at), id",
  );
  return rows.map(mapRegistration);
}

/**
 * Başvuruyu sonuçlandırır. Onay 'pending' ya da 'rejected' hesaba, ret yalnızca 'pending'
 * hesaba uygulanır (koşullu UPDATE: eşzamanlı iki karardan yalnızca biri geçer).
 * Hesap uygun durumda değilse null döner.
 */
export async function reviewRegistration(
  db: Db,
  userId: string,
  decision: "approve" | "reject",
  reviewerId: string,
): Promise<User | null> {
  const from = decision === "approve" ? ["pending", "rejected"] : ["pending"];
  const { rows } = await db.query(
    `UPDATE users SET status = $2, reviewed_at = now(), reviewed_by = $3
     WHERE id = $1 AND status = ANY($4::text[]) RETURNING *`,
    [userId, decision === "approve" ? "active" : "rejected", reviewerId, from],
  );
  return rows[0] ? mapUser(rows[0]) : null;
}
