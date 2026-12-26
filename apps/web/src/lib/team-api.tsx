/** Organizasyon üyeleri ve ekipler: tipler ve çağrılar. Sözleşme: docs/TEAMS.md. */
import { request, type Org, type OrgRole, type TeamMembership, type UserStatus } from "./api.tsx";

export type TeamRole = TeamMembership["role"];

interface Person {
  id: string;
  email: string;
  displayName: string;
  status: UserStatus;
}
export interface OrgMember extends Person {
  role: OrgRole;
}
export interface TeamMember extends Person {
  role: TeamRole;
}

/** Organizasyonun bekleyen daveti (yönetici görünümü). */
export interface OrgInvite {
  id: string;
  email: string;
  role: OrgRole;
  invitedBy: string;
  createdAt: string;
}

/** Kullanıcının kendisine gelen davet. */
export interface MyOrgInvite {
  id: string;
  orgName: string;
  role: OrgRole;
  invitedBy: { displayName: string; email: string };
  createdAt: string;
}

export interface TeamInfo {
  id: string;
  orgId: string;
  name: string;
}

const enc = encodeURIComponent;
const org = (id: string) => `/v1/orgs/${enc(id)}`;
const team = (id: string) => `/v1/teams/${enc(id)}`;

export const teamApi = {
  createOrg: (body: { name: string; slug: string }) => request<Org>("POST", "/v1/orgs", { body }),
  renameOrg: (orgId: string, name: string) => request<Org>("PATCH", org(orgId), { body: { name } }),

  members: (orgId: string) => request<OrgMember[]>("GET", `${org(orgId)}/members`),
  /** Davet açar; kişi kabul edene kadar üye olmaz. */
  inviteMember: (orgId: string, email: string, role: OrgRole) =>
    request<{ id: string; status: "invited"; role: OrgRole }>("POST", `${org(orgId)}/members`, { body: { email, role } }),
  orgInvites: (orgId: string) => request<OrgInvite[]>("GET", `${org(orgId)}/invites`),
  cancelInvite: (orgId: string, inviteId: string) => request<void>("DELETE", `${org(orgId)}/invites/${enc(inviteId)}`),
  myInvites: () => request<MyOrgInvite[]>("GET", "/v1/me/invites"),
  acceptInvite: (id: string) => request<{ orgId: string; role: OrgRole }>("POST", `/v1/me/invites/${enc(id)}/accept`),
  declineInvite: (id: string) => request<void>("DELETE", `/v1/me/invites/${enc(id)}`),
  setMemberRole: (orgId: string, userId: string, role: OrgRole) =>
    request<{ userId: string; role: OrgRole }>("PATCH", `${org(orgId)}/members/${enc(userId)}`, { body: { role } }),
  removeMember: (orgId: string, userId: string) => request<void>("DELETE", `${org(orgId)}/members/${enc(userId)}`),

  teams: (orgId: string) => request<TeamInfo[]>("GET", `${org(orgId)}/teams`),
  createTeam: (orgId: string, name: string) => request<TeamInfo>("POST", "/v1/teams", { body: { orgId, name } }),
  renameTeam: (teamId: string, name: string) => request<TeamInfo>("PATCH", team(teamId), { body: { name } }),
  deleteTeam: (teamId: string) => request<void>("DELETE", team(teamId)),

  teamMembers: (teamId: string) => request<TeamMember[]>("GET", `${team(teamId)}/members`),
  /** Üye zaten ekipteyse rolünü değiştirir. */
  setTeamMember: (teamId: string, userId: string, role: TeamRole) =>
    request<{ userId: string; role: TeamRole }>("POST", `${team(teamId)}/members`, { body: { userId, role } }),
  removeTeamMember: (teamId: string, userId: string) =>
    request<void>("DELETE", `${team(teamId)}/members/${enc(userId)}`),
};

export const TEAM_ROLE_LABELS: Record<TeamRole, string> = {
  maintainer: "Ekip sorumlusu",
  member: "Ekip üyesi",
};
