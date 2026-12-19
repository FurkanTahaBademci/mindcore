import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, type Project } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { dismissOnboarding } from "../lib/onboarding.tsx";
import { mcpUrl, mindcoreJson } from "../lib/snippets.tsx";
import { ConnectOptions } from "./Connect.tsx";
import { ProjectForm } from "./Projects.tsx";
import { Alert, Button, CodeBlock, ErrorState, Field, Loading } from "../components/ui.tsx";

const STEPS = ["Aracını bağla", "Otomatik kayıt", "Hazır"] as const;

export function Onboarding() {
  useTitle("Kurulum rehberi");
  const me = useMe();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState(params.get("step") === "capture" ? 1 : 0);

  useEffect(() => {
    document.getElementById("wizard-title")?.focus();
  }, [step]);

  function finish() {
    dismissOnboarding(me.user.id);
    navigate("/dashboard");
  }

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Kurulum rehberi</h1>
          <p>Yapay zekâ aracınızı MCP ile MINDCORE'a bağlayın; anahtar kopyalamanız gerekmez.</p>
        </div>
        {step < 2 && (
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
                  Aracınızı bağlayın
                </h2>
                <p className="muted">
                  Kullandığınız aracı seçin. Bağlantı sırasında tarayıcıda bir onay ekranı açılır; doğru hesapla oturum
                  açtığınızı ve adresi kontrol edip <strong>Bağla</strong> deyin.
                </p>
              </div>
              <ConnectOptions />
              <div className="wizard-nav">
                <span />
                <Button variant="primary" onClick={() => setStep(1)}>
                  Devam et
                </Button>
              </div>
            </>
          )}

          {step === 1 && <CaptureStep onBack={() => setStep(0)} onNext={() => setStep(2)} />}

          {step === 2 && (
            <>
              <div className="stack">
                <h2 id="wizard-title" tabIndex={-1}>
                  Hazırsınız
                </h2>
                <p className="muted">
                  Aracınızda yeni bir oturum açın ve örneğin “bu projede veritabanı hakkında daha önce ne karar verdik?” diye
                  sorun; araç <code>get_context</code> ile hafızaya bakar. Bağladığınız araçları “Bağlan” sayfasında
                  görebilir ve kaldırabilirsiniz.
                </p>
              </div>
              <Alert tone="info">
                Bağlantı kurulmadıysa aracın MCP ayarlarında mindcore sunucusunu yeniden bağlayın ve açılan onay ekranında
                <strong> Bağla</strong> deyin. Sunucu adresi: <code>{mcpUrl()}</code>
              </Alert>
              <div className="wizard-nav">
                <Button onClick={() => setStep(1)}>Geri</Button>
                <div className="row">
                  <Link className="btn" to="/connect" onClick={() => dismissOnboarding(me.user.id)}>
                    Bağlı uygulamalar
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

function CaptureStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const me = useMe();
  const projects = useAsync<Project[]>(() => api.projects(), []);
  const [projectId, setProjectId] = useState("");
  const [creating, setCreating] = useState(false);

  const list = projects.state.status === "ready" ? projects.state.data : null;
  const selected = list?.find((p) => p.id === projectId);

  useEffect(() => {
    if (!projectId && list?.[0]) setProjectId(list[0].id);
  }, [list, projectId]);

  return (
    <>
      <div className="stack">
        <h2 id="wizard-title" tabIndex={-1}>
          Otomatik kaydı açın (isteğe bağlı)
        </h2>
        <p className="muted">
          Kayıt varsayılan olarak kapalıdır ve proje bazında açılır. Bir depoda açmak için o deponun köküne{" "}
          <code>.mindcore.json</code> dosyasını koyun; oturumlar az önce kurduğunuz MCP bağlantısı üzerinden kaydedilir.
          Dosyayı <code>.gitignore</code>'a eklemeniz önerilir.
        </p>
      </div>

      {projects.state.status === "error" ? (
        <ErrorState message={projects.state.error} onRetry={projects.reload} />
      ) : !list ? (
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
