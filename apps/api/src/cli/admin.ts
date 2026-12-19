/**
 * Yönetim komutları (sunucuda çalıştırılır).
 *
 *   npm run admin -- create-user --email ali@ornek.com --name "Ali" [--org ornek]
 *   npm run admin -- create-key  --email ali@ornek.com [--name laptop]
 *   npm run admin -- make-admin  --email ali@ornek.com
 *   npm run admin -- invite-link --email ali@ornek.com [--name "Ali"] [--admin]
 *
 * invite-link: kullanıcı yoksa davet eder (kabulde kişisel org açılır), davetliyse yeni davet
 * bağlantısı, etkinse şifre sıfırlama bağlantısı üretir. Bağlantının kökü PUBLIC_URL'dir.
 */
import { parseArgs } from "node:util";
import {
  createPool,
  createUser,
  findOrgBySlug,
  findUserByEmail,
  insertApiKey,
  migrate,
  updateUser,
  upsertOrgMember,
  createOrg,
} from "@mindcore/db";
import { generateApiKey } from "../lib/api-keys.ts";
import { publicUrlFromEnv } from "../config.ts";
import { createPersonalOrg } from "../modules/identity/service.ts";
import { inviteUser, issueResetLink } from "../modules/auth/invitations.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: "string" },
    name: { type: "string" },
    org: { type: "string" },
    admin: { type: "boolean" },
  },
});

const command = positionals[0];
const db = createPool();

async function newKey(userId: string, name: string) {
  const key = generateApiKey();
  await insertApiKey(db, userId, name, key.prefix, key.hash);
  return key.plaintext;
}

try {
  await migrate(db, () => {});
  if (!values.email) throw new Error("--email gerekli");

  if (command === "create-user") {
    const user = await createUser(db, values.email, values.name ?? values.email.split("@")[0]!);
    // --org verilirse o org'a katılır (yoksa oluşturur); verilmezse kişisel org açılır.
    const existing = values.org ? await findOrgBySlug(db, values.org) : null;
    const org = existing
      ? existing
      : values.org
        ? await createOrg(db, user.id, values.org, values.org)
        : await createPersonalOrg(db, user);
    if (existing) await upsertOrgMember(db, existing.id, user.id, "member");
    console.log(JSON.stringify({ user, org: { id: org.id, slug: org.slug }, apiKey: await newKey(user.id, "default") }, null, 2));
  } else if (command === "create-key") {
    const user = await findUserByEmail(db, values.email);
    if (!user) throw new Error("Kullanıcı bulunamadı");
    console.log(JSON.stringify({ apiKey: await newKey(user.id, values.name ?? "cli") }, null, 2));
  } else if (command === "make-admin") {
    const found = await findUserByEmail(db, values.email);
    if (!found) throw new Error("Kullanıcı bulunamadı");
    console.log(JSON.stringify({ user: await updateUser(db, found.id, { isAdmin: true }) }, null, 2));
  } else if (command === "invite-link") {
    const publicUrl = publicUrlFromEnv();
    let user = await findUserByEmail(db, values.email);
    if (user?.status === "active") {
      if (values.admin) user = (await updateUser(db, user.id, { isAdmin: true }))!;
      const { invitation, url } = await issueResetLink(db, publicUrl, user);
      console.log(JSON.stringify({ user, kind: invitation.kind, url, expiresAt: invitation.expiresAt }, null, 2));
    } else if (user?.status === "suspended") {
      throw new Error("Kullanıcı askıda; önce panelden yeniden etkinleştirin");
    } else {
      const res = await inviteUser(db, publicUrl, {
        email: values.email,
        displayName: values.name,
        isAdmin: values.admin || undefined,
      });
      console.log(
        JSON.stringify({ user: res.user, kind: res.invitation.kind, url: res.url, expiresAt: res.invitation.expiresAt }, null, 2),
      );
    }
  } else {
    throw new Error("Komutlar: create-user | create-key | make-admin | invite-link");
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
