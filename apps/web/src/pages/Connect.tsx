import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { api, ApiError, errorMessage, type OAuthGrant } from "../lib/api.tsx";
import { formatDate, formatRelative } from "../lib/format.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import {
  antigravityAgyCommand,
  antigravityMcpJson,
  claudeCodeOAuth,
  codexConfigToml,
  cursorInstallLink,
  mcpUrl,
  vscodeInstallLink,
} from "../lib/snippets.tsx";
import { CaptureInstructions, Tabs } from "../components/Capture.tsx";
import { PageHead } from "../components/Layout.tsx";
import { Alert, Button, CodeBlock, ConfirmDialog, CopyButton, Empty, ErrorState, Loading, useToast } from "../components/ui.tsx";

function Tool({
  name,
  children,
  action,
  badge,
}: {
  name: string;
  children: ReactNode;
  action?: ReactNode;
  badge?: string;
}) {
  return (
    <li className="tool">
      <div className="tool-head">
        <h3>
          {name} {badge && <span className="badge badge-muted">{badge}</span>}
        </h3>
        {action}
      </div>
      <div className="tool-body">{children}</div>
    </li>
  );
}

type AntigravitySurface = "ide" | "app" | "cli";

/**
 * Google Antigravity: IDE, Uygulama ve CLI aynı yapılandırma dosyasını paylaşır. Onayda tarayıcı
 * MINDCORE'u açar; "Bağla"dan sonra Antigravity'nin sayfası bir yetkilendirme kodu gösterir ve bu kod
 * Antigravity'deki iletişim kutusuna yapıştırılır (kaynak: plugins/antigravity/README.md).
 */
