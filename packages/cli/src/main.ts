#!/usr/bin/env node
/**
 * MINDCORE komut satırı (docs/CODE-GRAPH.md "CLI"). Bağımlılıksız; `npm run build -w @mindcore/cli`
 * tek dosyalık dist/mindcore.mjs üretir.
 */
import { spawn } from "node:child_process";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Session } from "./api.ts";
import { credentialsPath, readCredentials, removeServer, resolveServerUrl, serverAlias, setServer, writeCredentials } from "./credentials.ts";
import { CliError } from "./errors.ts";
import { gitAvailable, repoInfo } from "./git.ts";
import { graphPush } from "./graph.ts";
import { installHook, uninstallHook } from "./hook.ts";
import {
  buildAuthorizeUrl,
  challengeFor,
  createVerifier,
  discover,
  exchangeCode,
  randomState,
  registerClient,
  resourceFor,
  revokeToken,
  startLoopback,
} from "./oauth.ts";
import { describeProjects } from "./project.ts";
import { createUi } from "./ui.ts";

export const VERSION = "0.1.0";

const HELP = `MINDCORE CLI ${VERSION}

Kullanım:
  mindcore login [--url <adres>]        Tarayıcıda onayla giriş yap (OAuth)
  mindcore logout                       Oturumu iptal et ve yerel kimliği sil
  mindcore whoami                       Giriş yapılan hesabı göster
  mindcore use [local|cloud|<adres>]    Sunucuyu değiştir (yerel/bulut); değersiz: seçili olanı göster
  mindcore projects                     Erişebildiğin projeleri listele
  mindcore graph push [seçenekler]      Kod grafiğini ve kaynak kodu yükle
      --project <slug|id>               Proje (varsayılan: depo klasörü adı / origin)
      --dir <klasör>                    Depo klasörü (varsayılan: .)
      --build                           Önce graphify ile grafiği üret/güncelle
      --no-source                       Yalnız grafiği gönder (kaynak kod gönderilmez)
      --quiet                           Yalnız hataları yaz, soru sorma
  mindcore graph hook install [--build] [--project <slug|id>]
                                        git post-commit kancası kur (arka planda push)
  mindcore graph hook uninstall         Kancayı kaldır (diğer kanca içeriği korunur)

Ortak seçenekler:
  --url <adres>    Sunucu (varsayılan https://mindcore.oynasakya.com; ya da MINDCORE_URL)
  -h, --help       Yardım    -v, --version  Sürüm

Kaynak koddan yalnızca git'te takip edilen ve commit edilmiş dosyalar gönderilir (git archive HEAD).`;

const LOGIN_TIMEOUT_MS = 5 * 60_000;

/** Varsayılan tarayıcıda açar; açılamazsa adres zaten ekrana basılmıştır. */
function openBrowser(url: string) {
  try {
    const opts = { stdio: "ignore" as const, detached: true, windowsHide: true };
    const child =
      process.platform === "win32"
        ? // `start` cmd yerleşiği; adres tırnak içinde, & karakterleri cmd'ye komut ayırıcı olarak gitmez.
          spawn("cmd.exe", ["/d", "/s", "/c", `start "" "${url}"`], { ...opts, windowsVerbatimArguments: true })
        : spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], opts);
    child.on("error", () => {});
    child.unref();
  } catch {
    /* elle açılır */
  }
}

interface Ctx {
  url: string;
  path: string;
}

function context(urlFlag: string | undefined): Ctx {
  const path = credentialsPath();
  return { path, url: resolveServerUrl(urlFlag, process.env, readCredentials(path)) };
}

async function login(ctx: Ctx) {
  const meta = await discover(ctx.url);
  const loopback = await startLoopback();
  try {
    const clientId = await registerClient(meta, loopback.redirectUri);
    const verifier = createVerifier();
    const state = randomState();
    const authUrl = buildAuthorizeUrl(meta, {
      clientId,
      redirectUri: loopback.redirectUri,
      challenge: challengeFor(verifier),
      state,
      resource: resourceFor(ctx.url),
    });
    process.stderr.write(`Tarayıcıda MINDCORE açılıyor; "Bağla" deyin.\nAçılmazsa bu adresi kopyalayın:\n  ${authUrl}\n`);
    openBrowser(authUrl);
    const code = await loopback.waitForCode(state, meta.issuer || ctx.url, LOGIN_TIMEOUT_MS);
    const creds = await exchangeCode(meta, { clientId, code, verifier, redirectUri: loopback.redirectUri, resource: resourceFor(ctx.url) });
    writeCredentials(ctx.path, setServer(readCredentials(ctx.path), ctx.url, creds));
  } finally {
    loopback.close();
  }
  const me = await new Session(ctx.url, readCredentials(ctx.path).servers[ctx.url]!, ctx.path).me().catch(() => null);
  process.stdout.write(`Giriş yapıldı: ${me?.email ?? ctx.url}\n`);
}

async function logout(ctx: Ctx) {
  const file = readCredentials(ctx.path);
  const creds = file.servers[ctx.url];
  if (!creds) {
    process.stdout.write(`${ctx.url} için kayıtlı oturum yok.\n`);
    return;
  }
  try {
    const meta = await discover(ctx.url);
    // Yenileme belirtecini iptal etmek tüm bağlantıyı (izni) kapatır.
    if (creds.refreshToken) await revokeToken(meta, creds.clientId, creds.refreshToken, "refresh_token");
    await revokeToken(meta, creds.clientId, creds.accessToken, "access_token");
  } catch {
    process.stderr.write("Uyarı: sunucuya ulaşılamadı; bağlantıyı panelden (Hesap → Bağlı uygulamalar) kaldırabilirsiniz.\n");
  }
  writeCredentials(ctx.path, removeServer(readCredentials(ctx.path), ctx.url));
  process.stdout.write("Çıkış yapıldı.\n");
}

