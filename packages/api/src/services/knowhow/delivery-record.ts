/**
 * DELIVERY HISTORY — one `events` row each time know-how actually reaches an
 * agent: its standing rules sent, or a skill loaded. `agent_standing_served`
 * keeps only the latest send per agent and channel; this keeps every one, with
 * the revision of each skill. Logged only (no fan-out), owned by the person.
 * A resend that sends no words (`unchanged`, `deferred`) records nothing.
 *
 * `isAgent` is left unset on purpose: a read is not a write and must not spend
 * the agent's daily write ceiling.
 *
 * NEVER IN THE WAY: both writers return at once, and a failure is only logged.
 */
import { createLogger } from "@synap-core/core";
import { db, inArray } from "@synap/database";
import { skills, type AgentStandingChannel } from "@synap/database/schema";
import { logEvent } from "../../lib/event-helpers.js";
import {
  requestClientKey,
  resolveWorkSession,
} from "../focus-sessions/resolve-work-session.js";

const logger = createLogger({ module: "knowhow/delivery-record" });

interface Recipient {
  /** The person the key acts for: the row's owner. */
  personUserId: string;
  agentUserId: string | undefined;
  /** The session the call names; else the calling client's own, if it has one. */
  sessionId?: string | undefined;
}

/**
 * The session this delivery was for, when KNOWN: the call's own, else the
 * client's or its run's. Never the person's unclaimed session (a guess).
 */
async function knownSession(to: Recipient): Promise<string | undefined> {
  if (to.sessionId) return to.sessionId;
  try {
    const r = await resolveWorkSession({
      userId: to.personUserId,
      clientKey: requestClientKey(to.agentUserId),
      agentUserId: to.agentUserId ?? null,
    });
    return r.source === "client" || r.source === "run"
      ? r.sessionId
      : undefined;
  } catch {
    return undefined;
  }
}

/** The standing rules' words were sent (one row per send, its rules listed). */
export function recordStandingDelivery(
  input: Recipient & {
    agentUserId: string;
    channel: AgentStandingChannel;
    version: string;
    ruleIds: string[];
  }
): void {
  void (async () => {
    const sessionId = await knownSession(input);
    // The standing read carries no revision: read it here, off the reply path.
    const rows =
      input.ruleIds.length > 0
        ? await db
            .select({ id: skills.id, revision: skills.revision })
            .from(skills)
            .where(inArray(skills.id, input.ruleIds))
        : [];
    const revisions = new Map(rows.map((r) => [r.id, r.revision]));
    await logEvent(
      input.personUserId,
      "standing.send.completed",
      {
        agentUserId: input.agentUserId,
        channel: input.channel,
        version: input.version,
        sessionId: sessionId ?? null,
        rules: input.ruleIds.map((skillId) => ({
          skillId,
          revision: revisions.get(skillId) ?? null,
        })),
      },
      {
        subjectType: "standing",
        subjectId: input.agentUserId,
        agentUserId: input.agentUserId,
        sessionId,
      }
    );
  })().catch((err) =>
    logger.warn(
      { err, agentUserId: input.agentUserId, channel: input.channel },
      "standing delivery not recorded"
    )
  );
}

/** A stored skill's body was served by `synap_load_skill`. */
export function recordSkillLoad(
  input: Recipient & {
    skillId: string;
    revision: number;
    workspaceId?: string | undefined;
  }
): void {
  void (async () => {
    const sessionId = await knownSession(input);
    await logEvent(
      input.personUserId,
      "skill.load.completed",
      {
        skillId: input.skillId,
        revision: input.revision,
        agentUserId: input.agentUserId ?? null,
        channel: "load-skill",
        sessionId: sessionId ?? null,
      },
      {
        subjectType: "skill",
        subjectId: input.skillId,
        agentUserId: input.agentUserId,
        sessionId,
        workspaceId: input.workspaceId,
      }
    );
  })().catch((err) =>
    logger.warn(
      { err, agentUserId: input.agentUserId, skillId: input.skillId },
      "skill load not recorded"
    )
  );
}
