import { describe, expect, it } from "vitest";
import {
  readWebhookFilter,
  webhookActionOf,
  webhookDeliveryMatches,
  WEBHOOK_FILTER_MAX,
  WEBHOOK_EVENT_HEADERS,
} from "./index.js";

/**
 * The webhook event filter (pollers plan b14ac588, G1): the ONE reader the
 * create/update doors and the trigger matcher share.
 */
const filterOf = (config: unknown) => {
  const read = readWebhookFilter(config);
  if (!read.ok) throw new Error(read.error);
  return read.filter;
};

describe("readWebhookFilter", () => {
  it("no filter set: null (every delivery, the behaviour before)", () => {
    expect(filterOf({})).toBeNull();
    expect(filterOf({ webhookSubscriptionId: "s" })).toBeNull();
    expect(filterOf(null)).toBeNull();
    expect(filterOf({ webhookEvents: null })).toBeNull();
  });

  it("reads events and per-event actions, trimmed and deduped", () => {
    expect(
      filterOf({
        webhookEvents: [" pull_request", "check_suite", "pull_request"],
        webhookActions: { pull_request: ["opened", "closed"] },
      })
    ).toEqual({
      events: ["pull_request", "check_suite"],
      actions: { pull_request: ["opened", "closed"] },
    });
  });

  it("refuses what it cannot read, saying why", () => {
    const bad = [
      { webhookEvents: [] },
      { webhookEvents: "pull_request" },
      { webhookEvents: [42] },
      { webhookEvents: ["has space"] },
      {
        webhookEvents: Array.from(
          { length: WEBHOOK_FILTER_MAX + 1 },
          (_, i) => `e${i}`
        ),
      },
      { webhookActions: { pull_request: ["opened"] } },
      { webhookEvents: ["push"], webhookActions: ["opened"] },
      { webhookEvents: ["push"], webhookActions: { pull_request: ["opened"] } },
      { webhookEvents: ["pull_request"], webhookActions: { pull_request: [] } },
    ];
    for (const config of bad) {
      const read = readWebhookFilter(config);
      expect(read.ok, JSON.stringify(config)).toBe(false);
      expect(!read.ok && read.error).toMatch(/webhook(Events|Actions)/);
    }
  });
});

describe("where the event comes from", () => {
  it("a refused event list says the event is read from the headers only", () => {
    const read = readWebhookFilter({ webhookEvents: [] });
    expect(!read.ok && read.error).toContain("X-GitHub-Event");
    expect(!read.ok && read.error).toMatch(/never matches a filter/);
    expect(WEBHOOK_EVENT_HEADERS).toContain("X-Synap-Event");
  });
});

describe("webhookDeliveryMatches", () => {
  const filter = filterOf({
    webhookEvents: ["pull_request", "check_suite"],
    webhookActions: { pull_request: ["opened", "closed"] },
  });

  it("no filter: every delivery, even one that names no event", () => {
    expect(webhookDeliveryMatches(null, {})).toBe(true);
    expect(webhookDeliveryMatches(null, { event: "check_run" })).toBe(true);
  });

  it("a listed event passes; an event with actions passes only those", () => {
    expect(webhookDeliveryMatches(filter, { event: "check_suite" })).toBe(true);
    expect(
      webhookDeliveryMatches(filter, {
        event: "check_suite",
        action: "requested",
      })
    ).toBe(true);
    expect(
      webhookDeliveryMatches(filter, {
        event: "pull_request",
        action: "opened",
      })
    ).toBe(true);
  });

  it("an unlisted event, an unlisted action, a missing event or action: nothing", () => {
    expect(webhookDeliveryMatches(filter, { event: "check_run" })).toBe(false);
    expect(webhookDeliveryMatches(filter, { event: "push" })).toBe(false);
    expect(
      webhookDeliveryMatches(filter, {
        event: "pull_request",
        action: "labeled",
      })
    ).toBe(false);
    expect(webhookDeliveryMatches(filter, { event: "pull_request" })).toBe(
      false
    );
    expect(webhookDeliveryMatches(filter, {})).toBe(false);
  });
});

describe("webhookActionOf", () => {
  it("reads the body's action, else null", () => {
    expect(webhookActionOf({ action: "opened" })).toBe("opened");
    expect(webhookActionOf({ action: "" })).toBeNull();
    expect(webhookActionOf({ action: 3 })).toBeNull();
    expect(webhookActionOf([])).toBeNull();
    expect(webhookActionOf(null)).toBeNull();
  });
});
