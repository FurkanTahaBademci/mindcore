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
