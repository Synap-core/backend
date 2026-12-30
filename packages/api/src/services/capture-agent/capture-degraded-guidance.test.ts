/**
 * The degraded salvage must reach the AGENT doors, and the message must be
 * DERIVED from the reason — never a hardcoded "temporarily unavailable".
 *
 * Two halves, mirroring the door-parity tripwire's own structure:
 *  - the DECISION: which permanence class a reason falls into, and that an
 *    unknown reason is never guessed into `transient`.
 *  - the WIRE: that both agent doors actually forward the salvage. Both live
 *    inside procedures that cannot be invoked without the whole IS + DB world,
 *    so those are source scans — the same technique, and for the same reason,
 *    as `capture-receipt-honesty.test.ts`'s STATUS_DOORS scan.
 */

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  buildDegradedNextStep,
  classifyDegradedReason,
  describeDegradedCapture,
  describeDegradedForAgent,
  isDegradedReasonRetryable,
  AI_UNAVAILABLE_DEGRADED_REASONS,
} from "./capture-degraded-guidance.js";

const API_SRC = join(__dirname, "..", "..");

describe("degraded reason → permanence class", () => {
  it.each([
    "vision_provider_not_configured",
    "transcription_provider_not_configured",
    "is_auth_error",
  ])("%s is a CONFIGURATION state, not an outage", (reason) => {
    expect(classifyDegradedReason(reason)).toBe("configuration");
    expect(isDegradedReasonRetryable(reason)).toBe(false);
  });

  it.each([
    "pdf_scanned_needs_ocr",
    "pdf_missing_binary",
    "image_missing_binary",
    "audio_missing_binary",
    "docx_missing_binary",
    "docx_empty",
    "html_empty",
    "unsupported_type",
    // The pod's own: an AVIF / HEIC photo the image model does not read.
    "image_format_not_read",
    // The pod's own: a file sent into an import run, kept, not read.
    "import_attachment_kept",
  ])("%s is an INPUT state — retrying the same bytes cannot help", (reason) => {
    expect(classifyDegradedReason(reason)).toBe("input");
    expect(isDegradedReasonRetryable(reason)).toBe(false);
  });

  it("a file an import run kept is never re-structured by the AI-back sweep (it would apply outside the run's review)", () => {
    expect(AI_UNAVAILABLE_DEGRADED_REASONS).not.toContain(
      "import_attachment_kept"
    );
  });

  it("a capture saved while AI was refused (no credits, quota, plan) is one the AI-back sweep structures later; a per-turn fault or an unknown reason is not", () => {
    for (const reason of [
      "credits_empty",
      "account_quota_exceeded",
      "not_entitled",
      "spend_limit_reached",
      "access_suspended",
      "account_inactive",
    ]) {
      expect(AI_UNAVAILABLE_DEGRADED_REASONS, reason).toContain(reason);
    }
    for (const reason of [
      "content_filter",
      "context_length_exceeded",
      "is_empty_result",
      "unknown",
    ]) {
      expect(AI_UNAVAILABLE_DEGRADED_REASONS, reason).not.toContain(reason);
    }
    expect(new Set(AI_UNAVAILABLE_DEGRADED_REASONS).size).toBe(
      AI_UNAVAILABLE_DEGRADED_REASONS.length
    );
  });

  it.each([
    "is_invalid_response",
    "vision_provider_failed",
    "transcription_provider_failed",
  ])(
    "%s is transient — a configured upstream failed, retrying may succeed",
    (reason) => {
      expect(classifyDegradedReason(reason)).toBe("transient");
      expect(isDegradedReasonRetryable(reason)).toBe(true);
    }
  );

  it.each(["llm_budget_exceeded", "extraction_error: BudgetExceededError"])(
    "%s is a BUDGET state — not retryable now, but not unknown/permanent",
    (reason) => {
      expect(classifyDegradedReason(reason)).toBe("budget");
      expect(isDegradedReasonRetryable(reason)).toBe(false);
      const msg = describeDegradedForAgent(reason);
      expect(msg).toContain(reason);
      expect(msg).toMatch(/monthly LLM token budget/);
      expect(msg).toMatch(/NOT permanent/);
      expect(msg).not.toMatch(/did not say why/);
      expect(msg.toLowerCase()).not.toContain("temporar");
    }
  );

  // An IS refusal for an AI availability state (credits, plan, payment, a
  // provider or service state), reported by its own code
  // (`degradedReasonForFailure`, routers/capture.ts). The set is the deck's
  // classification, never a hand list here.
  it.each([
    "credits_empty",
    "account_quota_exceeded",
    "not_entitled",
    "access_suspended",
    "account_inactive",
    "insufficient_credit",
  ])(
    "%s is an AVAILABILITY refusal: not retryable, in the deck's words",
    (reason) => {
      expect(classifyDegradedReason(reason)).toBe("availability");
      expect(isDegradedReasonRetryable(reason)).toBe(false);
      const msg = describeDegradedForAgent(reason);
      expect(msg).toContain(`(${reason})`);
      expect(msg).toMatch(
        /Retrying will not help until AI is available again\./
      );
      expect(msg).not.toMatch(/did not say why|operator|month/i);
    }
  );

  it("an availability refusal ends with the action the IS stated, and invents none", () => {
    expect(describeDegradedForAgent("credits_empty", "ask_admin")).toMatch(
      /Captures still save\. Ask an admin to top up credits\./
    );
    expect(describeDegradedForAgent("credits_empty")).not.toMatch(
      /Top up|Ask an admin/
    );
  });

  it("a transient refusal code is not an availability state", () => {
    expect(classifyDegradedReason("rate_limit")).toBe("unknown");
  });

  it("an unrelated extraction_error is still UNKNOWN (the budget match is exact)", () => {
    expect(classifyDegradedReason("extraction_error: TypeError")).toBe(
      "unknown"
    );
  });

  it("is_empty_result is UNKNOWN, never transient", () => {
    // `is_empty_result` is the pod's last-resort "we don't know why" label.
    // Classifying it transient is precisely the defect: it tells a caller to
    // retry a state that may be permanent.
    expect(classifyDegradedReason("is_empty_result")).toBe("unknown");
    expect(isDegradedReasonRetryable("is_empty_result")).toBe(false);
  });

  it("a reason the pod has never been taught degrades to unknown, not transient", () => {
    // The IS owns this vocabulary and may extend it at any time.
    expect(classifyDegradedReason("ocr_budget_exhausted")).toBe("unknown");
    expect(isDegradedReasonRetryable("ocr_budget_exhausted")).toBe(false);
  });

  it.each([undefined, null, "", "   "])(
    "treats %p as unknown rather than inventing a cause",
    (reason) => {
      expect(classifyDegradedReason(reason)).toBe("unknown");
    }
  );
});

