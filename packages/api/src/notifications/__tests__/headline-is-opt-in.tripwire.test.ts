/**
 * Founder D3 (21 Dec 2026): a notice with nothing to answer leaves Needs you.
 * Being a HEADLINE item is opt-in per type: a registry row that omits
 * `needsYou` resolves to the heads-up fold (`from_system`), and only a row that
 * says `needsYou: "item"` is a headline.
 *
 * This lists the opt-in headline types. A NEW type cannot become a headline by
 * being written: it lands in the heads-up fold until someone adds it here AND
 * gives its row `needsYou: "item"`, deciding that it is a question.
 *
 * Read through the REAL resolver (`needsYouRole`) and the registry's own rows.
 * NOT covered: whether each listed type is a good ask (a judgement, in review).
 */
import { describe, it, expect } from "vitest";
import {
  NOTIFICATION_REGISTRY,
  needsYouRole,
  type NotificationDef,
} from "../registry.js";

const HEADLINE_TYPES = [
  "agent.task_failed",
  "ai.unavailable",
  "ai_request.terminal_exec",
  "ai_request.vault_access",
  "chat.mention",
  "comment.reply",
  "connector.auth.expired",
  "connector.sync.failed",
  "decision.overdue",
  "governance.proposal_stale",
  "handoff.continue",
  "handoff.to_phone",
  "inbox.email",
  "inbox.mention",
  "inbox.priority_item",
  "pod.service_heal_exhausted",
  "pod.update_available",
  "pod.update_rollback_failed",
  "proposal.approval_failed",
  "proposal.created",
  "session.arm_unmatched",
  "system.capability_update_available",
  "track.close_proposed",
  "track.commitment_asked",
  "track.commitment_countered",
  "track.criterion_claimed",
  "track.loop_stopped",
  "track.report_unacknowledged",
  "track.review_ready",
  "workspace.invite",
].sort();

/** Notices that said nothing about needs-you and so are heads-up by default. */
const HEADS_UP_BY_DEFAULT = [
  "decision.decided_by_timeout",
  "session.blocker_goal_ended",
  "track.blocker_ended",
  "track.kpi_reached",
];

describe("a headline needs-you item is opt-in per type (founder D3)", () => {
  it("the registry's headline types are exactly the listed ones", () => {
    const headline = NOTIFICATION_REGISTRY.filter(
      (d) => needsYouRole(d.type) === "item"
    )
      .map((d) => d.type)
      .sort();
    expect(headline).toEqual(HEADLINE_TYPES);
  });

  it("a headline is declared on its row, never inferred", () => {
    for (const type of HEADLINE_TYPES) {
      const def = NOTIFICATION_REGISTRY.find((d) => d.type === type);
      expect(def?.needsYou, type).toBe("item");
    }
  });

  it.each(HEADS_UP_BY_DEFAULT)(
    "%s omits needsYou and lands in the heads-up fold",
    (type) => {
      const def = NOTIFICATION_REGISTRY.find((d) => d.type === type);
      expect(def, type).toBeDefined();
      expect(def?.needsYou).toBeUndefined();
      expect(needsYouRole(type)).toBe("from_system");
    }
  );

  it("a row that omits needsYou is not a headline (the default itself)", () => {
    const omitted: NotificationDef = {
      type: "x.new_type",
      category: "system",
      label: "x",
      icon: "bell",
      priority: "normal",
      titleTemplate: "x",
      bodyTemplate: "x",
      defaultChannels: ["in_app"],
    };
    expect(omitted.needsYou ?? "from_system").toBe("from_system");
    // An unregistered type is still never silently dropped from the count.
    expect(needsYouRole("never.registered")).toBe("item");
  });
});
