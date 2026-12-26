import { Link } from "react-router";
import type { Memory, Project, SearchHit } from "../lib/api.tsx";
import { useMe } from "../lib/auth.tsx";
import { formatRelative, platformLabel, SCOPE_LABELS } from "../lib/format.tsx";
import { ScopeBadge } from "./MemorySharing.tsx";
import { KindTag } from "./ui.tsx";

type Item = Memory | SearchHit;

const isHit = (m: Item): m is SearchHit => "snippet" in m;

function titleOf(m: Item) {
  if (m.title) return m.title;
  if (m.filePath) return m.filePath;
  const text = isHit(m) ? m.snippet : m.content;
  return text.split("\n").find((l) => l.trim())?.slice(0, 120) ?? "(başlıksız)";
}

const MATCH_LABELS: Record<string, string> = { keyword: "kelime", semantic: "anlam" };

export function MemoryList({ items, projects }: { items: Item[]; projects: Project[] }) {
  const me = useMe();
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  return (
    <ul className="mem-list">
      {items.map((m) => {
        const snippet = isHit(m) ? m.snippet : m.content.slice(0, 280);
        const platform = isHit(m) ? m.platform : m.sourcePlatform;
        return (
          <li key={m.id}>
            <Link className="mem" to={`/memories/${m.id}`}>
              <KindTag kind={m.kind} />
              <span className="mem-title">{titleOf(m)}</span>
              <time className="mem-time" dateTime={m.occurredAt}>
                {formatRelative(m.occurredAt)}
              </time>
              {snippet && snippet !== titleOf(m) && <span className="mem-snippet">{snippet}</span>}
              <span className="mem-meta">
                <span>{platformLabel(platform)}</span>
                {m.scope === "personal" ? <span>{SCOPE_LABELS.personal}</span> : <ScopeBadge scope={m.scope} />}
                {/* Arama sonuçları sahibini taşımaz; yalnızca kayıt listesinde gösterilir. */}
                {!isHit(m) && m.scope !== "personal" && (
                  <span>{m.ownerUserId === me.user.id ? "Siz eklediniz" : `Ekleyen: ${m.ownerName ?? "başka bir üye"}`}</span>
                )}
                {m.projectId && projectName.get(m.projectId) && <span>{projectName.get(m.projectId)}</span>}
                {isHit(m) && (
                  <span className="match">
                    Eşleşme: {m.matchedBy.map((s) => MATCH_LABELS[s] ?? s).join(" + ")}
                    {m.similarity !== null && ` (benzerlik ${m.similarity.toFixed(2)})`}
                  </span>
                )}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