describe("the agent-facing message is DERIVED, not hardcoded", () => {
  it("never calls a permanent configuration state temporary", () => {
    const msg = describeDegradedForAgent("vision_provider_not_configured");
    expect(msg).toContain("vision_provider_not_configured");
    expect(msg).toMatch(/CONFIGURATION state, not an outage/);
    expect(msg.toLowerCase()).not.toContain("temporar");
    expect(msg.toLowerCase()).not.toContain("try again later");
  });

  it("never calls an UNKNOWN reason temporary either", () => {
    const msg = describeDegradedForAgent("ocr_budget_exhausted");
    expect(msg).toContain("ocr_budget_exhausted");
    expect(msg).toMatch(/[Dd]o not assume this is temporary/);
  });

  it("says transient only for the reason that earns it", () => {
    expect(describeDegradedForAgent("is_invalid_response")).toContain(
      "transient"
    );
  });

  it.each([
    "vision_provider_not_configured",
    "is_empty_result",
    "unsupported_type",
    "is_invalid_response",
    undefined,
  ])("echoes a usable token and never leaks undefined (%p)", (reason) => {
    const msg = describeDegradedForAgent(reason);
    expect(msg).not.toContain("undefined");
    expect(msg.length).toBeGreaterThan(20);
  });

  it("names the ONE governed door and does not invent a second write path", () => {
    const step = buildDegradedNextStep("salvagedEntities");
    expect(step).toContain("salvagedEntities");
    // The write stays the caller re-entering through the governed door with an
    // explicit plan — see __tripwires__/capture-graph-governance-linkage.
    expect(step).toMatch(/synap_capture|\/capture\/execute/);
    // And it must not claim a write happened.
    expect(step).toContain("nothing was written");
  });
});

