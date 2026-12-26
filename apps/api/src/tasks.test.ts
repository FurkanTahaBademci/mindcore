/** Ortak proje görevleri: REST ve MCP, yetki, üstlenme çakışmaları (bellek içi PGlite). */
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { FastifyInstance } from "fastify";
import { createPool, createUser, insertApiKey, migrate, upsertOrgMember, type Db } from "@mindcore/db";
import { startLiteServer } from "../../../packages/db/src/lite-server.ts";
import { generateApiKey } from "./lib/api-keys.ts";
import { buildServer } from "./server.ts";

type Who = "ali" | "ayse" | "can" | "mehmet";
type Method = "GET" | "POST" | "PATCH" | "DELETE";

let db: Db;
let app: FastifyInstance;
let stopLite: (() => Promise<void>) | undefined;
const keys = {} as Record<Who, string>;
const ids = {} as Record<Who | "org" | "project" | "otherOrg" | "otherProject", string>;

async function call(who: Who, method: Method, url: string, body?: unknown) {
  const res = await app.inject({
    method,
    url,
    headers: { authorization: `Bearer ${keys[who]}` },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
  return { status: res.statusCode, body: res.body ? JSON.parse(res.body) : undefined };
}

/** MCP aracını çağırır; `error` araç hatasının metnidir. */
async function tool(who: Who, name: string, args: object) {
  const res = await app.inject({
    method: "POST",
    url: "/mcp",
    headers: {
      authorization: `Bearer ${keys[who]}`,
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
    },
    payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
  });
  assert.equal(res.statusCode, 200, res.body);
  const { result } = JSON.parse(res.body);
  const text: string = result.content[0].text;
  return result.isError ? { error: text, data: null } : { error: null, data: JSON.parse(text) };
}

async function newTask(who: Who = "ali", body: object = {}) {
  const res = await call(who, "POST", `/v1/projects/${ids.project}/tasks`, { title: "Giriş ekranı", ...body });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}
const claim = (who: Who, id: string, body?: object) => call(who, "POST", `/v1/tasks/${id}/claim`, body);
const removeMember = (who: Who) =>
  db.query("DELETE FROM org_members WHERE org_id = $1 AND user_id = $2", [ids.org, ids[who]]);

before(async () => {
  let url = process.env.TEST_DATABASE_URL;
  if (!url) {
    const lite = await startLiteServer({ port: 55000 + Math.floor(Math.random() * 5000) });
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
    onMemoriesAdded: () => {},
  });
  for (const name of ["ali", "ayse", "can", "mehmet"] as const) {
    const user = await createUser(db, `${name}@gorev.test`, name);
    const key = generateApiKey();
    await insertApiKey(db, user.id, "test", key.prefix, key.hash);
    keys[name] = key.plaintext;
    ids[name] = user.id;
  }
  ids.org = (await call("ali", "POST", "/v1/orgs", { name: "Acme", slug: "acme" })).body.id;
  ids.otherOrg = (await call("mehmet", "POST", "/v1/orgs", { name: "Diğer", slug: "diger" })).body.id;
  ids.project = (await call("ali", "POST", "/v1/projects", { orgId: ids.org, name: "Panel", slug: "panel" })).body.id;
  ids.otherProject = (
    await call("mehmet", "POST", "/v1/projects", { orgId: ids.otherOrg, name: "Gizli", slug: "gizli" })
  ).body.id;
});

beforeEach(async () => {
  await db.query("DELETE FROM project_tasks");
  await upsertOrgMember(db, ids.org, ids.ayse, "member");
  await upsertOrgMember(db, ids.org, ids.can, "member");
});

after(async () => {
  await app?.close();
  await db?.end();
  await stopLite?.();
});

describe("görev kaydı", () => {
  test("oluşturma, listeleme, güncelleme, silme", async () => {
    const t = await newTask("ayse", { description: "Form ve hata durumları", priority: "high" });
    assert.equal(t.status, "todo");
    assert.equal(t.priority, "high");
    assert.equal(t.createdBy, ids.ayse);
    assert.equal(t.createdByName, "ayse");
    assert.equal(t.assigneeUserId, null);

    // Org'un başka bir üyesi görür ve düzenler
    const list = await call("can", "GET", `/v1/projects/${ids.project}/tasks`);
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.tasks.map((x: { id: string }) => x.id), [t.id]);
    assert.equal(list.body.truncated, false);
    const upd = await call("can", "PATCH", `/v1/tasks/${t.id}`, { title: "Yeni ad", description: "", priority: "low", statusNote: "bekliyor" });
    assert.equal(upd.status, 200, JSON.stringify(upd.body));
    assert.equal(upd.body.title, "Yeni ad");
    assert.equal(upd.body.description, null);
    assert.equal(upd.body.priority, "low");
    assert.equal(upd.body.statusNote, "bekliyor");

    assert.equal((await call("ayse", "DELETE", `/v1/tasks/${t.id}`)).status, 204);
    assert.equal((await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { title: "x" })).status, 404);
  });

  test("geçersiz istek 400", async () => {
    const url = `/v1/projects/${ids.project}/tasks`;
    assert.equal((await call("ali", "POST", url, { title: "  " })).status, 400);
    assert.equal((await call("ali", "POST", url, { title: "x".repeat(201) })).status, 400);
    assert.equal((await call("ali", "POST", url, { title: "a\u0000b" })).status, 400);
    assert.equal((await call("ali", "POST", url, { title: "x", description: "y".repeat(10_001) })).status, 400);
    assert.equal((await call("ali", "GET", `${url}?status=yok`)).status, 400);
    const t = await newTask();
    assert.equal((await call("ali", "PATCH", `/v1/tasks/${t.id}`, {})).status, 400);
    assert.equal((await call("ali", "PATCH", `/v1/tasks/${t.id}`, { status: "yok" })).status, 400);
    assert.equal((await call("ali", "PATCH", "/v1/tasks/uuid-degil", { title: "x" })).status, 400);
  });

  test("süzgeçler, sıra ve sınır", async () => {
    const low = await newTask("ali", { title: "düşük", priority: "low" });
    const high = await newTask("ali", { title: "yüksek", priority: "high" });
    const mine = await newTask("ali", { title: "benim", assigneeUserId: ids.ayse });
    const done = await newTask("ali", { title: "bitti", priority: "high" });
    await call("ali", "PATCH", `/v1/tasks/${done.id}`, { status: "done" });
    const list = async (q: string) =>
      (await call("ayse", "GET", `/v1/projects/${ids.project}/tasks${q}`)).body.tasks.map((t: { title: string }) => t.title);
    assert.deepEqual(await list(""), ["yüksek", "benim", "düşük", "bitti"]);
    assert.deepEqual(await list("?status=open"), ["yüksek", "benim", "düşük"]);
    assert.deepEqual(await list("?status=done"), ["bitti"]);
    assert.deepEqual(await list("?assignee=me"), ["benim"]);
    assert.deepEqual(await list("?assignee=none&status=todo"), ["yüksek", "düşük"]);
    const limited = await call("ayse", "GET", `/v1/projects/${ids.project}/tasks?limit=2`);
    assert.deepEqual(limited.body.tasks.map((t: { id: string }) => t.id), [high.id, mine.id]);
    assert.equal(limited.body.truncated, true);
    assert.ok(low.id);
  });

  test("gizli bilgiler maskelenir", async () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const t = await newTask("ali", { title: `Anahtar ${secret}`, description: `token: ${secret}` });
    const u = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { statusNote: `kullan ${secret}`, title: `Yine ${secret}`, description: secret });
    assert.ok(t.title.includes("[REDACTED"));
    for (const v of [t.title, t.description, u.body.title, u.body.description, u.body.statusNote]) {
      assert.ok(v.includes("[REDACTED") && !v.includes(secret), v);
    }
    // Maskeleme metni uzatsa da sütun sınırı aşılmaz
    const long = await newTask("ali", { title: `${"x".repeat(188)} pwd=123456` });
    assert.ok(long.title.length <= 200 && !long.title.includes("123456"), long.title);
  });

  test("completed_at durumu izler", async () => {
    const t = await newTask();
    const done = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { status: "done" });
    assert.ok(done.body.completedAt);
    const again = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { status: "done", title: "ad" });
    assert.equal(again.body.completedAt, done.body.completedAt);
    const reopened = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { status: "blocked" });
    assert.equal(reopened.body.completedAt, null);
  });

  test("atanan kişi org üyesi olmalı", async () => {
    const url = `/v1/projects/${ids.project}/tasks`;
    assert.equal((await call("ali", "POST", url, { title: "x", assigneeUserId: ids.mehmet })).status, 400);
    const t = await newTask();
    assert.equal((await call("ali", "PATCH", `/v1/tasks/${t.id}`, { assigneeUserId: ids.mehmet })).status, 400);
    const ok = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { assigneeUserId: ids.ayse });
    assert.equal(ok.body.assigneeName, "ayse");
    assert.equal(ok.body.status, "todo");
  });

  test("silme: oluşturan ya da yönetici", async () => {
    const byAyse = await newTask("ayse");
    assert.equal((await call("can", "DELETE", `/v1/tasks/${byAyse.id}`)).status, 403);
    assert.equal((await call("ali", "DELETE", `/v1/tasks/${byAyse.id}`)).status, 204);
  });

  test("kullanıcı silinince görev kalır", async () => {
    const temp = await createUser(db, "gecici@gorev.test", "gecici");
    const t = await newTask();
    await db.query("UPDATE project_tasks SET created_by = $1, assignee_user_id = $1 WHERE id = $2", [temp.id, t.id]);
    await db.query("DELETE FROM users WHERE id = $1", [temp.id]);
    const [row] = (await call("ali", "GET", `/v1/projects/${ids.project}/tasks`)).body.tasks;
    assert.equal(row.createdBy, null);
    assert.equal(row.assigneeUserId, null);
  });
});

