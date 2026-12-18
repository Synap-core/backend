import { describe, it, expect } from "vitest";
import {
  OperationalEventTypes,
  WEBHOOK_OPT_IN_ONLY_TYPES,
} from "@synap/events/event-types";
import { matchPattern } from "../automation-trigger-matcher.js";

/**
 * Follow-up F1 of decision 712468b1: an automation trigger reaches an
 * OPT-IN-ONLY type (what a person wrote or was asked: the catalog's
 * `webhookOptIn`) only when it NAMES it: the type itself, or a pattern whose
 * every fan-out type is opt-in (`channel_message.*`, `external_message.*`,
 * the `message.received` alias). A wider wildcard (`focus_session.*`, `*`) asked
 * for moves, so the person's answer or message never rides it into a flow
 * (and from there to an outside URL).
 */

const ANSWERED = "focus_session.slot_answered.completed";
const ASKED = "focus_session.slot_asked.completed";
const RECEIVED = "external_message.received.completed";
const SENT = "external_message.sent.completed";
const CREATED = "channel_message.created.completed";
const UPDATED = "channel_message.update.completed";
const DELETED = "channel_message.delete.completed";

describe("a wildcard trigger skips the opt-in-only types (F1)", () => {
  it("the chat producer's stream and step types are opt-in-only (non-vacuous)", () => {
    for (const t of ["chat:message", "chat:stream", "ai:step"]) {
      expect(WEBHOOK_OPT_IN_ONLY_TYPES.has(t), t).toBe(true);
    }
    // Non-vacuity: an ordinary type is not.
    expect(WEBHOOK_OPT_IN_ONLY_TYPES.has("entity.update.completed")).toBe(
      false
    );
  });

  it("the opt-in set holds the question facts and the message facts (non-vacuous)", () => {
    for (const t of [
      ANSWERED,
      ASKED,
      RECEIVED,
      SENT,
      CREATED,
      UPDATED,
      DELETED,
    ]) {
      expect(WEBHOOK_OPT_IN_ONLY_TYPES.has(t), t).toBe(true);
    }
  });

  it("focus_session.* no longer reaches the person's question or answer, still reaches a session move", () => {
    expect(matchPattern(ANSWERED, "focus_session.*")).toBe(false);
    expect(matchPattern(ASKED, "focus_session.*")).toBe(false);
    expect(
      matchPattern("focus_session.stage_changed.completed", "focus_session.*")
    ).toBe(true);
  });

  it("a trigger that names the type exactly still matches", () => {
    expect(matchPattern(ANSWERED, ANSWERED)).toBe(true);
    expect(matchPattern(CREATED, CREATED)).toBe(true);
    // ...and so does its action-level wildcard: it names the type's family.
    expect(matchPattern(ANSWERED, "focus_session.slot_answered.*")).toBe(true);
    expect(matchPattern(CREATED, "channel_message.created.*")).toBe(true);
  });

  it("channel_message.* names an opt-in-only family: every channel message fact is opt-in", () => {
    for (const t of [CREATED, UPDATED, DELETED]) {
      expect(matchPattern(t, "channel_message.*"), t).toBe(true);
      expect(matchPattern(t, "*"), t).toBe(false);
    }
  });

  it("a pattern that names a messages-only family keeps firing", () => {
    for (const t of [RECEIVED, SENT]) {
      expect(matchPattern(t, "external_message.*"), t).toBe(true);
    }
    for (const p of ["message.received", "message.received.*", "message.*"]) {
      expect(matchPattern(RECEIVED, p), p).toBe(true);
      expect(matchPattern(CREATED, p), p).toBe(true);
    }
    expect(matchPattern(SENT, "message.sent")).toBe(true);
    expect(matchPattern(SENT, "message.sent.*")).toBe(true);
  });

  it("a bare * never reaches any opt-in type, and still reaches an ordinary fact", () => {
    const optIn = Object.values(
      OperationalEventTypes as Record<string, { type: string }>
    )
      .map((e) => e.type)
      .filter((t) => WEBHOOK_OPT_IN_ONLY_TYPES.has(t));
    expect(optIn.length).toBeGreaterThan(5);
    for (const t of optIn) {
      expect(matchPattern(t, "*"), t).toBe(false);
      expect(matchPattern(t, t), t).toBe(true);
    }
    expect(matchPattern("entity.create.completed", "*")).toBe(true);
  });
});