describe("the WIRE: both agent doors forward the salvage", () => {
  it("Hub REST /capture/structure answers the degraded branch", () => {
    const source = readFileSync(
      join(API_SRC, "routers", "hub-protocol", "rest", "capture.ts"),
      "utf8"
    );
    // The branch must exist, carry a caller-state word, and hand back both the
    // derived message and the salvaged note. Before this change the door fell
    // straight through to a bare `c.json(result)` with neither.
    expect(source).toMatch(/degraded\s*\)?\s*===\s*true/);
    expect(source).toContain('status: "not_structured"');
    expect(source).toContain("describeDegradedCapture(");
    expect(source).toContain("salvagedEntities");
    expect(source).toContain("buildDegradedNextStep(");
  });

  it("message.interpret returns the note instead of discarding it", () => {
    const source = readFileSync(
      join(API_SRC, "services", "capabilities", "builtin-verbs.ts"),
      "utf8"
    );
    expect(source).toContain("describeDegradedCapture(");
    expect(source).toContain("buildDegradedNextStep(");
    // EMISSION, not mention. A bare `toContain("salvagedEntities")` passes on a
    // file that merely DECLARES the local const and never puts it on the
    // returned object — a renamed key (`salvagedEntitiesXX: salvagedEntities`)
    // survived exactly that guard on the first mutation pass. Assert the
    // shorthand property as it is actually returned.
    expect(source).toMatch(/\n\s*salvagedEntities,\n/);
  });

  it("the REST 200 codec DECLARES the new fields", () => {
    // `.passthrough()` would let them ride through undeclared — published
    // nowhere and promised to nobody, which is exactly how the honesty triple
    // was lost on this door in the first place.
    const source = readFileSync(
      join(API_SRC, "routers", "hub-protocol", "rest", "_codecs", "misc.ts"),
      "utf8"
    );
    const start = source.indexOf("export const CaptureStructureResponseSchema");
    expect(start).toBeGreaterThan(-1);
    const end = source.indexOf('.openapi("CaptureStructureResponse")', start);
    expect(end).toBeGreaterThan(start);
    const block = source.slice(start, end);
    for (const field of [
      "status",
      "degradedMessage",
      "degradedRetryable",
      "salvagedEntities",
      "nextStep",
    ]) {
      expect(block).toContain(`${field}:`);
    }
  });
});

describe("describeDegradedCapture: the one composer every capture door uses", () => {
  it("the pod's failure class outranks a transient reason token", () => {
    const words = describeDegradedCapture("is_invalid_response", {
      failureClass: "quota",
    });
    expect(words.retryable).toBe(false);
    expect(words.message).toMatch(/AI provider is having trouble/);
  });

  it("closes an account refusal with the stated action", () => {
    const words = describeDegradedCapture("credits_empty", {
      failureClass: "credits_empty",
      action: "ask_admin",
    });
    expect(words).toMatchObject({ retryable: false });
    expect(words.message).toMatch(/Ask an admin to top up credits\./);
  });

  it("without a class, the reason token decides", () => {
    expect(describeDegradedCapture("is_invalid_response")).toEqual({
      message: describeDegradedForAgent("is_invalid_response"),
      retryable: true,
    });
  });
});
