/**
 * Test a saved key before saying it works (founder, 29 Dec 2026, decision
 * 746c54ba): a key package declares ONE cheap read of its own
 * (`spec.keyCheck.skill`, stamped on the installed capability as
 * `metadata.keyCheck` by `declaredContainerMetadata`); the check runs that
 * read with THIS credential and answers whether the service took the key.
 *
 * It is a read: nothing is written, nothing is proposed. The credential is
 * pinned through the dispatcher's own connection selector (`connectionId` =
 * this `secrets` row, which `resolveBoundCredentialRef` re-verifies as this
 * capability's, the caller's own or pod-wide, and live), so the call uses the
 * key just saved, never whatever the tool currently points at. The answer
 * never carries the key or the service's response body.
 *
 * A key is tested only with a tool that is switched on: where a tool sends its
 * keys is looked at when it is switched on, and a change switches it off.
 */

import {
  db,
  and,
  drizzleSql,
  eq,
  isNull,
  liveLinkWhere,
  or,
} from "@synap/database";
import {
  capabilities,
  links,
  secrets,
  skills,
  tools,
} from "@synap/database/schema";
import { triggerProviderAction } from "../../connectors/external-dispatch.js";
import { buildProviderRequest } from "./execute-provider-verb.js";
import { credentialKind } from "./credential-kind.js";
import { keyCheckSkillOf } from "./key-check-skill.js";

/** Why a check failed, for a surface to say it in the reader's language. */
export type KeyCheckFailure =
  /** The service answered 401 / 403: it refused the key. */
  | "refused"
  /** The service answered another 4xx. */
  | "rejected"
  /** The service answered 429 or 5xx: its trouble, not the key's. */
  | "service_error"
  /** The service could not be reached. */
  | "unreachable"
  /** The service did not answer in time. */
  | "timeout"
  /** The pod could not make the call: nothing reached the service. */
  | "not_runnable";

export type KeyCheckResult =
  /** The package declares no check: the key is saved, nothing is proven. */
  | { status: "none" }
  /** The service answered the declared read with this key. */
  | { status: "ok" }
  | {
      status: "failed";
      code: KeyCheckFailure;
      /** The service's HTTP status, when it answered. */
      httpStatus: number | null;
      /** One short English line (agents, logs). Never the key or a body. */
      reason: string;
    };

/** How long the service has to answer (a seam: tests shorten it). */
export const keyCheckClock = { timeoutMs: 10_000 };

function failed(
  code: KeyCheckFailure,
  httpStatus: number | null,
  reason: string
): KeyCheckResult {
  return { status: "failed", code, httpStatus, reason };
}

