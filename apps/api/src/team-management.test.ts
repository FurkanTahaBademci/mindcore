/**
 * Organizasyon üyeleri ve ekip yönetimi: yetki matrisi, son sahip koruması, üyelikten çıkarmanın
 * hafıza erişimine etkisi ve ekip silinince kayıtların korunması (docs/TEAMS.md).
 *
 * TEST_DATABASE_URL verilirse o veritabanı kullanılır (boş olmalı); yoksa PGlite.
 */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  createPool,
  createUser,
  insertApiKey,
  migrate,
  setUserPassword,
  upsertOrgMember,
  upsertTeamMember,
  type Db,
} from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { hashPassword } from "./lib/passwords.ts";
import { buildServer } from "./server.ts";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;

const PASSWORD = "dogru-sifre-123";
const COOKIE = "__Host-mc_session";
const PEOPLE = ["sahip", "yonetici", "uye", "sorumlu", "yabanci"] as const;
type Person = (typeof PEOPLE)[number];

const ids = {} as Record<Person, string>;
const cookies = {} as Record<Person, string>;
const keys = {} as Record<Person, string>;
/** Her testte sıfırdan kurulan organizasyon ve ekip. */
let org = "";
let team = "";
let otherOrg = "";
let seq = 0;

type Method = "GET" | "POST" | "PATCH" | "DELETE";

async function send(method: Method, url: string, headers: Record<string, string>, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers,
    remoteAddress: `10.2.${(++seq >> 8) & 255}.${seq & 255}`,
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined, headers: res.headers };
}

/** Web oturumuyla (çerez + CSRF başlığı) istek. */
const as = (who: Person, method: Method, url: string, body?: unknown) =>
  send(method, url, { cookie: `${COOKIE}=${cookies[who]}`, "x-requested-with": "mindcore-web" }, body);
const withKey = (who: Person, method: Method, url: string, body?: unknown) =>
  send(method, url, { authorization: `Bearer ${keys[who]}` }, body);

const memberUrl = (who: Person, orgId = org) => `/v1/orgs/${orgId}/members/${ids[who]}`;
const teamMemberUrl = (who: Person) => `/v1/teams/${team}/members/${ids[who]}`;

async function newOrg(owner: Person): Promise<string> {
  const res = await as(owner, "POST", "/v1/orgs", { name: "Deneme", slug: `deneme-${++seq}` });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.id;
}

async function roleOf(who: Person, orgId = org): Promise<string | undefined> {
  const { rows } = await db.query("SELECT role FROM org_members WHERE org_id = $1 AND user_id = $2", [orgId, ids[who]]);
  return rows[0]?.role;
}

async function save(who: Person, content: string, scope: "personal" | "team" | "org"): Promise<string> {
  const res = await as(who, "POST", "/v1/memories/batch", {
    orgId: org,
    platform: "api",
    items: [{ kind: "note", scope, content, ...(scope === "team" ? { teamId: team } : {}) }],
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { rows } = await db.query("SELECT id FROM memories WHERE org_id = $1 AND content = $2", [org, content]);
  return rows[0].id;
}

/** Davet eder ve davet id'sini döner; üyelik ancak acceptInvite ile açılır. */
async function invite(by: Person, who: Person, role?: string, orgId = org): Promise<string> {
  const res = await as(by, "POST", `/v1/orgs/${orgId}/members`, { email: `${who}@ornek.com`, ...(role ? { role } : {}) });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.status, "invited");
  return res.body.id;
}
const accept = (who: Person, inviteId: string) => as(who, "POST", `/v1/me/invites/${inviteId}/accept`);

const canRead = async (who: Person, memoryId: string) => {
  const { status } = await as(who, "GET", `/v1/memories/${memoryId}`);
  assert.ok(status === 200 || status === 404, String(status));
  return status === 200;
};

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 50000 + Math.floor(Math.random() * 5000) });
    url = lite.url;
    stopLite = lite.stop;
  }
  db = createPool(url, 1);
  await migrate(db, () => {});
  app = await buildServer({
    db,
    config: {
      host: "127.0.0.1",
      port: 0,
      logLevel: "silent",
      databaseUrl: url,
      defaultTokenBudget: 2000,
      embedding: { provider: "none", model: "test", baseUrl: "", worker: false },
      publicUrl: "http://panel.test",
      sessionCookieSecure: true,
      trustProxy: false,
    },
    embedder: null,
  });

  const hash = await hashPassword(PASSWORD);
  for (const who of PEOPLE) {
    const user = await createUser(db, `${who}@ornek.com`, who);
    await setUserPassword(db, user.id, hash);
    ids[who] = user.id;
    const key = generateApiKey();
    await insertApiKey(db, user.id, "test", key.prefix, key.hash);
    keys[who] = key.plaintext;
    const login = await send("POST", "/v1/auth/login", {}, { email: `${who}@ornek.com`, password: PASSWORD });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    cookies[who] = String(login.headers["set-cookie"]).match(/^__Host-mc_session=([^;]*)/)![1]!;
  }
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

