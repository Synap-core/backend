/**
 * "Is the pod keeping up?": the sentence per state, and a read that failed is
 * never "on time".
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { catalogProblems, createT } from "@synap-core/types/i18n";
import { HEALTH_CATALOGS } from "./copy";
import { DeliveryLanes, DeliveryView } from "./delivery";
import { laneLines, type Delivery } from "./delivery-model";

const NOW = Date.parse("2026-12-27T12:00:00Z");
const lane = (
  over: Record<string, unknown> = {}
): Delivery["lanes"][number] => ({
  lane: "events",
  read: true,
  waiting: 0,
  oldestWaitingSeconds: null,
  retrying: 0,
  oldestRetryingSeconds: null,
  parked: 0,
  newestParked: null,
  ...over,
});
const delivery = (
  state: Delivery["state"],
  lanes: Delivery["lanes"] = [lane()],
  gaveUpRecently = false
): Delivery => ({ state, gaveUpRecently, countCap: 1000, lanes });
const RETRY = { pending: false, onRetry: () => {} };
const render = (d: Delivery) =>
  renderToStaticMarkup(
    <DeliveryView
      state={{ kind: "ready", delivery: d }}
      retry={RETRY}
      now={NOW}
    />
  );
const ON_TIME = "Everything that happened was handled on time";

describe("Is the pod keeping up?", () => {
  it("on time: the sentence, no mark", () => {
    const out = render(delivery("on_time"));
    expect(out).toContain(ON_TIME);
    expect(out).not.toContain(">Late<");
  });

  it("late: how many wait and for how long, across the lanes", () => {
    const out = render(
      delivery("late", [
        lane({ waiting: 2, oldestWaitingSeconds: 720 }),
        lane({ lane: "incoming", retrying: 1, oldestRetryingSeconds: 180 }),
      ])
    );
    expect(out).toContain("3 events are waiting, the oldest for 12m");
    expect(out).toContain(">Late<");
    expect(out).not.toContain(ON_TIME);
  });

  it("stuck: what was given up on leads, what waits follows", () => {
    const out = render(
      delivery(
        "stuck",
        [
          lane({
            waiting: 1,
            oldestWaitingSeconds: 900,
            parked: 2,
            newestParked: {
              type: "Session closed",
              at: "2026-12-27T09:00:00Z",
            },
          }),
        ],
        true
      )
    );
    // The button beside it tries them again: only the pod has stopped.
    expect(out).toContain(
      "2 events were given up on and won’t be tried again on their own"
    );
    expect(out).toContain("1 event is waiting, for 15m");
    expect(out).toContain(">Stuck<");
  });

  it.each([
    [1, "ne sera pas réessayé automatiquement"],
    [2, "ne seront pas réessayés automatiquement"],
  ])("stuck, in French, for %i", (n, says) => {
    expect(createT("fr", HEALTH_CATALOGS)("delivery.gaveUp", { n })).toContain(
      says
    );
  });

  it("older given-up events keep on time, say so and offer the act", () => {
    const out = render(delivery("on_time", [lane({ parked: 2 })]));
    expect(out).toContain(ON_TIME);
    expect(out).toContain("2 older events were given up on");
    expect(out).toContain(">Try again<");
  });

  it("no button when nothing was given up on", () => {
    const out = render(
      delivery("late", [lane({ waiting: 1, oldestWaitingSeconds: 180 })])
    );
    expect(out).not.toContain(">Try again<");
  });

  it("French leaves out an event type that only exists in English", () => {
    const lost = (id: "events" | "incoming", type: string) =>
      lane({
        lane: id,
        parked: 1,
        newestParked: { type, at: "2026-12-27T09:00:00Z" },
      });
    const t = createT("fr", HEALTH_CATALOGS);
    expect(
      laneLines(t, lost("events", "Session closed"), "fr", NOW).join()
    ).not.toContain("Session closed");
    expect(laneLines(t, lost("incoming", "push"), "fr", NOW).join()).toContain(
      "push"
    );
  });

  it("past the count cap it says more than, not a number", () => {
    expect(
      render(
        delivery("stuck", [lane({ waiting: 1000, oldestWaitingSeconds: 3600 })])
      )
    ).toContain("More than 1,000 events are waiting");
  });

  it("unknown and a failed read are never on time", () => {
    const unknown = render(
      delivery("unknown", [lane(), { lane: "incoming", read: false }])
    );
    expect(unknown).toContain("We couldn’t check whether");
    expect(unknown).not.toContain(ON_TIME);
    const failed = renderToStaticMarkup(
      <DeliveryView
        state={{ kind: "failed", onRetry: () => {} }}
        retry={RETRY}
      />
    );
    expect(failed).toContain("Couldn’t check whether");
    expect(failed).toContain(">Try again<");
    expect(failed).not.toContain(ON_TIME);
  });

  it("details: a lane per kind of work, in words", () => {
    const out = renderToStaticMarkup(
      <DeliveryLanes
        now={NOW}
        delivery={delivery("unknown", [
          lane(),
          { lane: "follow_ups", read: false },
        ])}
      />
    );
    expect(out).toContain("Nothing waiting");
    expect(out).toContain("Automatic follow-ups");
    expect(out).toContain("Couldn’t check");
    expect(out).not.toMatch(/outbox|reactor|reactions|queue/i);
  });

  it("both catalogs hold", () => {
    expect(catalogProblems(HEALTH_CATALOGS)).toEqual([]);
  });
});
