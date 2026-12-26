import { z } from "zod";

/** Araç dosyalarının ortak parçaları (server.ts, task-tools.ts, comment-tools.ts). */
export const json = (data: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] });

export const projectArg = z
  .string()
  .min(1)
  .max(500)
  .optional()
  .describe("Proje: slug, ad veya git remote (ör. mindcore, github.com/acme/mindcore). projectId yerine kullanılabilir.");

/** `project` (slug, ad, git remote) ya da `projectId` → proje kimliği; ikisi de yoksa ipucu döner. */
export type ResolveProject = (args: {
  project?: string;
  projectId?: string;
}) => Promise<{ projectId: string | undefined; hint: string | null }>;