beforeEach(async () => {
  org = await newOrg("sahip");
  otherOrg = await newOrg("yabanci");
  await upsertOrgMember(db, org, ids.yonetici, "admin");
  await upsertOrgMember(db, org, ids.uye, "member");
  await upsertOrgMember(db, org, ids.sorumlu, "member");
  const created = await as("sahip", "POST", "/v1/teams", { orgId: org, name: "Çekirdek" });
  assert.equal(created.status, 201);
  team = created.body.id;
  await upsertTeamMember(db, team, ids.sorumlu, "maintainer");
  await upsertTeamMember(db, team, ids.uye, "member");
});

describe("organizasyon yetkileri", () => {
  test("ad: sahip ve yönetici değiştirir; üye ve yabancı değiştiremez", async () => {
    const byAdmin = await as("yonetici", "PATCH", `/v1/orgs/${org}`, { name: "  Yeni Ad  " });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.name, "Yeni Ad");
    assert.equal(byAdmin.body.role, "admin");
    assert.equal((await as("sahip", "PATCH", `/v1/orgs/${org}`, { name: "Sahip Adı" })).status, 200);
    assert.equal((await as("uye", "PATCH", `/v1/orgs/${org}`, { name: "Olmaz" })).status, 403);
    assert.equal((await as("yabanci", "PATCH", `/v1/orgs/${org}`, { name: "Olmaz" })).status, 403);
    assert.equal((await as("sahip", "PATCH", `/v1/orgs/${org}`, { name: "   " })).status, 400);
    const me = await as("uye", "GET", "/v1/me");
    assert.equal(me.body.orgs.find((o: { id: string }) => o.id === org).name, "Sahip Adı");
  });

  test("rol: yönetici üye/yönetici rolü verir ama sahip rolüne dokunamaz", async () => {
    assert.deepEqual((await as("yonetici", "PATCH", memberUrl("uye"), { role: "admin" })).body, {
      userId: ids.uye,
      role: "admin",
    });
    assert.equal((await as("yonetici", "PATCH", memberUrl("uye"), { role: "member" })).status, 200);

    assert.equal((await as("yonetici", "PATCH", memberUrl("uye"), { role: "owner" })).status, 403);
    assert.equal((await as("yonetici", "PATCH", memberUrl("yonetici"), { role: "owner" })).status, 403);
    assert.equal((await as("yonetici", "PATCH", memberUrl("sahip"), { role: "member" })).status, 403);
    assert.equal(await roleOf("sahip"), "owner");
    assert.equal(await roleOf("yonetici"), "admin");

    assert.equal((await as("uye", "PATCH", memberUrl("sorumlu"), { role: "admin" })).status, 403);
    assert.equal((await as("uye", "PATCH", memberUrl("uye"), { role: "admin" })).status, 403);
    assert.equal(await roleOf("uye"), "member");
  });

  test("rol: sahip başka sahip atar; geçersiz ve eksik rol 400, üye olmayan 404", async () => {
    assert.equal((await as("sahip", "PATCH", memberUrl("uye"), { role: "owner" })).status, 200);
    assert.equal(await roleOf("uye"), "owner");
    assert.equal((await as("sahip", "PATCH", memberUrl("uye"), { role: "kral" })).status, 400);
    assert.equal((await as("sahip", "PATCH", memberUrl("uye"), {})).status, 400);
    assert.equal((await as("sahip", "PATCH", memberUrl("yabanci"), { role: "member" })).status, 404);
    assert.equal(await roleOf("yabanci"), undefined);
  });

  test("çıkarma: üye başkasını, yönetici sahibi çıkaramaz; üye kendisi ayrılabilir", async () => {
    assert.equal((await as("uye", "DELETE", memberUrl("sorumlu"))).status, 403);
    assert.equal((await as("yonetici", "DELETE", memberUrl("sahip"))).status, 403);
    assert.equal(await roleOf("sahip"), "owner");
    assert.equal((await as("yonetici", "DELETE", memberUrl("yabanci"))).status, 404);

    const removed = await as("yonetici", "DELETE", memberUrl("sorumlu"));
    assert.equal(removed.status, 204);
    assert.equal(removed.body, undefined);
    assert.equal(await roleOf("sorumlu"), undefined);
    assert.equal((await as("uye", "DELETE", memberUrl("uye"))).status, 204);
    assert.equal(await roleOf("uye"), undefined);
    // Artık üye değil: ikinci deneme herhangi bir yabancı organizasyonla aynı yanıtı alır.
    assert.equal((await as("uye", "DELETE", memberUrl("uye"))).status, 403);
  });
});