function AntigravitySteps() {
  const [surface, setSurface] = useState<AntigravitySurface>("ide");
  return (
    <div className="stack" style={{ gap: 8 }}>
      <Tabs<AntigravitySurface>
        label="Antigravity sürümü"
        value={surface}
        onChange={setSurface}
        tabs={[
          { id: "ide", label: "IDE" },
          { id: "app", label: "Uygulama" },
          { id: "cli", label: "CLI (agy)" },
        ]}
      />
      {surface === "cli" ? (
        <div className="stack" role="tabpanel" style={{ gap: 8 }}>
          <span>Terminalde bir kez çalıştırın:</span>
          <CodeBlock title="Terminal" code={antigravityAgyCommand()} />
          <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>
              <code>agy</code> içinde <code>/mcp</code> yazın; mindcore <strong>Auth Needed</strong> görünüyorsa seçip{" "}
              <strong>Authenticate</strong> deyin.
            </li>
            <li>
              Tarayıcıda MINDCORE açılır; <strong>Bağla</strong> deyin.
            </li>
            <li>Tarayıcıda gösterilen yetkilendirme kodunu kopyalayıp terminale yapıştırın.</li>
          </ol>
        </div>
      ) : (
        <div className="stack" role="tabpanel" style={{ gap: 8 }}>
          <span>
            Bu içeriği <code>~/.gemini/config/mcp_config.json</code> dosyasına ekleyin (Windows:{" "}
            <code>%USERPROFILE%\.gemini\config\mcp_config.json</code>; yalnızca bir proje için{" "}
            <code>&lt;proje&gt;/.agents/mcp_config.json</code>).
          </span>
          <CodeBlock title="mcp_config.json" code={antigravityMcpJson()} />
          <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
            {surface === "ide" ? (
              <li>
                <strong>User Settings → Customizations → Installed MCP Servers</strong> altında <strong>Refresh</strong>'e
                basın, mindcore'u bulup <strong>Authenticate</strong> deyin.
              </li>
            ) : (
              <li>
                <strong>Plugins → Installed → MCP Servers</strong> altında mindcore için <strong>Authenticate</strong> deyin.
              </li>
            )}
            <li>
              Tarayıcıda MINDCORE açılır; <strong>Bağla</strong> deyin.
            </li>
            <li>
              Antigravity'nin açtığı sayfadaki yetkilendirme kodunu kopyalayın, Antigravity'deki{" "}
              {surface === "ide" ? "iletişim kutusuna" : <strong>Enter authorization code</strong>} yapıştırıp{" "}
              <strong>Submit</strong> deyin.
            </li>
          </ol>
        </div>
      )}
      <Alert tone="info">
        <strong>Remote Agents:</strong> uzak ajan oturumları (<code>--remote-agent</code>) yerel{" "}
        <code>mcp_config.json</code> dosyanızı görmez; MINDCORE'u o ortamda ayrıca ekleyip onaylamanız gerekir. Onay ekranında
        uygulama “Google Antigravity Remote” olarak görünür.
      </Alert>
      <p className="small muted">
        Bağlantı görünmüyorsa listede <strong>Refresh</strong> (CLI'da <code>/mcp</code> → <strong>Restart</strong>) deyin.
        Belirteçler <code>~/.gemini/antigravity/mcp_oauth_tokens.json</code> dosyasında tutulur ve kendiliğinden yenilenir.
      </p>
    </div>
  );
}

/** Tek tıkla (MCP + OAuth) bağlantı seçenekleri. Kurulum rehberinde de kullanılır. */
export function ConnectOptions() {
  const url = mcpUrl();
  return (
    <div className="stack">
      <div className="mcp-url">
        <code aria-label="MCP sunucu adresi">{url}</code>
        <CopyButton text={url} label="Adresi kopyala" />
      </div>
      <p className="small muted">
        Araç bu adrese ilk bağlandığında tarayıcıda MINDCORE onay ekranı açılır; <strong>Bağla</strong> dediğinizde bağlantı
        kurulur. Anahtar kopyalamanız ya da ortam değişkeni tanımlamanız gerekmez.
      </p>
      <ul className="tools-list">
        <Tool
          name="Cursor"
          action={
            <a className="btn btn-primary btn-sm" href={cursorInstallLink()}>
              Cursor'a ekle
            </a>
          }
        >
          Düğme Cursor'u açar ve sunucuyu ekler. Ardından Cursor ayarlarındaki MCP listesinde mindcore için{" "}
          <strong>Connect</strong>'e basın.
        </Tool>
        <Tool
          name="VS Code"
          action={
            <span className="row" style={{ gap: 6 }}>
              <a className="btn btn-primary btn-sm" href={vscodeInstallLink()}>
                VS Code'a ekle
              </a>
              <a className="btn btn-sm btn-ghost" href={vscodeInstallLink(true)}>
                VS Code Insiders
              </a>
            </span>
          }
        >
          VS Code sunucu ayrıntılarını gösterir; <strong>Install</strong> deyin. Araçlar Copilot Chat'in{" "}
          <strong>Agent</strong> kipinde görünür. Bağlanmadıysa Komut Paleti'nde <strong>MCP: List Servers</strong> →
          mindcore → <strong>Start Server</strong> deyip açılan sayfada onay verin. VS Code içindeki Claude Code ve Codex
          eklentileri bu ayarı kullanmaz; onları aşağıdaki kendi adımlarıyla bağlayın.
        </Tool>
        <Tool name="Claude Code">
          <div className="stack" style={{ gap: 8 }}>
            <span>
              Terminalde çalıştırın, sonra Claude Code içinde <code>/mcp</code> yazıp mindcore için{" "}
              <strong>Authenticate</strong>'i seçin.
            </span>
            <CodeBlock title="Terminal" code={claudeCodeOAuth()} />
          </div>
        </Tool>
        <Tool name="Codex">
          <div className="stack" style={{ gap: 8 }}>
            <span>
              Bu bloğu <code>~/.codex/config.toml</code> dosyasına ekleyin (Windows:{" "}
              <code>%USERPROFILE%\.codex\config.toml</code>), sonra terminalde bir kez{" "}
              <code>codex mcp login mindcore</code> çalıştırın. IDE eklentisinde ve masaüstü uygulamasında sunucunun
              yanındaki <strong>Authenticate</strong> düğmesi aynı işi yapar.
            </span>
            <CodeBlock title="~/.codex/config.toml" code={codexConfigToml()} />
            <CodeBlock title="Terminal" code="codex mcp login mindcore" />
          </div>
        </Tool>
        <Tool name="Antigravity">
          <AntigravitySteps />
        </Tool>
        <Tool name="Claude (web ve masaüstü)">
          Ayarlar → Bağlayıcılar → <strong>Özel bağlayıcı ekle</strong>. Ad olarak “MINDCORE”, adres olarak yukarıdaki URL'yi
          girin ve <strong>Bağlan</strong> deyin.
        </Tool>
        <Tool name="Diğer MCP araçları">
          Uzak MCP (Streamable HTTP) ve OAuth destekleyen her araçta yukarıdaki adresi sunucu olarak ekleyin.
        </Tool>
      </ul>
    </div>
  );
}

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** Yerel sunucu ile bulut arasında geçiş (docs/LOCAL.md). */
function LocalServerSection() {
  const isLocal = LOCAL_HOSTS.includes(window.location.hostname);
  return (
    <section className="card card-pad stack" aria-labelledby="local-server">
      <h2 id="local-server" style={{ fontSize: "var(--step-1)" }}>
        {isLocal ? "Yerel sunucudasınız" : "Kendi bilgisayarınızda çalıştırın"}
      </h2>
      {isLocal ? (
        <p className="muted">
          Kayıtlarınız bu bilgisayarda tutuluyor ve bulut hesabınızla eşitlenmiyor. Buluta dönmek için CLI'de aşağıdaki
          komutu çalıştırın, araçlarınızı da bulut panelindeki “Araç bağla” sayfasından yeniden ekleyin.
        </p>
      ) : (
        <>
          <p className="muted">
            MINDCORE'u bulut yerine bilgisayarınızda kullanabilir, istediğiniz an geri dönebilirsiniz. Node.js 22 ve
            git yeterli. Yerel ve bulut kayıtları ayrıdır, aralarında taşınmaz.
          </p>
          <CodeBlock title="Terminal" code={"git clone https://github.com/FurkanTahaBademci/mindcore\ncd mindcore\nnpm install\nnpm run local"} />
          <p className="muted">
            Açılan yerel panelde “Araç bağla” sayfası araçlarınızı yerel adrese bağlar. CLI'yi yönlendirmek için:
          </p>
        </>
      )}
      <CodeBlock title="Terminal" code={isLocal ? "mindcore use cloud" : "mindcore use local\nmindcore login"} />
    </section>
  );
}

/** Bağlı uygulamalar. Uç henüz yayında değilse (404) bölüm gizlenir. */
export function GrantsSection() {
  const toast = useToast();
  const grants = useAsync<OAuthGrant[] | null>(async () => {
    try {
      return (await api.oauthGrants()).grants;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return null;
      throw err;
    }
  }, []);
  const [revoking, setRevoking] = useState<OAuthGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function revoke() {
    if (!revoking) return;
    setBusy(true);
    setError(null);
    try {
      await api.revokeOAuthGrant(revoking.id);
      grants.setData((xs) => (xs ?? []).filter((g) => g.id !== revoking.id));
      toast("Bağlantı kaldırıldı");
      setRevoking(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const s = grants.state;
  if (s.status === "ready" && s.data === null) return null;
  const list = s.data ?? [];

  return (
    <section className="section" aria-labelledby="grants">
      <div className="section-head">
        <h2 id="grants">Bağlı uygulamalar</h2>
      </div>
      {s.status === "error" ? (
        <ErrorState message={s.error} onRetry={grants.reload} />
      ) : s.status === "loading" && !s.data ? (
        <div className="card">
          <Loading rows={2} />
        </div>
      ) : list.length === 0 ? (
        <div className="card">
          <Empty title="Henüz bağlı uygulama yok">
            Bir aracı bağlayıp onay verdiğinizde burada görünür. Buradan istediğiniz an bağlantıyı kaldırabilirsiniz.
          </Empty>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Uygulama</th>
                <th scope="col">Bağlanma</th>
                <th scope="col">Son kullanım</th>
                <th scope="col" className="actions">
                  <span className="sr-only">İşlemler</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((g) => (
                <tr key={g.id}>
                  <td style={{ fontWeight: 600 }}>{g.client.name}</td>
                  <td className="muted" data-label="Bağlanma">{formatDate(g.createdAt)}</td>
                  <td className="muted" data-label="Son kullanım">{g.lastUsedAt ? formatRelative(g.lastUsedAt) : "Hiç kullanılmadı"}</td>
                  <td className="actions">
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={() => {
                        setError(null);
                        setRevoking(g);
                      }}
                    >
                      Bağlantıyı kaldır
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <ConfirmDialog
        open={!!revoking}
        title={`${revoking?.client.name ?? ""} bağlantısı kaldırılsın mı?`}
        confirmLabel="Bağlantıyı kaldır"
        busy={busy}
        error={error}
        onConfirm={revoke}
        onClose={() => {
          setRevoking(null);
          setError(null);
        }}
      >
        Uygulama hafızanıza hemen erişemez olur. Yeniden kullanmak için tekrar bağlanıp onay vermeniz gerekir.
      </ConfirmDialog>
    </section>
  );
}

export function Connect() {
  useTitle("Araç bağla");
  return (
    <div className="page">
      <PageHead
        title="Araç bağla"
        lede="Yapay zekâ aracınızı MINDCORE'a tek tıkla bağlayın. Araç hafızanızı MCP üzerinden okur ve kayıt ekleyebilir."
      />
      <ConnectOptions />
      <GrantsSection />
      <LocalServerSection />
      <section className="card card-pad stack" aria-labelledby="capture">
        <h2 id="capture" style={{ fontSize: "var(--step-1)" }}>
          Otomatik kaydetme
        </h2>
        <p className="muted">
          Otomatik kaydetme varsayılan olarak kapalıdır ve proje bazında, aynı MCP bağlantısı üzerinden açılır. Kayıtları bir projeye
          bağlamak için parçaları <Link to="/projects">Projeler</Link> sayfasından alın; orada proje kimliği hazır gelir.
        </p>
        <CaptureInstructions />
      </section>
    </div>
  );
}
