/** Kayıt paylaşımı ve yorum uçları. Sözleşme: docs/SHARING.md. */
import { request, type Memory, type Scope } from "./api.tsx";

export const COMMENT_MAX_LENGTH = 4000;

export interface TeamName {
  id: string;
  orgId: string;
  name: string;
}

export interface Sharing {
  scope: Scope;
  /** Yalnızca ekip kapsamında. */
  teamId?: string;
}

export interface MemoryComment {
  id: string;
  memoryId: string;
  author: { id: string; displayName: string };
  mine: boolean;
  content: string;
  createdAt: string;
}

const enc = encodeURIComponent;

export const sharingApi = {
  /** Organizasyondaki tüm ekipler (adlar için); kullanıcının üyelikleri `me.teams` içindedir. */
  orgTeams: (orgId: string) => request<TeamName[]>("GET", `/v1/orgs/${enc(orgId)}/teams`),
  share: (memoryId: string, body: Sharing) =>
    request<Memory>("PATCH", `/v1/memories/${enc(memoryId)}/sharing`, { body }),
  comments: (memoryId: string) => request<MemoryComment[]>("GET", `/v1/memories/${enc(memoryId)}/comments`),
  addComment: (memoryId: string, content: string) =>
    request<MemoryComment & { redactions: number }>("POST", `/v1/memories/${enc(memoryId)}/comments`, {
      body: { content },
    }),
  deleteComment: (memoryId: string, commentId: string) =>
    request<void>("DELETE", `/v1/memories/${enc(memoryId)}/comments/${enc(commentId)}`),
};
