import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, type ApiKey, type CreatedApiKey, type Project } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { dismissOnboarding } from "../lib/onboarding.tsx";
import {
  claudeMcpAdd,
  claudePlugin,
  envBash,
  envPowerShell,
  genericMcpJson,
  KEY_PLACEHOLDER,
  mcpUrl,
  mindcoreJson,
} from "../lib/snippets.tsx";
import { CreateKeyForm, NewKeyNotice } from "./ApiKeys.tsx";
import { ProjectForm } from "./Projects.tsx";
import { Alert, Button, CodeBlock, ErrorState, Field, Loading } from "../components/ui.tsx";

const STEPS = ["API anahtarı", "Claude Code'u bağla", "Otomatik kayıt", "Hazır"] as const;

function Tabs<T extends string>({
  tabs,
  value,
  onChange,
  label,
}: {
  tabs: { id: T; label: string }[];
  value: T;
  onChange: (t: T) => void;
  label: string;
}) {
  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          role="tab"
          aria-selected={value === t.id}
          tabIndex={value === t.id ? 0 : -1}
          onClick={() => onChange(t.id)}
          onKeyDown={(e) => {
            const i = tabs.findIndex((x) => x.id === value);
            if (e.key === "ArrowRight") onChange(tabs[(i + 1) % tabs.length]!.id);
            if (e.key === "ArrowLeft") onChange(tabs[(i - 1 + tabs.length) % tabs.length]!.id);
          }}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Onboarding() {
  useTitle("Kurulum rehberi");
  const me = useMe();
  const navigate = useNavigate();
  const [step, setStep] = useState(0);
  const [created, setCreated] = useState<CreatedApiKey | null>(null);
  const keys = useAsync<ApiKey[]>(() => api.apiKeys(), []);

  useEffect(() => {
    document.getElementById("wizard-title")?.focus();
  }, [step]);

  const key = created?.key ?? KEY_PLACEHOLDER;
  const activeKeys = keys.state.status === "ready" ? keys.state.data.filter((k) => !k.revokedAt) : [];

  function finish() {
    dismissOnboarding(me.user.id);
    navigate("/dashboard");
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Kurulum rehberi</h1>
          <p>Dört adımda Claude Code'u MINDCORE'a bağlayın. Diğer MCP araçları için de parçalar ikinci adımda.</p>
        </div>
        {step < 3 && (
          <Button variant="ghost" onClick={finish}>
            Şimdilik atla
          </Button>
        )}
      </div>

      <div className="wizard">
        <ol className="wizard-steps" aria-label="Adımlar">
          {STEPS.map((s, i) => (
            <li key={s} aria-current={i === step ? "step" : undefined} className={i < step ? "done" : undefined}>
              <span className="n" aria-hidden="true">
                {i < step ? "✓" : i + 1}
              </span>
              <span className="label">{s}</span>
              {i < step && <span className="sr-only">(tamamlandı)</span>}
            </li>
          ))}
        </ol>

        <section className="card wizard-panel" aria-labelledby="wizard-title">
          {step === 0 && (
            <>
              <div className="stack">
                <h2 id="wizard-title" tabIndex={-1}>
                  Bir API anahtarı oluşturun
                </h2>
                <p className="muted">
                  Araçlarınız MINDCORE'a bu anahtarla bağlanır. Anahtar size özeldir; kimseyle paylaşmayın ve depoya
                  eklemeyin.
                </p>
              </div>
              {keys.state.status === "error" ? (
                <ErrorState message={keys.state.error} onRetry={keys.reload} />
              ) : keys.state.status === "loading" ? (
                <Loading rows={2} />
              ) : created ? (
                <NewKeyNotice created={created} />
              ) : (
                <>
                  {activeKeys.length > 0 && (
                    <Alert tone="info">
                      Zaten {activeKeys.length} etkin anahtarınız var. Elinizde düz metni varsa onu kullanarak bu adımı
                      geçebilirsiniz; komutlarda <code>{KEY_PLACEHOLDER}</code> yerine kendi anahtarınızı yazın. Bu cihaz
                      için yeni bir anahtar oluşturmak daha güvenlidir.
                    </Alert>
                  )}
                  <CreateKeyForm defaultName="Claude Code" onCreated={setCreated} />
                </>
              )}
              <div className="wizard-nav">
                <span />
                <Button variant="primary" onClick={() => setStep(1)} disabled={!created && activeKeys.length === 0}>
                  {created ? "Kopyaladım, devam et" : "Devam et"}
                </Button>
              </div>
            </>
          )}

          {step === 1 && <ConnectStep apiKey={key} hasRealKey={!!created} onBack={() => setStep(0)} onNext={() => setStep(2)} />}

          {step === 2 && <CaptureStep onBack={() => setStep(1)} onNext={() => setStep(3)} />}

          {step === 3 && (
            <>
              <div className="stack">
                <h2 id="wizard-title" tabIndex={-1}>
                  Hazırsınız
                </h2>
                <p className="muted">
                  Claude Code'da yeni bir oturum açın ve <code>/mcp</code> yazın: <strong>mindcore</strong> sunucusu bağlı
                  görünmeli. Sonra örneğin “bu projede veritabanı hakkında daha önce ne karar verdik?” diye sorun; Claude
                  <code>get_context</code> aracıyla hafızaya bakar.
                </p>
              </div>
              <Alert tone="info">
                Bağlantı kurulmuyorsa ortam değişkenlerinin yeni terminalde tanımlı olduğunu ve anahtarın iptal edilmediğini
                kontrol edin. Sunucu adresi: <code>{mcpUrl()}</code>
              </Alert>
              <div className="wizard-nav">
                <Button onClick={() => setStep(2)}>Geri</Button>
                <div className="row">
                  <Link className="btn" to="/memories" onClick={() => dismissOnboarding(me.user.id)}>
                    Hafızaya git
                  </Link>
                  <Button variant="primary" onClick={finish}>
                    Panele git
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

function ConnectStep({
  apiKey,
  hasRealKey,
  onBack,
  onNext,
}: {
  apiKey: string;
  hasRealKey: boolean;
  onBack: () => void;
  onNext: () => void;
}) {
  const [method, setMethod] = useState<"plugin" | "mcp" | "other">("plugin");
  const [shell, setShell] = useState<"bash" | "ps">(() =>
    navigator.userAgent.includes("Windows") ? "ps" : "bash",
  );

  return (
    <>
      <div className="stack">
        <h2 id="wizard-title" tabIndex={-1}>
          Claude Code'u bağlayın
        </h2>
        <p className="muted">
          Eklenti hem hafızayı okur hem de izin verdiğiniz projelerde oturumları kaydeder. Yalnızca okumak istiyorsanız MCP
          sunucusunu eklemeniz yeterli.
        </p>
        {!hasRealKey && (
          <Alert tone="warn">
            Komutlarda anahtar yerine <code>{KEY_PLACEHOLDER}</code> yazıyor. Kendi anahtarınızla değiştirin.
          </Alert>
        )}
      </div>

      <Tabs
        label="Bağlantı yöntemi"
        value={method}
        onChange={setMethod}
        tabs={[
          { id: "plugin", label: "Eklenti (önerilen)" },
          { id: "mcp", label: "Yalnızca MCP" },
          { id: "other", label: "Cursor ve diğerleri" },
        ]}
      />

      {method === "plugin" && (
        <div className="stack" role="tabpanel">
          <p>1. Ortam değişkenlerini tanımlayın. Eklenti adresi ve anahtarı buradan okur.</p>
          <Tabs
            label="Kabuk"
            value={shell}
            onChange={setShell}
            tabs={[
              { id: "bash", label: "macOS / Linux" },
              { id: "ps", label: "Windows" },
            ]}
          />
          {shell === "bash" ? (
            <CodeBlock title="Terminal" code={envBash(apiKey)} />
          ) : (
            <CodeBlock title="PowerShell" code={envPowerShell(apiKey)} />
          )}
          <p>2. Eklentiyi kurun, ardından Claude Code'u yeniden başlatın.</p>
          <CodeBlock title="Claude Code" code={claudePlugin()} />
        </div>
      )}

      {method === "mcp" && (
        <div className="stack" role="tabpanel">
          <p>Bu komut MINDCORE'u tüm projelerinizde kullanılabilen bir MCP sunucusu olarak ekler.</p>
          <CodeBlock title="Terminal" code={claudeMcpAdd(apiKey)} />
          <p className="small muted">
            Bu yöntemde otomatik kayıt yoktur; Claude yine de <code>save_memory</code> aracıyla istediğiniz bilgiyi
            kaydedebilir.
          </p>
        </div>
      )}

      {method === "other" && (
        <div className="stack" role="tabpanel">
          <p>
            Cursor için <code>~/.cursor/mcp.json</code> dosyasına ekleyin. Uzak MCP (Streamable HTTP) destekleyen diğer
            araçlarda da aynı adres ve başlık kullanılır.
          </p>
          <CodeBlock title="mcp.json" code={genericMcpJson(apiKey)} />
          <div className="field">
            <span className="field-label">Elle girmek için</span>
            <span className="small">
              Adres: <code>{mcpUrl()}</code>
              <br />
              Başlık: <code>Authorization: Bearer {hasRealKey ? `${apiKey.slice(0, 10)}…` : KEY_PLACEHOLDER}</code>
            </span>
          </div>
        </div>
      )}

      <div className="wizard-nav">
        <Button onClick={onBack}>Geri</Button>
        <Button variant="primary" onClick={onNext}>
          Devam et
        </Button>
      </div>
    </>
  );
}

function CaptureStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const me = useMe();
  const projects = useAsync<Project[]>(() => api.projects(), []);
  const [projectId, setProjectId] = useState("");
  const [creating, setCreating] = useState(false);

  const list = projects.state.status === "ready" ? projects.state.data : [];
  const selected = list.find((p) => p.id === projectId);

  useEffect(() => {
    if (!projectId && list[0]) setProjectId(list[0].id);
  }, [list, projectId]);

  return (
    <>
      <div className="stack">
        <h2 id="wizard-title" tabIndex={-1}>
          Otomatik kaydı açın (isteğe bağlı)
        </h2>
        <p className="muted">
          Kayıt varsayılan olarak kapalıdır. Bir depoda açmak için o deponun köküne <code>.mindcore.json</code> dosyası
          koyun. Dosyayı <code>.gitignore</code>'a eklemeniz önerilir. Bu adım yalnızca eklentiyle çalışır.
        </p>
      </div>

      {projects.state.status === "error" ? (
        <ErrorState message={projects.state.error} onRetry={projects.reload} />
      ) : projects.state.status === "loading" ? (
        <Loading rows={2} />
      ) : list.length === 0 || creating ? (
        <div className="stack">
          <p>{list.length === 0 ? "Önce bir proje oluşturun." : "Yeni proje"}</p>
          <ProjectForm
            compact
            orgs={me.orgs}
            onCreated={(p) => {
              projects.setData((xs) => [p, ...xs]);
              setProjectId(p.id);
              setCreating(false);
            }}
          />
          {creating && (
            <div>
              <Button size="sm" variant="ghost" onClick={() => setCreating(false)}>
                Vazgeç
              </Button>
            </div>
          )}
        </div>
      ) : (
        <div className="row" style={{ alignItems: "flex-end" }}>
          <div className="grow" style={{ minWidth: 220 }}>
            <Field label="Proje">
              {(p) => (
                <select {...p} className="select" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                  {list.map((pr) => (
                    <option key={pr.id} value={pr.id}>
                      {pr.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          <Button icon="plus" onClick={() => setCreating(true)}>
            Yeni proje
          </Button>
        </div>
      )}

      {selected && !creating && (
        <div className="stack">
          <CodeBlock title=".mindcore.json" code={mindcoreJson(selected.orgId, selected.id)} />
          <p className="small muted">
            <code>scope</code>: <code>personal</code> yalnızca sizin, <code>team</code> ekibinizin, <code>org</code> tüm
            organizasyonun görmesi içindir. Gizli anahtar biçimleri kayıttan önce sunucuda maskelenir.
          </p>
        </div>
      )}

      <div className="wizard-nav">
        <Button onClick={onBack}>Geri</Button>
        <Button variant="primary" onClick={onNext}>
          {selected ? "Devam et" : "Bu adımı atla"}
        </Button>
      </div>
    </>
  );
}