export async function checkCredentialKey(input: {
  capabilityId: string;
  credentialId: string;
  actorUserId: string;
  agentUserId?: string | null;
}): Promise<KeyCheckResult> {
  // The same floor the dispatcher holds a picked connection to: this
  // capability's, live, and the caller's own or pod-wide. Anything else reads
  // as not found (another member's private key is never confirmed to exist).
  const [row] = await db
    .select({
      id: secrets.id,
      providerIntegrationId: secrets.providerIntegrationId,
      accountHint: secrets.accountHint,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.id, input.credentialId),
        eq(secrets.capabilityId, input.capabilityId),
        or(eq(secrets.userId, input.actorUserId), eq(secrets.isPodWide, true)),
        isNull(secrets.deletedAt)
      )
    )
    .limit(1);
  if (!row) throw new Error("Credential not found for this capability.");
  // Only a direct key is checked here: an OAuth account proves itself by its
  // provider connection, a source holds no secret.
  if (credentialKind(row) !== "vault") return { status: "none" };

  const [cap] = await db
    .select({ metadata: capabilities.metadata })
    .from(capabilities)
    .where(eq(capabilities.id, input.capabilityId))
    .limit(1);
  const skillName = keyCheckSkillOf(cap?.metadata);
  if (!skillName) return { status: "none" };

  // The declared read: one of this capability's own skills, declarative.
  const [skill] = await db
    .select({
      name: skills.name,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
    })
    .from(skills)
    .innerJoin(
      links,
      and(
        eq(links.fromType, "skill"),
        eq(links.fromId, drizzleSql`${skills.id}::text`),
        eq(links.toType, "capability"),
        eq(links.toId, input.capabilityId),
        eq(links.linkType, "member_of"),
        liveLinkWhere()
      )
    )
    .where(eq(skills.name, skillName))
    .limit(1);
  const spec = skill?.kind === "declarative" ? skill.providerSpec : null;
  const isRead = spec
    ? spec.transport === "graphql"
      ? spec.graphql?.operation === "query"
      : spec.method === "GET"
    : false;
  if (!spec || !isRead) {
    throw new Error(
      `This package's key check "${skillName}" is not one of its declarative reads here.`
    );
  }

  // Its tool, among this capability's own (a name alone could match another
  // package's tool).
  const [tool] = await db
    .select({ id: tools.id, workspaceId: tools.workspaceId })
    .from(tools)
    .innerJoin(
      links,
      and(
        eq(links.fromType, "tool"),
        eq(links.fromId, drizzleSql`${tools.id}::text`),
        eq(links.toType, "capability"),
        eq(links.toId, input.capabilityId),
        eq(links.linkType, "member_of"),
        liveLinkWhere()
      )
    )
    .where(eq(tools.name, spec.tool))
    .limit(1);
  if (!tool) {
    throw new Error(
      `This package's key check names the tool "${spec.tool}", which it does not have here.`
    );
  }

  let request: ReturnType<typeof buildProviderRequest>;
  try {
    request = buildProviderRequest(spec, {});
  } catch {
    throw new Error(
      `This package's key check "${skillName}" needs parameters: it cannot run on its own.`
    );
  }
  const path = request.query
    ? `${request.path}${request.path.includes("?") ? "&" : "?"}${request.query}`
    : request.path;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), keyCheckClock.timeoutMs);
  });
  let result: Awaited<ReturnType<typeof triggerProviderAction>> | "timeout";
  try {
    result = await Promise.race([
      triggerProviderAction({
        userId: input.actorUserId,
        agentUserId: input.agentUserId ?? null,
        provider: tool.id,
        workspaceId: tool.workspaceId ?? undefined,
        method: request.method,
        path,
        body: request.body,
        baseUrlOverride: spec.baseUrlOverride,
        headers: spec.headers,
        // THIS key, re-verified by the dispatcher, never the tool's current one.
        connectionSelector: { connectionId: row.id },
        verb: skillName,
        // A read of the key's own package: no tool gate, so no proposal. Its
        // tool must be on all the same.
        alreadyApproved: true,
        onlyIfToolOn: true,
      }),
      timedOut,
    ]);
  } catch (err) {
    // The dispatcher threw before answering: the pod's failure, never the key's.
    return failed(
      "not_runnable",
      null,
      `The check could not run: ${err instanceof Error ? err.message : "the pod failed before calling the service"}.`
    );
  } finally {
    clearTimeout(timer);
  }

  if (result === "timeout") {
    return failed(
      "timeout",
      null,
      `The service did not answer within ${Math.round(keyCheckClock.timeoutMs / 1000)} seconds.`
    );
  }
  if (result.proposed === true) {
    return failed(
      "not_runnable",
      null,
      "The check could not run: the call was held for review."
    );
  }
  if (result.toolOff) {
    return failed(
      "not_runnable",
      null,
      `The key is saved but was not tested: the tool "${spec.tool}" is not switched on. ${
        tool.workspaceId
          ? "The owner of its space or a pod admin"
          : "A pod admin"
      } checks it and switches it on first.`
    );
  }
  // The service answered only when its response headers came back; any other
  // failure was the pod's own, before anything reached the service.
  const answered = result.headers !== undefined;
  if (result.success) {
    const errors = (result.body as { errors?: unknown } | null)?.errors;
    if (spec.transport === "graphql" && Array.isArray(errors) && errors.length)
      return failed(
        "rejected",
        result.status,
        "The service answered the check with an error."
      );
    return { status: "ok" };
  }
  const status = result.status;
  if (!answered) {
    return result.errorCode === "unavailable" && status === 502
      ? failed("unreachable", null, "The service could not be reached.")
      : failed(
          "not_runnable",
          null,
          `The check could not run: ${result.error ?? "the pod refused the call"}.`
        );
  }
  if (status === 401 || status === 403)
    return failed(
      "refused",
      status,
      `The service refused the key (${status}).`
    );
  if (status === 429 || status >= 500)
    return failed(
      "service_error",
      status,
      `The service had a problem answering (${status}).`
    );
  return failed(
    "rejected",
    status,
    `The service did not accept the check (${status}).`
  );
}