describe("üyelik daveti: kişi kabul etmeden üye olmaz", () => {
  const invitesOf = async (who: Person): Promise<{ id: string; orgName: string; role: string }[]> =>
    (await as(who, "GET", "/v1/me/invites")).body;

  test("davet edilen, kabul edene kadar üye değildir ve hiçbir şey göremez", async () => {
    const note = await save("sahip", "davet notu", "org");
    const id = await invite("yonetici", "yabanci", "admin");
    assert.equal(await roleOf("yabanci"), undefined);
    assert.equal(await canRead("yabanci", note), false);
    assert.equal((await as("yabanci", "GET", `/v1/orgs/${org}/members`)).status, 403);
    const inTeam = await as("sahip", "POST", `/v1/teams/${team}/members`, { userId: ids.yabanci });
    assert.equal(inTeam.status, 400);

    const mine = (await invitesOf("yabanci")).find((i) => i.id === id);
    assert.equal(mine?.orgName, "Deneme");
    assert.equal(mine?.role, "admin");

    const joined = await accept("yabanci", id);
    assert.deepEqual(joined.body, { orgId: org, role: "admin" });
    assert.equal(await roleOf("yabanci"), "admin");
    assert.equal(await canRead("yabanci", note), true);
    assert.equal((await accept("yabanci", id)).status, 404);
  });

  test("reddedilen davet üyelik açmaz, sonra yeniden davet edilebilir", async () => {
    const id = await invite("sahip", "yabanci");
    assert.equal((await as("yabanci", "DELETE", `/v1/me/invites/${id}`)).status, 204);
    assert.equal((await accept("yabanci", id)).status, 404);
    assert.equal(await roleOf("yabanci"), undefined);
    await invite("sahip", "yabanci");
  });

  test("daveti yalnızca davet edilen yanıtlar; API anahtarı yanıtlayamaz", async () => {
    const id = await invite("sahip", "yabanci");
    for (const who of ["sahip", "yonetici", "uye"] as const) {
      assert.equal((await accept(who, id)).status, 404);
      assert.equal((await as(who, "DELETE", `/v1/me/invites/${id}`)).status, 404);
    }
    const byKey = await withKey("yabanci", "POST", `/v1/me/invites/${id}/accept`);
    assert.equal(byKey.status, 403);
    assert.equal(byKey.body.error, "session_required");
    assert.equal(await roleOf("yabanci"), undefined);
  });

  test("yönetici bekleyenleri görür ve iptal eder; üye ve başka organizasyonun sahibi yapamaz", async () => {
    const id = await invite("sahip", "yabanci");
    const url = `/v1/orgs/${org}/invites`;
    const list = await as("yonetici", "GET", url);
    assert.deepEqual(list.body.map((i: { id: string; email: string }) => [i.id, i.email]), [[id, "yabanci@ornek.com"]]);
    assert.equal((await as("uye", "GET", url)).status, 403);
    assert.equal((await as("uye", "DELETE", `${url}/${id}`)).status, 403);
    assert.equal((await as("yabanci", "DELETE", `/v1/orgs/${otherOrg}/invites/${id}`)).status, 404);
    assert.equal((await as("yonetici", "DELETE", `${url}/${id}`)).status, 204);
    assert.equal((await accept("yabanci", id)).status, 404);
  });

  test("bekleyen davet ikinci kez açılamaz; üye davet edemez, yönetici sahip davet edemez", async () => {
    await invite("sahip", "yabanci");
    const url = `/v1/orgs/${org}/members`;
    const again = await as("yonetici", "POST", url, { email: "yabanci@ornek.com", role: "admin" });
    assert.equal(again.status, 409);
    assert.equal((await as("uye", "POST", url, { email: "yabanci@ornek.com" })).status, 403);
    assert.equal((await as("yonetici", "POST", url, { email: "yabanci@ornek.com", role: "owner" })).status, 403);
  });

  test("davet edenin yetkisi alındıysa davet geçersizdir", async () => {
    const id = await invite("yonetici", "yabanci", "admin");
    await as("sahip", "PATCH", memberUrl("yonetici"), { role: "member" });
    const res = await accept("yabanci", id);
    assert.equal(res.status, 409);
    assert.equal(await roleOf("yabanci"), undefined);
    assert.ok(!(await invitesOf("yabanci")).some((i) => i.id === id));
  });

  test("aynı davet iki kez aynı anda kabul edilirse biri geçer", async () => {
    const id = await invite("sahip", "yabanci");
    const res = await Promise.all([accept("yabanci", id), accept("yabanci", id)]);
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 404]);
    assert.equal(await roleOf("yabanci"), "member");
  });
});

