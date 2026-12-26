/** Organizasyon üyeleri ve ekip yönetimi: istek şemaları. */
import { z } from "zod";
import { OrgRole, TeamRole } from "./schemas.ts";

const DisplayName = z.string().trim().min(1).max(120);

export const RenameOrgInput = z.object({ name: DisplayName });
export type RenameOrgInput = z.infer<typeof RenameOrgInput>;

export const RenameTeamInput = z.object({ name: DisplayName });
export type RenameTeamInput = z.infer<typeof RenameTeamInput>;

/** Varsayılan rol yoktur: boş gövde kimseyi sessizce 'member' yapmamalı. */
export const UpdateOrgMemberInput = z.object({ role: OrgRole });
export type UpdateOrgMemberInput = z.infer<typeof UpdateOrgMemberInput>;

/** GET /v1/teams/:id/members satırı. */
export interface TeamMember {
  id: string;
  email: string;
  displayName: string;
  status: string;
  role: TeamRole;
}

/** GET /v1/orgs/:id/invites satırı: organizasyonun bekleyen daveti. */
export interface OrgInvite {
  id: string;
  email: string;
  role: OrgRole;
  /** Davet edenin adı. */
  invitedBy: string;
  createdAt: string;
}

/** GET /v1/me/invites satırı: kullanıcının kendisine gelen davet. */
export interface MyOrgInvite {
  id: string;
  orgName: string;
  role: OrgRole;
  invitedBy: { displayName: string; email: string };
  createdAt: string;
}