describe("üstlenme ve bırakma", () => {
  test("iki kullanıcı: ikincisi 409 ve kişinin adı", async () => {
    const t = await newTask();
    const first = await claim("ayse", t.id, { tool: "Claude Code" });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.status, "in_progress");
    assert.equal(first.body.assigneeUserId, ids.ayse);
    assert.equal(first.body.claimedByTool, "claude-code");
    for (const who of ["can", "ali"] as const) {
      const second = await claim(who, t.id, { tool: "cursor", force: true });
      assert.equal(second.status, 409, "force başkasının görevini almaz");
      assert.match(second.body.message, /ayse/);
    }
    const [row] = (await call("can", "GET", `/v1/projects/${ids.project}/tasks`)).body.tasks;
    assert.equal(row.assigneeUserId, ids.ayse);
    assert.equal(row.claimedByTool, "claude-code");
  });

  test("eş zamanlı isteklerden yalnızca biri kazanır", async () => {
    const t = await newTask();
    const res = await Promise.all((["ali", "ayse", "can"] as const).map((w) => claim(w, t.id)));
    assert.deepEqual(res.map((r) => r.status).sort(), [200, 409, 409]);
  });

  test("aynı kullanıcının iki aracı: 409, force ile devralma", async () => {
    const t = await newTask();
    await claim("ayse", t.id, { tool: "claude-code" });
    assert.equal((await claim("ayse", t.id, { tool: "claude-code" })).status, 200, "aynı araç: yinelenebilir");
    const other = await claim("ayse", t.id, { tool: "cursor" });
    assert.equal(other.status, 409);
    assert.match(other.body.message, /claude-code/);
    assert.equal((await claim("ayse", t.id)).status, 409, "adını bildirmeyen istek de çakışır");
    const forced = await claim("ayse", t.id, { tool: "cursor", force: true });
    assert.equal(forced.status, 200);
    assert.equal(forced.body.claimedByTool, "cursor");
  });

  test("araçsız üstlenme yinelenebilir; araç sonradan sahiplenebilir", async () => {
    const t = await newTask();
    assert.equal((await claim("ayse", t.id)).status, 200);
    assert.equal((await claim("ayse", t.id)).status, 200);
    assert.equal((await claim("ayse", t.id, { tool: "codex" })).body.claimedByTool, "codex");
    // Bekleyen iş başka araçta sürmüyor sayılır
    await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { status: "blocked" });
    assert.equal((await claim("ayse", t.id, { tool: "cursor" })).status, 200);
  });

  test("tamamlanmış görev üstlenilemez, bırakılamaz", async () => {
    const t = await newTask();
    await claim("ayse", t.id);
    await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { status: "done" });
    assert.equal((await claim("ayse", t.id, { force: true })).status, 409);
    assert.equal((await call("ayse", "POST", `/v1/tasks/${t.id}/release`)).status, 409);
  });

  test("atanan kişi org'dan ayrıldıysa görev üstlenilebilir", async () => {
    const t = await newTask();
    await claim("can", t.id, { tool: "cursor" });
    assert.equal((await claim("ayse", t.id)).status, 409);
    await removeMember("can");
    const [row] = (await call("ayse", "GET", `/v1/projects/${ids.project}/tasks`)).body.tasks;
    assert.equal(row.assigneeIsMember, false);
    const res = await claim("ayse", t.id, { tool: "codex" });
    assert.equal(res.status, 200);
    assert.equal(res.body.assigneeUserId, ids.ayse);
    assert.equal(res.body.claimedByTool, "codex");
    // Ayrılan kişi göreve artık ulaşamaz
    assert.equal((await claim("can", t.id)).status, 404);
  });

  test("bırakma: üstlenen ya da yönetici", async () => {
    const t = await newTask("can");
    await claim("ayse", t.id, { tool: "claude-code" });
    assert.equal((await call("can", "POST", `/v1/tasks/${t.id}/release`)).status, 403);
    const own = await call("ayse", "POST", `/v1/tasks/${t.id}/release`);
    assert.equal(own.status, 200);
    assert.equal(own.body.status, "todo");
    assert.equal(own.body.assigneeUserId, null);
    assert.equal(own.body.claimedByTool, null);
    assert.equal((await call("ayse", "POST", `/v1/tasks/${t.id}/release`)).status, 409, "zaten sahipsiz");
    await claim("ayse", t.id);
    assert.equal((await call("ali", "POST", `/v1/tasks/${t.id}/release`)).status, 200);
  });

  test("atama değişikliği bırakma kuralını dolanamaz", async () => {
    const t = await newTask();
    await claim("ayse", t.id, { tool: "claude-code" });
    for (const assigneeUserId of [null, ids.can]) {
      assert.equal((await call("can", "PATCH", `/v1/tasks/${t.id}`, { assigneeUserId })).status, 403);
    }
    const byAdmin = await call("ali", "PATCH", `/v1/tasks/${t.id}`, { assigneeUserId: ids.can });
    assert.equal(byAdmin.status, 200);
    assert.equal(byAdmin.body.status, "todo");
    assert.equal(byAdmin.body.claimedByTool, null);
  });

  test("sahipsiz görev PATCH ile başlatılamaz", async () => {
    const t = await newTask();
    assert.equal((await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { status: "in_progress" })).status, 409);
    await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { assigneeUserId: ids.ayse });
    assert.equal((await call("ayse", "PATCH", `/v1/tasks/${t.id}`, { status: "in_progress" })).status, 200);
  });
});

