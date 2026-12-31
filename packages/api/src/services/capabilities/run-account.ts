/**
 * WHOSE ACCOUNT A RUN USES — read at filing, from the credential the run will
 * use, so the request is made personal to that person
 * (`personal-proposal-targets.ts`, @synap/database).
 *
 * Every credential a run resolves is resolved for the person it runs as: a
 * broker connection is listed for them, a `per_user` / `per_agent` binding
 * reads their own key, a picked connection must be theirs. So a request whose
 * run reaches one of those acts with the account of the person it was asked
 * for, and approving it as anyone else would act with THAT person's account
 * instead. The request is theirs to read and to decide, and it runs as them.
 *
 * A credential that does not resolve per person (a tool's own key, a key per
 * record) is the same whoever approves, and leaves the request as it was.
 *
 * A BUILTIN verb's handler decides in code what it touches, so each one is
 * judged once, by name, in the table that also says whether it acts with its
 * automation owner's accounts (`BUILTIN_VERB_REACH`,
 * `services/automations/outward-flow.ts`); a verb not in it, or a run whose
 * parameters carry a saved key, counts as a person's.
 */

import {
  and,
  db,
  eq,
  inArray,
  isNull,
  links,
  or,
  messagingAccounts,
  skills,
  tools,
  users,
} from "@synap/database";
import {
  deriveMessagingAccountScope,
  isUnipileHost,
} from "../../connectors/messaging-account-scope.js";
import type { ProviderVerbSpec } from "@synap/database/schema";
import {
  parseCredentialRef,
  type CredentialRefScheme,
} from "@synap-core/types/capability-manifest";
import { isUuid } from "@synap-core/types/property-render";

/** Where the reads go: the filing's own transaction when it has one. */
type Reader = Pick<typeof db, "select">;

/**
 * Does a credential of this scheme resolve per person (the acting person's own
 * connection) rather than to one fixed key? One entry per scheme the
 * dispatcher calls, so a new scheme must say.
 */
const SCHEME_RESOLVES_PER_PERSON: Record<CredentialRefScheme, boolean> = {
  // The broker lists the acting person's own connections (`resolveNangoCall`).
  nango: true,
  // The person's code host connection, verified by the Control Plane.
  "code-host": true,
  // The tool's own stored key.
  vault: false,
  // The MCP server's stored key (`resolveMcpServerAuthHeader`).
  mcp: false,
};

function credentialRefIsPerPerson(ref: string | null | undefined): boolean {
  if (!ref) return false;
  const scheme = parseCredentialRef(ref)?.scheme;
  return (
    !!scheme &&
    Object.hasOwn(SCHEME_RESOLVES_PER_PERSON, scheme) &&
    SCHEME_RESOLVES_PER_PERSON[scheme as CredentialRefScheme]
  );
}

/** A tool row (or one of its ways to connect) whose credential is the acting person's. */
function toolRowIsPerPerson(row: {
  authBinding: string | null;
  credentialRef: string | null;
}): boolean {
  return (
    row.authBinding === "per_user" ||
    row.authBinding === "per_agent" ||
    credentialRefIsPerPerson(row.credentialRef)
  );
}

/**
 * Do any of these tools, through any way to connect the run may take, use the
 * acting person's credential? `authMethod`: the way the filing pinned.
 */