describe("son sahip koruması", () => {
  test("tek sahip rolünü düşüremez ve ayrılamaz", async () => {
    const demote = await as("sahip", "PATCH", memberUrl("sahip"), { role: "admin" });
    assert.equal(demote.status, 409);
    assert.match(demote.body.message, /tek sahibi/);
    const leave = await as("sahip", "DELETE", memberUrl("sahip"));
    assert.equal(leave.status, 409);
    assert.match(leave.body.message, /tek sahibi/);
    assert.equal(await roleOf("sahip"), "owner");
    // Aynı rolü yeniden vermek sorun değildir.
    assert.equal((await as("sahip", "PATCH", memberUrl("sahip"), { role: "owner" })).status, 200);
  });

  test("üye ekleme ucu var olan üyenin rolünü değiştiremez (yönetici tek sahibi düşüremez)", async () => {
    const body = { email: "sahip@ornek.com", role: "member" };
    assert.equal((await as("yonetici", "POST", `/v1/orgs/${org}/members`, body)).status, 409);
    assert.equal((await withKey("yonetici", "POST", `/v1/orgs/${org}/members`, body)).body.error, "session_required");
    assert.equal(await roleOf("sahip"), "owner");
    const demote = await as("sahip", "POST", `/v1/orgs/${org}/members`, { email: "yonetici@ornek.com" });
    assert.equal(demote.status, 409);
    assert.equal(await roleOf("yonetici"), "admin");
  });

  test("ikinci sahip varken biri ayrılır, kalan ayrılamaz", async () => {
    await as("sahip", "PATCH", memberUrl("yonetici"), { role: "owner" });
    assert.equal((await as("sahip", "DELETE", memberUrl("sahip"))).status, 204);
    assert.equal((await as("yonetici", "DELETE", memberUrl("yonetici"))).status, 409);
    assert.equal(await roleOf("yonetici"), "owner");
  });

  test("iki sahip aynı anda birbirini düşürürse/ayrılırsa bir sahip kalır", async () => {
    await as("sahip", "PATCH", memberUrl("yonetici"), { role: "owner" });
    const res = await Promise.all([
      as("sahip", "DELETE", memberUrl("sahip")),
      as("yonetici", "DELETE", memberUrl("yonetici")),
    ]);
    assert.deepEqual(res.map((r) => r.status).sort(), [204, 409]);
    const { rows } = await db.query("SELECT count(*)::int AS n FROM org_members WHERE org_id = $1 AND role = 'owner'", [org]);
    assert.equal(rows[0].n, 1);
  });

  test("hata sonrası transaction geri alınır, bağlantı kullanılabilir kalır", async () => {
    await as("sahip", "DELETE", memberUrl("sahip"));
    const { rows } = await db.query("SELECT 1 FROM team_members WHERE team_id = $1 AND user_id = $2", [team, ids.sahip]);
    assert.equal(rows.length, 1);
    assert.equal((await as("sahip", "GET", "/v1/me")).status, 200);
  });
});