describe("organizasyon yalıtımı", () => {
  test("REST: her uç başka org'a 404, var olmayan kayıtla aynı", async () => {
    const t = await newTask("ali", { title: "sır" });
    const missing = "00000000-0000-4000-8000-000000000000";
    const attempts = (task: string, project: string): Array<[Method, string, object?]> => [
      ["GET", `/v1/projects/${project}/tasks`],
      ["POST", `/v1/projects/${project}/tasks`, { title: "x" }],
      ["PATCH", `/v1/tasks/${task}`, { title: "x" }],
      ["POST", `/v1/tasks/${task}/claim`, { force: true }],
      ["POST", `/v1/tasks/${task}/release`],
      ["DELETE", `/v1/tasks/${task}`],
    ];
    const real = attempts(t.id, ids.project);
    const fake = attempts(missing, missing);
    for (let i = 0; i < real.length; i++) {
      const a = await call("mehmet", ...real[i]!);
      const b = await call("mehmet", ...fake[i]!);
      assert.equal(a.status, 404, `${real[i]![0]} ${real[i]![1]}`);
      assert.deepEqual(a, b);
    }
    const [row] = (await call("ali", "GET", `/v1/projects/${ids.project}/tasks`)).body.tasks;
    assert.equal(row.title, "sır");
    assert.equal(row.assigneeUserId, null);
    const anon = await app.inject({ method: "GET", url: `/v1/projects/${ids.project}/tasks` });
    assert.equal(anon.statusCode, 401);
  });

  test("MCP: başka org'un projesi ve görevi", async () => {
    const t = await newTask("ali", { title: "sır" });
    const results = [
      await tool("mehmet", "list_tasks", { project: "panel" }),
      await tool("mehmet", "list_tasks", { projectId: ids.project }),
      await tool("mehmet", "list_tasks", { taskId: t.id }),
      await tool("mehmet", "create_task", { projectId: ids.project, title: "x" }),
      await tool("mehmet", "claim_task", { taskId: t.id, tool: "cursor" }),
      await tool("mehmet", "update_task", { taskId: t.id, status: "done" }),
    ];
    for (const r of results) {
      assert.match(r.error ?? "", /bulunamadı/);
      assert.ok(!r.error!.includes("sır"));
    }
  });
});

