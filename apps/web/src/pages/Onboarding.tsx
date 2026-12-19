import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { api, type Project } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { useAsync, useTitle } from "../lib/hooks.tsx";
import { dismissOnboarding } from "../lib/onboarding.tsx";
import { mcpUrl } from "../lib/snippets.tsx";
import { CaptureInstructions } from "../components/Capture.tsx";
import { ConnectOptions } from "./Connect.tsx";
import { ProjectForm } from "./Projects.tsx";
import { Alert, Button, ErrorState, Field, Loading } from "../components/ui.tsx";

const STEPS = ["Aracınızı bağlayın", "Otomatik kaydetme", "Hazır"] as const;

/**
 * Bağlantı onayını izler: açılışta mevcut bağlı uygulamaları alır, 3 sn'de bir yeniden sorar ve
 * yeni bir bağlantı görünce adını döndürür. Uç yoksa (404) ya da hata olursa izlemeyi bırakır.
 */
function useNewGrant(active: boolean) {
  const [connected, setConnected] = useState<string | null>(null);
  useEffect(() => {
    if (!active || connected) return;
    let alive = true;
    let known: Set<string> | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      try {
        const { grants } = await api.oauthGrants();
        if (!alive) return;
        if (known === null) known = new Set(grants.map((g) => g.id));
        else {
          const fresh = grants.find((g) => !known!.has(g.id));
          if (fresh) return setConnected(fresh.client.name);
        }
        timer = setTimeout(tick, 3000);
      } catch {
        /* uç yok ya da geçici hata: sessizce bırak */
      }
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [active, connected]);
  return connected;
}

export function Onboarding() {
  useTitle("Kurulum rehberi");
  const me = useMe();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [step, setStep] = useState(params.get("step") === "capture" ? 1 : 0);
  const connected = useNewGrant(step === 0);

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
                <p className="muted">Kullandığınız aracı seçin ve yönergeyi izleyin.</p>
              </div>
              <ConnectOptions />
              <div aria-live="polite">
                {connected ? (
                  <Alert tone="ok">✓ {connected} bağlandı.</Alert>
                ) : (
                  <p className="small muted row" style={{ gap: 8 }}>
                    <span className="spinner" aria-hidden="true" style={{ width: 14, height: 14 }} />
                    Onay bekleniyor; bağlandığınızda burada göreceksiniz.
                  </p>
                )}
              </div>
              <div className="wizard-nav">
                <span />
                <Button variant={connected ? "primary" : "default"} onClick={() => setStep(1)}>
                  {connected ? "Devam et" : "Bağlamadan devam et"}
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
                  sorun; araç <code>get_context</code> ile hafızaya bakar. Bağlı uygulamalarınızı “Araç bağla” sayfasında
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
          Otomatik kaydetmeyi açın (isteğe bağlı)
        </h2>
        <p className="muted">
          Otomatik kaydetme varsayılan olarak kapalıdır ve proje bazında açılır. Claude Code ve Codex'te projenin ayar dosyasına bir
          kanca bloğu eklersiniz; kayıt az önce kurduğunuz MCP bağlantısı üzerinden yapılır. Cursor ve Antigravity'de
          otomatik kaydetme yoktur; bir kural dosyasıyla ajan önemli anları kendisi kaydeder.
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
          <CaptureInstructions projectId={selected.id} />
          <p className="small muted">
            <code>scope</code>: <code>personal</code> yalnızca sizin, <code>team</code> ekibinizin, <code>org</code> tüm
            organizasyonun görmesi içindir.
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