describe("üyelikten çıkarma ve hafıza erişimi", () => {
  test("çıkarılan üye org ve ekip kayıtlarını göremez; yeniden eklenince ekipler geri gelmez", async () => {
    const orgNote = await save("sahip", "org notu kedi", "org");
    const teamNote = await save("sahip", "ekip notu köpek", "team");
    assert.equal(await canRead("uye", orgNote), true);
    assert.equal(await canRead("uye", teamNote), true);

    assert.equal((await as("yonetici", "DELETE", memberUrl("uye"))).status, 204);
    assert.equal(await canRead("uye", orgNote), false);
    assert.equal(await canRead("uye", teamNote), false);
    // API anahtarı da aynı yetkiyle çalışır.
    assert.equal((await withKey("uye", "GET", `/v1/memories/${orgNote}`)).status, 404);
    assert.equal((await as("uye", "GET", `/v1/orgs/${org}/members`)).status, 403);
    const me = await as("uye", "GET", "/v1/me");
    assert.ok(!me.body.orgs.some((o: { id: string }) => o.id === org));
    assert.ok(!me.body.teams.some((t: { id: string }) => t.id === team));

    const readd = await invite("sahip", "uye");
    assert.equal(await canRead("uye", orgNote), false);
    assert.equal((await accept("uye", readd)).status, 200);
    assert.equal(await canRead("uye", orgNote), true);
    assert.equal(await canRead("uye", teamNote), false);
    const members = await as("uye", "GET", `/v1/teams/${team}/members`);
    assert.ok(!members.body.some((m: { id: string }) => m.id === ids.uye));
  });

  test("bir organizasyondan çıkarılmak başka organizasyondaki ekipleri etkilemez", async () => {
    await upsertOrgMember(db, otherOrg, ids.uye, "member");
    const t2 = await as("yabanci", "POST", "/v1/teams", { orgId: otherOrg, name: "Diğer" });
    await upsertTeamMember(db, t2.body.id, ids.uye, "member");
    assert.equal((await as("sahip", "DELETE", memberUrl("uye"))).status, 204);
    const me = await as("uye", "GET", "/v1/me");
    const teamIds = me.body.teams.map((t: { id: string }) => t.id);
    assert.ok(teamIds.includes(t2.body.id));
    assert.ok(!teamIds.includes(team));
    await as("yabanci", "DELETE", memberUrl("uye", otherOrg));
  });
});

