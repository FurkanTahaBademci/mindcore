import { estimateTokens, truncateToTokens } from "./tokens.ts";

export interface PackableItem {
  id: string;
  kind: string;
  title: string | null;
  content: string;
  filePath: string | null;
  createdAt: Date | string;
}

export interface PackedContext {
  text: string;
  includedIds: string[];
  usedTokens: number;
  /** Bütçe nedeniyle kırpılan veya dışarıda kalan kayıt sayısı. */
  droppedCount: number;
}

function header(item: PackableItem): string {
  const date = new Date(item.createdAt).toISOString().slice(0, 10);
  const label = item.title ?? item.filePath ?? item.kind;
  return `### [${item.kind}] ${label} (${date}, id:${item.id})\n`;
}

/**
 * Sıralanmış kayıtları token bütçesine sığacak şekilde tek bir metne paketler.
 * Seçici bağlam aktarımının çekirdeği: tüm geçmiş değil, yalnızca en ilgili
 * parçalar gönderilir.
 */
export function packContext(items: PackableItem[], tokenBudget: number): PackedContext {
  const parts: string[] = [];
  const includedIds: string[] = [];
  let used = 0;
  let dropped = 0;

  for (const item of items) {
    const head = header(item);
    const remaining = tokenBudget - used - estimateTokens(head);
    if (remaining < 50) {
      dropped++;
      continue;
    }
    let body = item.content;
    if (estimateTokens(body) > remaining) {
      body = truncateToTokens(body, remaining);
      dropped++;
    }
    const block = head + body + "\n";
    parts.push(block);
    includedIds.push(item.id);
    used += estimateTokens(block);
  }

  return { text: parts.join("\n"), includedIds, usedTokens: used, droppedCount: dropped };
}
