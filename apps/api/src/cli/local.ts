/**
 * Yerel sunucu: MINDCORE'u tek komutla bu bilgisayarda çalıştırır (docs/LOCAL.md).
 *
 *   npm run local                     # http://localhost:8787, veri ~/.mindcore/local
 *   npm run local -- --port 9000
 *   npm run local -- --email ben@ornek.com   # ilk açılıştaki hesabın e-postası
 *   npm run local -- --reset-password # şifre sıfırlama bağlantısı
 *
 * Docker ve .env gerekmez: gömülü PostgreSQL (PGlite), API ve panel aynı süreçte açılır. Yalnızca
 * 127.0.0.1 dinlenir; bulut sunucusuna bağlanmaz, .env okunmaz.
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createPool, findUserByEmail, migrate } from "@mindcore/db";
import { startLiteServer } from "../../../../packages/db/src/lite-server.ts";
import { loadConfig } from "../config.ts";
import { acquireLock } from "../lib/pid-lock.ts";
import { inviteUser, issueResetLink } from "../modules/auth/invitations.ts";
import { runServer } from "../run.ts";

const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const WEB = join(ROOT, "apps", "web");

const { values } = parseArgs({
  options: {
    port: { type: "string", default: "8787" },
    dir: { type: "string", default: process.env.MINDCORE_LOCAL_DIR || join(homedir(), ".mindcore", "local") },
    email: { type: "string", default: "yerel@mindcore.local" },
    "reset-password": { type: "boolean", default: false },
    "no-open": { type: "boolean", default: false },
  },
});

const newest = (dir: string): number =>
  Math.max(
    0,
    ...readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => statSync(join(e.parentPath, e.name)).mtimeMs),
  );

/** Panel derlenmemişse ya da kaynak derlemeden yeniyse derler. */
function ensureWebBuild(): string {
  const index = join(WEB, "dist", "index.html");
  if (!existsSync(index) || newest(join(WEB, "src")) > statSync(index).mtimeMs) {
    console.log("Web paneli derleniyor…");
    const r = spawnSync("npm run web:build", { cwd: ROOT, shell: true, stdio: ["ignore", "ignore", "inherit"] });
    if (r.status !== 0) throw new Error("Web paneli derlenemedi (`npm install` çalıştırdınız mı?)");
  }
  return join(WEB, "dist");
}

const portFree = (port: number) =>
  new Promise<boolean>((done) => {
    const s = createServer();
    s.once("error", () => done(false));
    s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
  });

const freePort = () =>
  new Promise<number>((done, fail) => {
    const s = createServer();
    s.once("error", fail);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => done(port));
    });
  });

function openBrowser(url: string) {
  const [cmd, args] =
    process.platform === "win32"
      ? ["explorer.exe", [url]]
      : process.platform === "darwin"
        ? ["open", [url]]
        : ["xdg-open", [url]];
  const child = spawn(cmd as string, args as string[], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

async function main() {
  const port = Number(values.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Geçersiz port: ${values.port}`);
  if (!(await portFree(port))) {
    throw new Error(`${port} portu kullanımda. Yerel sunucu zaten açık olabilir; değilse --port ile başka port verin.`);
  }
  const webDir = ensureWebBuild();

  const dir = resolve(values.dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Aynı veri klasörünü iki süreç açarsa veritabanı bozulur.
  const release = acquireLock(join(dir, "server.pid"));
  const lite = await startLiteServer({ port: await freePort(), dataDir: join(dir, "db") });
  const url = `http://localhost:${port}`;

  const config = loadConfig({
    ...process.env,
    DATABASE_URL: lite.url,
    HOST: "127.0.0.1",
    PORT: String(port),
    LOG_LEVEL: process.env.LOG_LEVEL ?? "warn",
    PUBLIC_URL: url,
    SESSION_COOKIE_SECURE: "false",
    TRUST_PROXY: "false",
    REGISTRATION_MODE: "invite",
    EMBEDDING_CACHE_DIR: process.env.EMBEDDING_CACHE_DIR ?? join(dir, "models"),
    WEB_DIR: webDir,
  });
  // PGlite tek oturum paylaşır; havuz 1 olmalı.
  const db = createPool(lite.url, 1);
  await migrate(db, () => {});

  // İlk hesap: şifre tarayıcıda belirlenir, ekrana ya da dosyaya yazılmaz.
  const first = (await db.query<{ email: string }>("SELECT email FROM users ORDER BY created_at LIMIT 1")).rows[0];
  const user = first ? await findUserByEmail(db, first.email) : null;
  let link: string | null = null;
  if (!user || user.status === "invited") {
    link = (await inviteUser(db, url, { email: user?.email ?? values.email, displayName: user ? undefined : "Yerel kullanıcı", isAdmin: true })).url;
  } else if (values["reset-password"]) {
    link = (await issueResetLink(db, url, user)).url;
  }

  const server = await runServer(config, db);
  console.log(`\nMINDCORE bu bilgisayarda çalışıyor: ${url}`);
  console.log(`  Veri klasörü : ${dir}`);
  console.log(`  MCP adresi   : ${url}/mcp`);
  if (link) console.log(`  Şifre belirle: ${link}`);
  console.log("  CLI'yi buraya yönelt: mindcore use local   (buluta dön: mindcore use cloud)");
  console.log("  Kapatmak için Ctrl+C\n");
  if (!values["no-open"]) openBrowser(link ?? url);

  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await server.stop();
    await lite.stop();
    release();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("SIGHUP", stop);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