describe("ekip yetkileri", () => {
  test("üye listesi: organizasyondaki herkes görür, dışarıdaki 404 alır", async () => {
    // yonetici ekipte değil ama organizasyonda.
    const res = await as("yonetici", "GET", `/v1/teams/${team}/members`);
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.map((m: { displayName: string; role: string }) => [m.displayName, m.role]),
      [
        ["sahip", "maintainer"],
        ["sorumlu", "maintainer"],
        ["uye", "member"],
      ],
    );
    assert.deepEqual(Object.keys(res.body[0]).sort(), ["displayName", "email", "id", "role", "status"]);
    const outside = await as("yabanci", "GET", `/v1/teams/${team}/members`);
    const missing = await as("yabanci", "GET", `/v1/teams/${randomUUID()}/members`);
    assert.equal(outside.status, 404);
    assert.deepEqual(outside.body, missing.body);
  });

  test("ad: ekip sorumlusu ve org yöneticisi değiştirir, üye değiştiremez, çakışma 409", async () => {
    assert.equal((await as("sorumlu", "PATCH", `/v1/teams/${team}`, { name: "Platform" })).body.name, "Platform");
    assert.equal((await as("yonetici", "PATCH", `/v1/teams/${team}`, { name: "Altyapı" })).status, 200);
    assert.equal((await as("uye", "PATCH", `/v1/teams/${team}`, { name: "Olmaz" })).status, 403);
    assert.equal((await as("yabanci", "PATCH", `/v1/teams/${team}`, { name: "Olmaz" })).status, 404);
    await as("sahip", "POST", "/v1/teams", { orgId: org, name: "Tasarım" });
    const clash = await as("sorumlu", "PATCH", `/v1/teams/${team}`, { name: "Tasarım" });
    assert.equal(clash.status, 409);
    assert.match(clash.body.message, /zaten var/);
  });

  test("üye çıkarma: sorumlu çıkarır, üye yalnızca kendisi ayrılır", async () => {
    assert.equal((await as("uye", "DELETE", teamMemberUrl("sorumlu"))).status, 403);
    assert.equal((await as("yabanci", "DELETE", teamMemberUrl("uye"))).status, 404);
    assert.equal((await as("sorumlu", "DELETE", teamMemberUrl("sahip"))).status, 204);
    assert.equal((await as("uye", "DELETE", teamMemberUrl("uye"))).status, 204);
    assert.equal((await as("sorumlu", "DELETE", teamMemberUrl("uye"))).status, 404);
    // Ekipten ayrılmak organizasyon üyeliğini etkilemez.
    assert.equal(await roleOf("uye"), "member");
  });

  test("silme: yalnızca org sahibi/yöneticisi; sorumlu silemez", async () => {
    assert.equal((await as("sorumlu", "DELETE", `/v1/teams/${team}`)).status, 403);
    assert.equal((await as("uye", "DELETE", `/v1/teams/${team}`)).status, 403);
    assert.equal((await as("yabanci", "DELETE", `/v1/teams/${team}`)).status, 404);
    assert.equal((await as("yonetici", "DELETE", `/v1/teams/${team}`)).status, 204);
    assert.equal((await as("yonetici", "DELETE", `/v1/teams/${team}`)).status, 404);
  });
});