async function toolsArePerPerson(
  reader: Reader,
  toolIds: readonly string[],
  authMethod: string | null
): Promise<boolean> {
  const ids = [...new Set(toolIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return false;
  const rows = await reader
    .select({
      authBinding: tools.authBinding,
      credentialRef: tools.credentialRef,
      config: tools.config,
    })
    .from(tools)
    .where(
      or(
        inArray(tools.id, ids),
        authMethod
          ? and(inArray(tools.methodOf, ids), eq(tools.authMethod, authMethod))
          : inArray(tools.methodOf, ids)
      )
    );
  // A messaging provider's host is always somebody's account, whatever key the
  // tool holds (one stored key serves every account): never nobody's.
  return rows.some(
    (row) => toolRowIsPerPerson(row) || isMessagingProviderHost(row.config)
  );
}

/** The tool's configured host, as the dispatcher composes a call on it. */
function baseUrlOf(config: unknown): string | undefined {
  const base = (config as { baseUrl?: unknown } | null)?.baseUrl;
  return typeof base === "string" && base ? base : undefined;
}

function isMessagingProviderHost(config: unknown): boolean {
  const base = baseUrlOf(config);
  if (!base) return false;
  try {
    return isUnipileHost(new URL(base).hostname);
  } catch {
    return false;
  }
}

/** The URL a tool call goes to, composed as the dispatcher composes it (`composeVaultUrl`). */
function composedUrl(baseUrl: string | undefined, path: string): URL | null {
  try {
    if (baseUrl) {
      const relPath = path.replace(/^https?:\/\/[^/]+/i, "");
      return new URL(
        `${baseUrl.replace(/\/$/, "")}/${relPath.replace(/^\//, "")}`
      );
    }
    return /^https?:\/\//i.test(path) ? new URL(path) : null;
  } catch {
    return null;
  }
}

/**
 * For a run of the tool kind on a messaging provider's host: whose messaging
 * account the call acts on, read with the dispatcher's own derivation
 * (`deriveMessagingAccountScope`, the URL it will really be sent to).
 * `undefined`: not the provider's host (the other rules decide). `"runner"`:
 * the person it runs as (no account named, the account list, a call that
 * cannot be read, or an account nobody here holds). Else the person who holds
 * the account it names, who may not be the one who asked.
 */
async function messagingAccountHolder(
  request: { targetId: string; data: Record<string, unknown> },
  reader: Reader
): Promise<string | "runner" | undefined> {
  const { data } = request;
  if (data.capabilityKind !== "tool") return undefined;
  const toolId =
    typeof data.capabilityId === "string" && data.capabilityId
      ? data.capabilityId
      : request.targetId;
  if (!isUuid(toolId)) return undefined;
  const [tool] = await reader
    .select({ config: tools.config })
    .from(tools)
    .where(eq(tools.id, toolId))
    .limit(1);
  const path = typeof data.path === "string" ? data.path : "/";
  const url = composedUrl(baseUrlOf(tool?.config), path);
  if (!url) return isMessagingProviderHost(tool?.config) ? "runner" : undefined;
  const scope = deriveMessagingAccountScope({
    method: typeof data.method === "string" ? data.method : "POST",
    url,
    query: url.searchParams,
    body: data.body ?? undefined,
  });
  if (scope.kind === "not_provider") return undefined;
  if (scope.kind !== "account") return "runner";
  const holders = await reader
    .select({ userId: messagingAccounts.userId })
    .from(messagingAccounts)
    .where(eq(messagingAccounts.externalId, scope.accountId))
    .limit(2);
  return holders.length === 1 ? holders[0]!.userId : "runner";
}

/** The tools a declarative verb's `providerSpec.tool` can name, as the dispatcher resolves it. */
async function declaredToolIds(
  reader: Reader,
  tool: string,
  workspaceId: string | null
): Promise<string[]> {
  const byRef = parseCredentialRef(tool) !== null;
  const scope = workspaceId
    ? or(isNull(tools.workspaceId), eq(tools.workspaceId, workspaceId))
    : isNull(tools.workspaceId);
  const match = byRef
    ? eq(tools.credentialRef, tool)
    : isUuid(tool)
      ? or(eq(tools.name, tool), eq(tools.id, tool))
      : eq(tools.name, tool);
  const rows = await reader
    .select({ id: tools.id })
    .from(tools)
    .where(and(match, scope));
  return rows.map((r) => r.id);
}

/** The tools a verb DECLARES (`skill → requires → tool`, as `requiredToolIdsOf`). */
async function requiredToolIds(
  reader: Reader,
  skillId: string
): Promise<string[]> {
  const rows = await reader
    .select({ toolId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "skill"),
        eq(links.fromId, skillId),
        eq(links.toType, "tool"),
        eq(links.linkType, "requires")
      )
    );
  return rows.map((r) => r.toolId);
}

/**
 * Will the run a `capability.run` request asks for act with the account of
 * the person it runs as? Read from the request's own data as every filing
 * door writes it: the tool shape (`capabilityKind: "tool"`, the tool is the
 * target) and the skill shape (`skillId`, or `capabilityId` of a skill or
 * command). A failed read throws: the request is not filed as if it used
 * nobody's account.
 */
export async function runUsesAPersonsAccount(
  request: {
    targetId: string;
    data: Record<string, unknown>;
    workspaceId: string | null;
  },
  reader: Reader = db
): Promise<boolean> {
  const { data } = request;
  const selector = data.connectionSelector as
    { connectionId?: unknown } | null | undefined;
  // A picked connection is the picker's own (`resolveBoundCredentialRef`).
  if (typeof selector?.connectionId === "string" && selector.connectionId) {
    return true;
  }
  const authMethod =
    typeof data.authMethod === "string" && data.authMethod
      ? data.authMethod
      : null;
  if (data.capabilityKind === "tool") {
    const toolId =
      typeof data.capabilityId === "string" && data.capabilityId
        ? data.capabilityId
        : request.targetId;
    return toolsArePerPerson(reader, [toolId], authMethod);
  }
  const skillId =
    typeof data.skillId === "string" && data.skillId
      ? data.skillId
      : typeof data.capabilityId === "string" && data.capabilityId
        ? data.capabilityId
        : request.targetId;
  if (!isUuid(skillId)) return false;
  const [skill] = await reader
    .select({
      name: skills.name,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
    })
    .from(skills)
    .where(eq(skills.id, skillId))
    .limit(1);
  if (!skill) return false;
  if (skill.kind === "builtin") {
    const { builtinUsesAPersonsAccount } =
      await import("../automations/outward-flow.js");
    const parameters = (data.parameters ?? data.input ?? {}) as Record<
      string,
      unknown
    >;
    return builtinUsesAPersonsAccount(skill.name, parameters);
  }
  const spec = skill.providerSpec as ProviderVerbSpec | null;
  if (spec?.tool && credentialRefIsPerPerson(spec.tool)) return true;
  const toolIds = await requiredToolIds(reader, skillId);
  if (spec?.tool) {
    toolIds.push(
      ...(await declaredToolIds(reader, spec.tool, request.workspaceId))
    );
  }
  return toolsArePerPerson(reader, toolIds, authMethod);
}

/**
 * The person whose account the run a `capability.run` request asks for will
 * use, or `null` when it uses nobody's. The ONE reading, for the filing door
 * and for a run left unread (`settle-personal-requests.ts`). `asUserId` is
 * whom the run runs as (`subjectUserId`): an agent reads as its person; an
 * agent with no person stays itself (nobody can decide it, and the expiry
 * sweep ends it). A call on a messaging provider's host is the account
 * holder's when it names an account one person here holds, even when another
 * person asked for it (the run would act on THEIR account), else the
 * runner's; never nobody's. A failed read throws.
 */
export async function personWhoseAccountRunUses(
  request: {
    targetId: string;
    data: Record<string, unknown>;
    workspaceId: string | null;
    asUserId: string;
  },
  reader: Reader = db
): Promise<string | null> {
  const holder = await messagingAccountHolder(request, reader);
  if (holder !== undefined && holder !== "runner") return holder;
  if (holder === undefined && !(await runUsesAPersonsAccount(request, reader)))
    return null;
  const [runner] = await reader
    .select({ userType: users.userType, person: users.createdByUserId })
    .from(users)
    .where(eq(users.id, request.asUserId))
    .limit(1);
  return runner?.userType === "agent" && runner.person
    ? runner.person
    : request.asUserId;
}
