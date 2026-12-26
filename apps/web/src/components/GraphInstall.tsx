import { useState } from "react";
import { Link } from "react-router";
import { Tabs } from "./Capture.tsx";
import { Alert, CodeBlock } from "./ui.tsx";

const CLI_URL = "https://mindcore.oynasakya.com/cli/mindcore.mjs";

type Path = "cli" | "assistant";

/** Kod grafiğinde ne saklanır, ne gönderilmez; iki yolda da aynı. */
export function GraphPrivacy() {
  return (
    <p className="small muted">
      graphify <strong>sizin makinenizde</strong> çalışır. MINDCORE'da grafik ve <strong>git'te takip edilen</strong> kaynak
      dosyaların o commit'teki anlık görüntüsü saklanır; izlenmeyen, <code>.gitignore</code>'daki ve commit edilmemiş
      değişiklikler gönderilmez. <code>.env</code>, <code>*.pem</code>, <code>*.key</code>, <code>id_rsa</code> gibi
      anahtar dosyaları ve ikili dosyalar sunucuda reddedilir; kalan metindeki gizli değerler kayıttan önce maskelenir.
    </p>
  );
}

/**
 * Kod grafiğini yükleme talimatı: CLI ya da MCP üzerinden asistan.
 * `projectSlug` verilirse komutlara `--project` olarak yazılır.
 */
export function GraphInstall({ projectSlug }: { projectSlug?: string }) {
  const [path, setPath] = useState<Path>("cli");
  const project = projectSlug ? ` --project ${projectSlug}` : "";

  return (
    <div className="stack">
      <Tabs
        label="Yükleme yolu"
        value={path}
        onChange={setPath}
        tabs={[
          { id: "cli", label: "Komut satırı (CLI)" },
          { id: "assistant", label: "Asistanla (MCP)" },
        ]}
      />

      {path === "cli" && (
        <div className="stack" role="tabpanel" aria-label="Komut satırı (CLI)">
          <ol className="graph-steps">
            <li>
              <p>
                graphify'ı kurun (Python aracı, <code>uv</code> ile):
              </p>
              <CodeBlock title="Terminal" code="uv tool install graphifyy" />
            </li>
            <li>
              <p>
                MINDCORE CLI'ını indirin. Tek dosyadır, bağımlılığı yoktur; Node 22 yeterli:{" "}
                <a href={CLI_URL} rel="noopener">
                  mindcore.mjs
                </a>
              </p>
              <CodeBlock title="Terminal" code={`curl -fsSLO ${CLI_URL}\nnode mindcore.mjs login`} />
              <p className="small muted">
                <code>login</code> tarayıcıda MINDCORE onay ekranını açar; ayrı bir anahtar oluşturmanız gerekmez.
              </p>
            </li>
            <li>
              <p>Depo kökünde grafiği oluşturup yükleyin:</p>
              <CodeBlock title="Depo kökünde" code={`node mindcore.mjs graph push --build${project}`} />
              <p className="small muted">
                <code>--build</code> önce graphify'ı çalıştırır. Yalnızca grafiği göndermek için <code>--no-source</code>{" "}
                ekleyin (o zaman kod görüntüleme ve kod araması çalışmaz).
              </p>
            </li>
            <li>
              <p>
                İsteğe bağlı: her commit'ten sonra grafik arka planda kendiliğinden güncellensin.
              </p>
              <CodeBlock title="Depo kökünde" code={`node mindcore.mjs graph hook install --build${project}`} />
            </li>
          </ol>
        </div>
      )}

      {path === "assistant" && (
        <div className="stack" role="tabpanel" aria-label="Asistanla (MCP)">
          <p>
            MINDCORE'u Claude Code, Codex ya da Cursor'a MCP ile bağladıysanız, projeyi açıp asistana şunu yazmanız yeterli:
          </p>
          <CodeBlock title="Asistana yazın" code="Bu projenin kod grafiğini MINDCORE'a yükle" />
          <p className="small muted">
            Asistan graphify ile grafiği yerelde oluşturur (kurulu değilse <code>uv tool install graphifyy</code> ile kurar),{" "}
            <code>prepare_graph_upload</code> aracıyla tek kullanımlık bir yükleme adresi alır ve dosyaları <code>curl</code> ile
            gönderir. Büyük dosyalar modelin içinden geçmez.
          </p>
          <Alert tone="info">
            Bağlantı yoksa önce <Link to="/connect">Bağlan</Link> sayfasından MINDCORE'u aracınıza ekleyin.
          </Alert>
        </div>
      )}

      <GraphPrivacy />
    </div>
  );
}
