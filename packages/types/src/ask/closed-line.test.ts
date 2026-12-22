/**
 * A QUESTION THAT CLOSED ON ITS OWN (plan b4e8769a §11.4 A7, Waits plan
 * 0cd0e3bc): its line says what happened and when, in plain words, in the
 * owner's time zone, and never shows an id (lead brief: "Closed on its own:
 * proposal 'X' was approved at 14:02"). The receipt it reads is the slot's
 * `resolvedBy`, which now carries the Wait and where the thing landed.
 */
import { describe, expect, it } from "vitest";
import {
  askClosedLine,
  askClosedRoomLine,
  askLapsedRoomLine,
  describeAskClosed,
} from "./card.js";
import { AskResolvedBySchema } from "./slot-fields.js";

const NOW = Date.parse("2026-12-08T13:30:00.000Z");
const AT = "2026-12-08T13:02:00.000Z";
const PROPOSAL = "0b1f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c4";
const SESSION = "1c2f6c2e-3d4a-4b5c-8d6e-7f8091a2b3c5";

const say = (
  ref: string,
  to: string | undefined,
  opts: { name?: string; timeZone?: string; locale?: "en" | "fr" } = {}
) =>
  describeAskClosed(
    { ref, ...(to ? { to } : {}), at: AT },
    { locale: opts.locale ?? "en", now: NOW, ...opts }
  );

describe("describeAskClosed: what closed it, in plain words", () => {
  it("a request decided: its name and the decision, at the owner's clock time", () => {
    expect(
      say(`proposal:${PROPOSAL}`, "approved", {
        name: "Publish the March post",
        timeZone: "Europe/Paris",
      })
    ).toBe("the request “Publish the March post” was approved at 14:02");
    expect(say(`proposal:${PROPOSAL}`, "rejected")).toBe(
      "the request it waited on was refused at 13:02"
    );
    expect(say(`proposal:${PROPOSAL}`, "expired")).toBe(
      "the request it waited on expired at 13:02"
    );
  });

  it("never shows an id, whatever the ref", () => {
    for (const line of [
      say(`proposal:${PROPOSAL}`, "approved"),
      say(`answer:${SESSION}/host`, "answered"),
      say(`entity:${PROPOSAL}`, "done"),
    ]) {
      expect(line).not.toContain(PROPOSAL);
      expect(line).not.toContain(SESSION);
    }
  });

  it("a PR, main, a job, the AI, a date, an answer, a move", () => {
    expect(say("pr:synap-core/backend#1694", "merged")).toBe(
      "backend#1694 merged at 13:02"
    );
    expect(say("pr:synap-core/backend#1694", "checks_failed")).toBe(
      "backend#1694 failed its checks at 13:02"
    );
    expect(say("main:synap-core/backend", undefined)).toBe(
      "backend main was green again at 13:02"
    );
    expect(say("ai:available", undefined)).toBe(
      "this pod’s AI was back at 13:02"
    );
    expect(say(`template:${SESSION}`, undefined, { name: "Builder" })).toBe(
      "“Builder” was up to date at 13:02"
    );
    expect(say(`template:${SESSION}`, undefined)).toBe(
      "the space it waited on was up to date at 13:02"
    );
    expect(say("date:2026-12-08T13:00:00.000Z", undefined)).toBe(
      "the date it waited for came at 13:02"
    );
    expect(
      say(`answer:${SESSION}/host`, "answered", { name: "Which host?" })
    ).toBe("“Which host?” was answered at 13:02");
    expect(say(`answer:${SESSION}/host`, "ended")).toBe(
      "the other question ended without an answer at 13:02"
    );
    expect(
      say(`focus_session:${SESSION}`, "done", { name: "Ship it" })
    ).toMatch(/^“Ship it” reached .+ at 13:02$/);
  });

  it("another day in the owner's zone puts the day in front", () => {
    expect(
      describeAskClosed(
        { ref: `proposal:${PROPOSAL}`, to: "approved", at: AT },
        { locale: "en", now: NOW + 3 * 86_400_000 }
      )
    ).toBe("the request it waited on was approved at 8 Dec 13:02");
  });

  it("an unknown zone reads as UTC; a ref that does not parse says nothing", () => {
    expect(
      say(`proposal:${PROPOSAL}`, "approved", { timeZone: "Not/AZone" })
    ).toBe("the request it waited on was approved at 13:02");
    expect(say("nonsense", "approved")).toBeNull();
  });

  it("French", () => {
    expect(
      say(`proposal:${PROPOSAL}`, "approved", {
        name: "Publier le post de mars",
        locale: "fr",
        timeZone: "Europe/Paris",
      })
    ).toBe("la demande « Publier le post de mars » a été acceptée à 14:02");
  });
});

describe("the card's line and the room's lines", () => {
  const receipt = { ref: `proposal:${PROPOSAL}`, to: "approved", at: AT };

  it("the card: Closed on its own: …", () => {
    expect(askClosedLine(receipt, { locale: "en", now: NOW, name: "X" })).toBe(
      "Closed on its own: the request “X” was approved at 13:02"
    );
  });

  it("the room: which question, then what closed it", () => {
    expect(
      askClosedRoomLine("Validate X?", receipt, {
        locale: "en",
        now: NOW,
        name: "X",
      })
    ).toBe(
      "“Validate X?” closed on its own: the request “X” was approved at 13:02."
    );
    expect(askLapsedRoomLine("Validate X?", 14, { locale: "en" })).toBe(
      "“Validate X?” went back to the agent: nobody answered it in 14 days."
    );
  });
});

describe("the receipt", () => {
  it("carries the Wait and where the thing landed, both optional (stored receipts parse)", () => {
    expect(
      AskResolvedBySchema.safeParse({
        ref: `proposal:${PROPOSAL}`,
        eventId: "e1",
        at: AT,
        waitId: "w1",
        to: "approved",
      }).success
    ).toBe(true);
    expect(
      AskResolvedBySchema.safeParse({ ref: "x", eventId: "e1", at: AT }).success
    ).toBe(true);
    expect(
      AskResolvedBySchema.safeParse({
        ref: "x",
        eventId: "e1",
        at: AT,
        by: "someone",
      }).success
    ).toBe(false);
  });
});