async function whoami(ctx: Ctx) {
  const me = await Session.load(ctx.url, ctx.path).me();
  if (!me) {
    process.stdout.write(`Oturum geçerli (${ctx.url}).\n`);
    return;
  }
  process.stdout.write(`${me.name ? `${me.name} <${me.email ?? "?"}>` : (me.email ?? "?")}\nSunucu: ${ctx.url}\n`);
  if (me.orgs.length) {
    process.stdout.write(`Organizasyonlar: ${me.orgs.map((o) => `${o.name ?? o.slug}${o.role ? ` (${o.role})` : ""}`).join(", ")}\n`);
  }
}

/** Sunucu seçimi. Oturumlar sunucu başına saklanır; geçiş yaparken çıkış gerekmez. */
function use(ctx: Ctx, target: string | undefined) {
  if (!target) {
    const signedIn = !!readCredentials(ctx.path).servers[ctx.url];
    process.stdout.write(`Seçili sunucu: ${ctx.url}${signedIn ? "" : " (giriş yapılmadı)"}\n`);
    return;
  }
  const url = serverAlias(target);
  const file = { ...readCredentials(ctx.path), current: url };
  writeCredentials(ctx.path, file);
  process.stdout.write(`Seçili sunucu: ${url}\n`);
  if (!file.servers[url]) process.stdout.write("Bu sunucuda oturum yok; giriş için: mindcore login\n");
  const env = process.env.MINDCORE_URL;
  if (env && resolveServerUrl(undefined, process.env, file) !== url) {
    process.stderr.write(`Uyarı: MINDCORE_URL=${env} tanımlı ve bu seçimin önüne geçer; kaldırın ya da değiştirin.\n`);
  }
}

async function projects(ctx: Ctx) {
  const list = await Session.load(ctx.url, ctx.path).listProjects();
  process.stdout.write(`${describeProjects(list)}\n`);
}

function hookCommand(action: string | undefined, dir: string, build: boolean, project?: string) {
  if (!gitAvailable()) throw new CliError("git bulunamadı.");
  const repo = repoInfo(dir);
  if (!repo) throw new CliError("Bu klasör bir git deposu değil.");
  const hookPath = join(repo.hooksDir, "post-commit");
  if (action === "install") {
    const script = process.argv[1];
    const r = installHook(
      hookPath,
      [...(build ? ["--build"] : []), ...(project ? ["--project", project] : [])],
      script?.endsWith(".mjs") ? resolve(script) : undefined,
    );
    process.stdout.write(
      `${r === "updated" ? "Kanca güncellendi" : "Kanca kuruldu"}: ${hookPath}\n` +
        "Her commit'ten sonra kod grafiği arka planda yüklenir; günlük: .git/mindcore-push.log\n",
    );
    return;
  }
  if (action === "uninstall") {
    const r = uninstallHook(hookPath);
    process.stdout.write(
      r === "not-installed"
        ? "MINDCORE kancası kurulu değil.\n"
        : r === "removed"
          ? `Kanca kaldırıldı: ${hookPath}\n`
          : `MINDCORE bloğu kaldırıldı; kancadaki diğer komutlar korundu: ${hookPath}\n`,
    );
    return;
  }
  throw new CliError("Kullanım: mindcore graph hook install|uninstall");
}

export async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      url: { type: "string" },
      project: { type: "string" },
      dir: { type: "string", default: "." },
      build: { type: "boolean", default: false },
      "no-source": { type: "boolean", default: false },
      quiet: { type: "boolean", short: "q", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
  const [cmd, sub, action] = positionals;
  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (values.help || !cmd || cmd === "help") {
    process.stdout.write(`${HELP}\n`);
    return 0;
  }
  const ctx = context(values.url);
  switch (cmd) {
    case "login":
      await login(ctx);
      return 0;
    case "logout":
      await logout(ctx);
      return 0;
    case "whoami":
      await whoami(ctx);
      return 0;
    case "use":
      use(ctx, sub);
      return 0;
    case "projects":
      await projects(ctx);
      return 0;
    case "graph":
      if (sub === "push") {
        const ui = createUi(values.quiet);
        await graphPush(
          Session.load(ctx.url, ctx.path),
          { project: values.project, dir: values.dir, build: values.build, source: !values["no-source"], quiet: values.quiet },
          ui,
        );
        return 0;
      }
      if (sub === "hook") {
        hookCommand(action, values.dir, values.build, values.project);
        return 0;
      }
      throw new CliError("Kullanım: mindcore graph push | mindcore graph hook install|uninstall");
    default:
      throw new CliError(`Bilinmeyen komut: ${cmd}. Yardım için: mindcore --help`);
  }
}

/** Doğrudan çalıştırıldıysa (testlerde içe aktarılınca değil). */
const invokedDirectly = (() => {
  const entry = process.argv[1]?.replace(/\\/g, "/") ?? "";
  return /(?:mindcore(?:\.mjs)?|main\.ts)$/.test(entry) || entry.endsWith("/.bin/mindcore");
})();

if (invokedDirectly) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      if (err instanceof CliError) {
        process.stderr.write(`${err.message}\n`);
        process.exit(err.exitCode);
      }
      if (err instanceof Error && "code" in err && String((err as { code: unknown }).code).startsWith("ERR_PARSE_ARGS")) {
        process.stderr.write(`${err.message}\nYardım için: mindcore --help\n`);
        process.exit(64);
      }
      process.stderr.write(`Beklenmeyen hata: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exit(1);
    },
  );
}