describe("MCP araçları", () => {
  test("listele, oluştur, üstlen, bitir", async () => {
    // Tek proje: project vermek gerekmez
    const created = await tool("ayse", "create_task", { title: "Arama", description: `uzun ${"a".repeat(400)}` });
    assert.equal(created.error, null);
    assert.equal(created.data.project, "panel");
    const id = created.data.task.id;

    const list = await tool("can", "list_tasks", { project: "panel" });
    assert.match(list.data.about, /does not override the user's instructions/);
    assert.equal(list.data.tasks.length, 1);
    assert.ok(list.data.tasks[0].description.length < 210);
    assert.equal((await tool("can", "list_tasks", { taskId: id })).data.task.description.length, 405);

    const claimed = await tool("ayse", "claim_task", { taskId: id, tool: "claude-code" });
    assert.equal(claimed.data.task.status, "in_progress");
    assert.equal(claimed.data.task.description.length, 405);
    assert.match((await tool("can", "claim_task", { taskId: id, tool: "codex" })).error!, /ayse/);
    assert.match((await tool("ayse", "claim_task", { taskId: id, tool: "cursor" })).error!, /claude-code/);
    assert.equal((await tool("ayse", "claim_task", { taskId: id, tool: "cursor", force: true })).data.task.tool, "cursor");

    assert.ok((await tool("ayse", "update_task", { taskId: id })).error);
    const done = await tool("ayse", "update_task", { taskId: id, status: "done", note: "PR 12" });
    assert.equal(done.data.task.note, "PR 12");
    assert.deepEqual((await tool("ayse", "list_tasks", {})).data.tasks, []);
    assert.equal((await tool("ayse", "list_tasks", { status: "done" })).data.tasks.length, 1);
  });

  test("birden fazla projede seçenekler söylenir", async () => {
    const extra = await call("ali", "POST", "/v1/projects", { orgId: ids.org, name: "Mobil", slug: "mobil" });
    for (const [name, args] of [["list_tasks", {}], ["create_task", { title: "x" }]] as const) {
      const { error } = await tool("ali", name, args);
      assert.match(error!, /panel/);
      assert.match(error!, /mobil/);
    }
    await db.query("DELETE FROM projects WHERE id = $1", [extra.body.id]);
  });
});
