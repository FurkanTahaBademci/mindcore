/**
 * Yönetim komutları (Faz 1'de kayıt arayüzü yok; kullanıcılar buradan açılır).
 *
 *   npm run admin -- create-user --email ali@ornek.com --name "Ali" [--org ornek]
 *   npm run admin -- create-key  --email ali@ornek.com [--name laptop]
 */
import { parseArgs } from "node:util";
import { createOrg, createPool, createUser, findOrgBySlug, findUserByEmail, insertApiKey, migrate, upsertOrgMember } from "@mindcore/db";
import { generateApiKey } from "../lib/api-keys.ts";

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    email: { type: "string" },
    name: { type: "string" },
    org: { type: "string" },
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
    const base = values.email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9-]/g, "-");
    const slug = values.org ?? `${base}-${user.id.slice(0, 6)}`;
    const existing = values.org ? await findOrgBySlug(db, slug) : null;
    const org = existing ?? (await createOrg(db, user.id, values.org ?? `${user.displayName} (kişisel)`, slug));
    if (existing) await upsertOrgMember(db, existing.id, user.id, "member");
    console.log(JSON.stringify({ user, org: { id: org.id, slug: org.slug }, apiKey: await newKey(user.id, "default") }, null, 2));
  } else if (command === "create-key") {
    const user = await findUserByEmail(db, values.email);
    if (!user) throw new Error("Kullanıcı bulunamadı");
    console.log(JSON.stringify({ apiKey: await newKey(user.id, values.name ?? "cli") }, null, 2));
  } else {
    throw new Error("Komutlar: create-user | create-key");
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
