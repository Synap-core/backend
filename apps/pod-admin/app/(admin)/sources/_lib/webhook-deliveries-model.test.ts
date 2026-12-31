import { describe, expect, it } from "vitest";
import { createT } from "@synap-core/types/i18n";
import { WEBHOOK_SOURCE_CATALOGS } from "./webhook-source-copy";
import {
  arrivalView,
  deliveriesBody,
  deliveryDetail,
  deliveryMark,
  deliveryTitle,
  type DeliveryInput,
  type DeliveryState,
} from "./webhook-deliveries-model";

const ok = { canRead: true, isLoading: false, isError: false, rowCount: 0 };

describe("deliveriesBody: ONE state at a time", () => {
  it("a member who is not an admin sees the admin-only note, whatever else", () => {
    expect(
      deliveriesBody({ ...ok, canRead: false, isLoading: true, isError: true })
    ).toBe("admin_only");
  });
  it("loading shows skeleton rows", () => {
    expect(deliveriesBody({ ...ok, isLoading: true })).toBe("loading");
  });
  it("a failed read is failed, never empty", () => {
    expect(deliveriesBody({ ...ok, isError: true })).toBe("failed");
  });
  it("a failed read with no rows beats a still-loading flag", () => {
    expect(deliveriesBody({ ...ok, isError: true, isLoading: true })).toBe(
      "failed"
    );
  });
  it("a failed NEXT page keeps the rows already read", () => {
    expect(deliveriesBody({ ...ok, isError: true, rowCount: 4 })).toBe("rows");
  });
  it("no delivery yet is the invitation", () => {
    expect(deliveriesBody(ok)).toBe("empty");
  });
  it("deliveries are rows", () => {
    expect(deliveriesBody({ ...ok, rowCount: 1 })).toBe("rows");
  });
});

describe("deliveryMark: one mark per state", () => {
  const cases: [DeliveryState, string][] = [
    ["delivered", "healthy"],
    ["retrying", "stale"],
    ["failed", "down"],
    ["nothing_reacted", "unknown"],
  ];
  it.each(cases)("%s is %s", (state, tone) => {
    expect(deliveryMark(state).tone).toBe(tone);
  });
  it("every mark's label exists in English and French", () => {
    const en = createT("en", WEBHOOK_SOURCE_CATALOGS);
    const fr = createT("fr", WEBHOOK_SOURCE_CATALOGS);
    for (const [state] of cases) {
      const { labelKey } = deliveryMark(state);
      expect(en(labelKey)).not.toBe(labelKey);
      expect(fr(labelKey)).not.toBe(en(labelKey));
    }
  });
});

describe("deliveryTitle", () => {
  it("humanizes the sender's event", () => {
    expect(deliveryTitle("pull_request", "Event")).toBe("Pull request");
  });
  it("says so when the sender named none", () => {
    expect(deliveryTitle(null, "Event")).toBe("Event");
    expect(deliveryTitle("  ", "Event")).toBe("Event");
  });
});

describe("deliveryDetail", () => {
  const d = (over: Partial<DeliveryInput>): DeliveryInput => ({
    id: "1",
    event: "push",
    deliveryId: null,
    receivedAt: "2026-12-22T10:00:00Z",
    state: "delivered",
    attempts: 0,
    lastError: null,
    nextTryAt: null,
    ...over,
  });
  it("a delivered row has no detail", () => {
    expect(deliveryDetail(d({}))).toEqual({ kind: "none" });
  });
  it("retrying carries the attempts and the next try", () => {
    expect(
      deliveryDetail(
        d({ state: "retrying", attempts: 2, nextTryAt: "2026-12-22T12:00:00Z" })
      )
    ).toEqual({
      kind: "retry",
      attempts: 2,
      nextTryAt: "2026-12-22T12:00:00Z",
    });
  });
  it("failed carries lastError as the detail", () => {
    expect(
      deliveryDetail(d({ state: "failed", lastError: " queue unavailable " }))
    ).toEqual({ kind: "error", message: "queue unavailable" });
    expect(deliveryDetail(d({ state: "failed" }))).toEqual({
      kind: "error",
      message: null,
    });
  });
  it("nothing reacted names the next step and keeps the recorded reason", () => {
    expect(
      deliveryDetail(d({ state: "nothing_reacted", lastError: "no space" }))
    ).toEqual({ kind: "no_rule", message: "no space" });
    expect(deliveryDetail(d({ state: "nothing_reacted" }))).toEqual({
      kind: "no_rule",
      message: null,
    });
  });
});

describe("arrivalView: what a delivery became", () => {
  it("a plain source (no arrival) says nothing", () => {
    expect(arrivalView(null)).toBe("none");
    expect(arrivalView(undefined)).toBe("none");
  });

  it("a fact, a kept-as-received event and a failure are told apart; a retry is its own", () => {
    expect(
      arrivalView({ kind: "fact", type: "code.push", subjectRef: "a/b" })
    ).toBe("fact");
    expect(arrivalView({ kind: "not_used", reason: "x" })).toBe("not_used");
    expect(arrivalView({ kind: "failed", reason: "x", retry: false })).toBe(
      "failed"
    );
    expect(arrivalView({ kind: "failed", reason: "x", retry: true })).toBe(
      "retry"
    );
  });
});
