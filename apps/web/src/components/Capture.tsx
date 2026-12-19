import { useState } from "react";
import { antigravityRules, captureHooksJson, CLAUDE_SERVER_NAMES, cursorRules } from "../lib/snippets.tsx";
import { Alert, CodeBlock } from "./ui.tsx";

export function Tabs<T extends string>({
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

type Tool = "claude-code" | "codex" | "cursor" | "antigravity";

/** Ne kaydedilir; tüm araç sekmelerinde aynı. */
export function CaptureWhat() {
  return (
    <p className="small muted">
      Otomatik kaydetmede her turun <strong>kullanıcı istemi</strong> ve asistanın <strong>son yanıtı</strong> gönderilir;
      ara mesajlar, araç çağrıları ve dosya içerikleri gönderilmez. Bilinen gizli anahtar biçimleri sunucuda kayıttan önce
      maskelenir. Otomatik kaydetme varsayılan olarak kapalıdır ve yalnızca kancayı eklediğiniz projede çalışır.
    </p>
  );
}

/**
 * Araç başına otomatik kayıt / kural talimatları. Proje kimliği verilirse kanca parçalarına yazılır.
 */
export function CaptureInstructions({ projectId }: { projectId?: string }) {
  const [tool, setTool] = useState<Tool>("claude-code");
  const [server, setServer] = useState<keyof typeof CLAUDE_SERVER_NAMES>("mcp");

  return (
    <div className="stack">
      <Tabs
        label="Araç"
        value={tool}
        onChange={setTool}
        tabs={[
          { id: "claude-code", label: "Claude Code" },
          { id: "codex", label: "Codex" },
          { id: "cursor", label: "Cursor" },
          { id: "antigravity", label: "Antigravity" },
        ]}
      />

      {tool === "claude-code" && (
        <div className="stack" role="tabpanel">
          <p>
            Aşağıdaki bloğu projenin <code>.claude/settings.local.json</code> dosyasına ekleyin (yalnızca sizin için,
            önerilen). <code>.claude/settings.json</code> dosyasına eklerseniz depo üzerinden <strong>ekipteki herkesin</strong>{" "}
            oturumu kaydedilir; bunu yalnızca ekip anlaştıysa yapın. Dosyada başka ayarlar varsa <code>hooks</code>{" "}
            anahtarını onlarla birleştirin.
          </p>
          <div className="segmented" role="group" aria-label="Claude Code'a nasıl bağladınız">
            <button type="button" aria-pressed={server === "mcp"} onClick={() => setServer("mcp")}>
              claude mcp add ile
            </button>
            <button type="button" aria-pressed={server === "plugin"} onClick={() => setServer("plugin")}>
              Eklentiyle
            </button>
          </div>
          <CodeBlock
            title=".claude/settings.local.json"
            code={captureHooksJson("claude-code", { projectId, server: CLAUDE_SERVER_NAMES[server] })}
          />
          <p className="small muted">
            Kancalar Claude Code'un kendi MCP bağlantısını kullanır; <code>/mcp</code> ile onay verilmemişse kayıt sessizce
            atlanır. Kapatmak için bloğu silin.
          </p>
        </div>
      )}

      {tool === "codex" && (
        <div className="stack" role="tabpanel">
          <p>
            Bu içeriği projenin <code>.codex/hooks.json</code> dosyasına koyun, ardından Codex'te <code>/hooks</code>{" "}
            komutuyla kancaları inceleyip <strong>güvenin</strong>. Proje Codex'te güvenilen proje olmalıdır. Dosyayı
            depoya eklerseniz depoyu güvenen herkes için çalışır; yalnızca kendiniz için istiyorsanız{" "}
            <code>.gitignore</code>'a ekleyin.
          </p>
          <CodeBlock title=".codex/hooks.json" code={captureHooksJson("codex", { projectId })} />
          <p className="small muted">
            Kancalar <code>codex mcp login mindcore</code> ile kurulan bağlantıyı kullanır; bağlantı yoksa kayıt atlanır.
            Kapatmak için dosyayı silin.
          </p>
        </div>
      )}

      {tool === "cursor" && (
        <div className="stack" role="tabpanel">
          <p>
            Cursor kancaları MCP aracı çağıramadığı için otomatik kaydetme yoktur. Bunun yerine bu kural dosyasını projede{" "}
            <code>.cursor/rules/mindcore.mdc</code> olarak kaydedin: ajan önemli anlarda (karar, kök neden, proje kuralı,
            “kaydet” dediğinizde) <code>save_memory</code> ile özet kaydeder ve işe başlarken hafızaya bakar.
          </p>
          <CodeBlock title=".cursor/rules/mindcore.mdc" code={cursorRules()} />
        </div>
      )}

      {tool === "antigravity" && (
        <div className="stack" role="tabpanel">
          <p>
            Antigravity kancaları yalnızca kabuk komutu çalıştırdığı için otomatik kaydetme yoktur. Bu kural dosyasını
            projede <code>.agents/rules/mindcore.md</code> olarak kaydedin: ajan önemli anlarda <code>save_memory</code>{" "}
            ile özet kaydeder ve işe başlarken hafızaya bakar.
          </p>
          <CodeBlock title=".agents/rules/mindcore.md" code={antigravityRules()} />
        </div>
      )}

      {(tool === "claude-code" || tool === "codex") && (
        <Alert tone="warn">
          Kancaları kullanıcı düzeyindeki ayarlara (<code>~/.claude/settings.json</code>, <code>~/.codex/hooks.json</code>)
          koymayın: o zaman her projedeki her oturum kaydedilir.
        </Alert>
      )}

      <CaptureWhat />
    </div>
  );
}
