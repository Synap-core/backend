/**
 * DELIVERY HISTORY — one owed fact (`oweEvent`, `delivery: "log"`, so one
 * `events` row and no fan-out) each time know-how actually reaches an
 * agent: its standing rules sent, or a skill loaded. `agent_standing_served`
 * keeps only the latest send per agent and channel; this keeps every one, with
 * the revision of each skill. Owned by the person.
 * A resend that sends no words (`unchanged`, `deferred`) records nothing.
 *
 * A record of its own reader (`OWN_READER_EVENT_TYPES`): no general read, list,
 * live stream or pod sync returns it. Its session is in `data.sessionId` only,
 * never the row's `session_id`: a delivery is not the agent's work, so it must
 * not count as the session's activity or keep it alive (0549, 0550).
 *
 * The owed delivery never sets `is_agent`, so a read does not spend the
 * agent's daily write ceiling.
 *
 * NEVER IN THE WAY: both writers return at once, and a failure is only logged.
 */
import { createLogger } from "@synap-core/core";
import { db, inArray } from "@synap/database";
import {
  SKILL_LOAD_RECORD_TYPE,
  STANDING_SENT_RECORD_TYPE,
} from "@synap/database/read-events";
import { dispatchOwed, oweEvent } from "@synap/events";
import { skills, type AgentStandingChannel } from "@synap/database/schema";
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
    // No write to share with: the fact is the record.
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "standing",
        action: "send",
        type: STANDING_SENT_RECORD_TYPE,
        subjectId: input.agentUserId,
        userId: input.personUserId,
        agentUserId: input.agentUserId,
        sessionId: null,
        data: {
          agentUserId: input.agentUserId,
          channel: input.channel,
          version: input.version,
          sessionId: sessionId ?? null,
          rules: input.ruleIds.map((skillId) => ({
            skillId,
            revision: revisions.get(skillId) ?? null,
          })),
        },
        delivery: "log",
      })
    );
    await dispatchOwed(owed);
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
  }
): void {
  void (async () => {
    const sessionId = await knownSession(input);
    // No write to share with: the fact is the record.
    const owed = await db.transaction((tx) =>
      oweEvent(tx, {
        subjectType: "skill",
        action: "load",
        type: SKILL_LOAD_RECORD_TYPE,
        subjectId: input.skillId,
        userId: input.personUserId,
        agentUserId: input.agentUserId ?? null,
        sessionId: null,
        data: {
          skillId: input.skillId,
          revision: input.revision,
          agentUserId: input.agentUserId ?? null,
          channel: "load-skill",
          sessionId: sessionId ?? null,
        },
        delivery: "log",
      })
    );
    await dispatchOwed(owed);
  })().catch((err) =>
    logger.warn(
      { err, agentUserId: input.agentUserId, skillId: input.skillId },
      "skill load not recorded"
    )
  );
}