describe("ekip silinince kayıtlar", () => {
  test("kayıtlar sahibinde kişisel olarak kalır, başkaları göremez; silinmişler de korunur", async () => {
    const mine = await save("uye", "ekip kararı: postgres", "team");
    const deleted = await save("uye", "ekip notu: çöpte", "team");
    const orgNote = await save("uye", "org notu: açık", "org");
    assert.equal((await as("uye", "DELETE", `/v1/memories/${deleted}`)).status, 204);
    const project = await as("sahip", "POST", "/v1/projects", { orgId: org, name: "P", slug: "proje", teamId: team });
    assert.equal(project.status, 201, JSON.stringify(project.body));
    assert.equal(await canRead("sorumlu", mine), true);

    assert.equal((await as("sahip", "DELETE", `/v1/teams/${team}`)).status, 204);

    const own = await as("uye", "GET", `/v1/memories/${mine}`);
    assert.equal(own.status, 200);
    assert.equal(own.body.scope, "personal");
    assert.equal(own.body.teamId, null);
    assert.equal(own.body.ownerUserId, ids.uye);
    for (const who of ["sahip", "yonetici", "sorumlu", "yabanci"] as const) assert.equal(await canRead(who, mine), false, who);
    assert.equal(await canRead("sorumlu", orgNote), true);

    const { rows } = await db.query("SELECT scope, team_id, deleted_at FROM memories WHERE id = $1", [deleted]);
    assert.equal(rows[0].scope, "personal");
    assert.equal(rows[0].team_id, null);
    assert.ok(rows[0].deleted_at);
    const projects = await as("sahip", "GET", `/v1/projects?orgId=${org}`);
    assert.equal(projects.body.find((p: { id: string }) => p.id === project.body.id).teamId, null);
  });
});

describe("oturum zorunluluğu ve organizasyon yalıtımı", () => {
  test("API anahtarı hiçbir değişikliği yapamaz (403 session_required), listeyi okuyabilir", async () => {
    const attempts: [Method, string, unknown?][] = [
      ["PATCH", `/v1/orgs/${org}`, { name: "Sızıntı" }],
      ["PATCH", memberUrl("uye"), { role: "admin" }],
      ["DELETE", memberUrl("uye")],
      ["PATCH", `/v1/teams/${team}`, { name: "Sızıntı" }],
      ["DELETE", teamMemberUrl("uye")],
      ["DELETE", `/v1/teams/${team}`],
    ];
    for (const [method, url, body] of attempts) {
      const res = await withKey("sahip", method, url, body);
      assert.equal(res.status, 403, `${method} ${url}`);
      assert.equal(res.body.error, "session_required");
    }
    assert.equal(await roleOf("uye"), "member");
    assert.equal((await withKey("sahip", "GET", `/v1/teams/${team}/members`)).status, 200);
  });

  test("çerezle gelen istekte CSRF başlığı zorunlu", async () => {
    const res = await send("DELETE", memberUrl("uye"), { cookie: `${COOKIE}=${cookies.sahip}` });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, "csrf");
  });

  test("başka organizasyonun sahibi dokunamaz; yanıt olmayan organizasyonla aynı", async () => {
    const none = randomUUID();
    const pairs: [Method, (o: string) => string, unknown?][] = [
      ["PATCH", (o) => `/v1/orgs/${o}`, { name: "Olmaz" }],
      ["PATCH", (o) => memberUrl("uye", o), { role: "admin" }],
      ["DELETE", (o) => memberUrl("uye", o)],
      ["DELETE", (o) => memberUrl("yabanci", o)],
    ];
    for (const [method, url, body] of pairs) {
      const real = await as("yabanci", method, url(org), body);
      const fake = await as("yabanci", method, url(none), body);
      assert.equal(real.status, 403, `${method} ${url(org)}`);
      assert.deepEqual([real.status, real.body], [fake.status, fake.body]);
    }
    assert.equal(await roleOf("uye"), "member");
    // Kendi organizasyonunun yolundan başka organizasyonun üyesine de ulaşamaz.
    assert.equal((await as("yabanci", "DELETE", memberUrl("uye", otherOrg))).status, 404);
    assert.equal(await roleOf("uye"), "member");
  });
});
