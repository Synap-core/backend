/**
 * What the audit log shows of an event besides who, what, when and on which
 * object (`system.listAuditLogs`). Two fixed lists: the subjects that are the
 * running of the pod (spaces, members, keys, agents, connections), and the
 * fields shown of them. An event on anything people write (a record, a
 * document, a message, a request) shows none, and so does a subject or a field
 * that is not named here.
 */
import { ADMIN_SPACE_SETTINGS } from "../services/workspace-admin-row.js";

const RUNNING_THE_POD: ReadonlySet<string> = new Set([
  // spaces and who is in them
  "workspace",
  "workspaces",
  "workspaceMember",
  "workspaceMembers",
  "workspace_members",
  "projectMember",
  "projectMembers",
  "invite",
  "role",
  // people, agents and computers
  "user",
  "users",
  "agent",
  "agents",
  "agent_user",
  // keys, apps and what they may do
  "apiKey",
  "api_key",
  "api_keys",
  "access_request",
  "app",
  "application_connection",
  "capability_grant",
  "trusted_issuer",
  "trusted_issuers",
  // connections and services
  "connector",
  "messaging_account",
  "intelligence_service",
  "intelligence_services",
  "aiProvider",
]);

/** A vault entry: which one and who may use it. People name them themselves. */
const VAULT_ENTRIES: ReadonlySet<string> = new Set([
  "secret",
  "secrets",
  "vault_secret",
]);
const VAULT_FIELDS = [
  "id",
  "type",
  "provider",
  "serviceId",
  "workspaceId",
  "isPodWide",
  "grantId",
  "grantedTo",
  "scope",
  "expiresAt",
  "proposalId",
] as const;

const SHOWN_FIELDS = [
  // which one
  "id",
  "name",
  "keyId",
  "keyName",
  "keyPrefix",
  "keyType",
  "hubId",
  "publicId",
  "clientName",
  "hostname",
  "agentType",
  "templateSlug",
  "templateId",
  "integration",
  "provider",
  "providerType",
  "serviceId",
  // who and where
  "userId",
  "agentUserId",
  "linkedUserId",
  "targetUserId",
  "grantedTo",
  "grantedUserId",
  "invitedBy",
  "inviteId",
  "memberId",
  "fromUserId",
  "toUserId",
  "createdBy",
  "by",
  "workspaceId",
  "projectId",
  "anchorId",
  "spaceIds",
  "removedFromWorkspaces",
  "proposalId",
  "grantId",
  "grantableType",
  // which rights
  "role",
  "newRole",
  "scope",
  "scopes",
  "permissions",
  "grants",
  "requests",
  "access",
  "capabilities",
  "posture",
  "writesRequireProposal",
  "askFirst",
  "applyAutomatically",
  // what changed
  "kind",
  "change",
  "type",
  "mode",
  "status",
  "enabled",
  "paused",
  "operation",
  "disposition",
  "adminForced",
  "permanent",
  "bulk",
  "narrowed",
  "revokedCount",
  "revokedKeyCount",
  "removedCount",
  "revokedKeys",
  "keysRevoked",
  "keyTtlDays",
  "rotatedFromId",
  "intelligenceServiceId",
  // when
  "expiresAt",
  "revokedAt",
  "archivedAt",
] as const;

/** Of an act let through with no proof: which act and why, never on what. */
const PRESENCE_FIELDS = ["proposalType", "reason", "door"] as const;

const pick = (
  from: Record<string, unknown>,
  names: readonly string[]
): Record<string, unknown> =>
  Object.fromEntries(
    names.filter((n) => from[n] !== undefined).map((n) => [n, from[n]])
  );

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

/** The fields of `event.data` the audit log shows; `{}` when it shows none. */
export function auditEventData(event: {
  eventType: string;
  subjectType: string | null;
  data: unknown;
}): Record<string, unknown> {
  if (!isRecord(event.data)) return {};
  if (event.eventType === "presence.missing")
    return pick(event.data, PRESENCE_FIELDS);
  const subject = event.subjectType ?? "";
  if (VAULT_ENTRIES.has(subject))
    // The pod's own entry goes by its name; a person's does not.
    return pick(
      event.data,
      event.data.isPodWide === true ? [...VAULT_FIELDS, "name"] : VAULT_FIELDS
    );
  if (!RUNNING_THE_POD.has(subject)) return {};
  // A repository's event on a space wraps the row: `{ id, workspace }`.
  const row = isRecord(event.data.workspace)
    ? { ...event.data.workspace, ...event.data }
    : event.data;
  const shown = pick(row, SHOWN_FIELDS);
  if (isRecord(row.settings)) {
    const settings = pick(row.settings, ADMIN_SPACE_SETTINGS);
    if (Object.keys(settings).length > 0) shown.settings = settings;
  }
  return shown;
}
