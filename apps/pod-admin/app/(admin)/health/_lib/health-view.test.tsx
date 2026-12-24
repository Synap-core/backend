/**
 * Pod health's Machine section, rendered (react-dom/server) in each state it
 * answers: loading, a failed read (error + Try again, never an empty healthy
 * section), an unreadable answer, all good, and alerts. At rest it shows the
 * mark and the sentence only; the readings, the actions that help the
 * current alerts and the thresholds sit behind "Readings and what frees room"
 * (`MachineDetails`). Nothing in it is a filled button: the page's one filled
 * button is the header's.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/health",
}));
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import {
  MachineDetails,
  MachineSection,
  type HealthHandlers,
} from "./health-view";
import { en, fr } from "./copy";
import { parsePodHealth, type PodHealthView } from "./health-model";
import { at, NOW, wire } from "./health-fixture";

const handlers: HealthHandlers = {
  onHostAction: () => {},
  sendingAction: null,
  onSaveThresholds: () => {},
  savingThresholds: false,
};

const view = (over: Record<string, unknown> = {}): PodHealthView => {
  const v = parsePodHealth(wire(over));
  if (!v) throw new Error("fixture");
  return v;
};

const render = (state: Parameters<typeof MachineSection>[0]["state"]) =>
  renderToStaticMarkup(
    <MachineSection state={state} handlers={handlers} now={NOW} />
  );
const details = (v: PodHealthView) =>
  renderToStaticMarkup(
    <MachineDetails view={v} handlers={handlers} now={NOW} />
  );

/** HeroUI's solid (filled) button is the only one with this class. */
const filled = (html: string) =>
  (html.match(/text-primary-foreground/g) ?? []).length;

describe("Machine section states", () => {
  it("loading draws the Machine card's skeleton", () => {
    const out = render({ kind: "loading" });
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Machine");
    expect(out).not.toContain("All good");
  });

  // Catches: a 500 rendered as a calm page with no readings.
  it("a failed read is an error with Try again, never All good", () => {
    const out = render({ kind: "failed", onRetry: () => {} });
    expect(out).toContain("Couldn’t read this pod’s health.");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("All good");
  });

  it("an answer it cannot read says so, with Try again", () => {
    const out = render({ kind: "unreadable", onRetry: () => {} });
    expect(out).toContain("The pod sent an answer this page can’t read.");
    expect(out).toContain(">Try again<");
  });

  it("at rest: the mark and the sentence, the rest behind one disclosure", () => {
    const out = render({ kind: "ready", view: view() });
    expect(out).toContain("Machine");
    expect(out).toContain("All good");
    expect(out).toContain(">Readings and what frees room<");
    expect(out).toContain('aria-expanded="false"');
    expect(out).not.toContain("Memory");
    expect(out).not.toContain("Change thresholds");
    expect(filled(out)).toBe(0);
  });

  it("an alert at rest: its sentence first, its actions one rung away", () => {
    const out = render({
      kind: "ready",
      view: view({
        level: "critical",
        alerts: [
          {
            metric: "disk:data",
            level: "critical",
            since: at(21, 5),
            value: 96,
          },
        ],
      }),
    });
    expect(out).toContain("The data disk is nearly full since 21:05");
    expect(out).not.toContain(">Trim<");
    expect(filled(out)).toBe(0);
  });

  it("behind the disclosure, all good: the readings, no actions, thresholds behind their own", () => {
    const out = details(view());
    expect(out).toContain("Memory");
    expect(out).toContain("52% · 8.0 GB available of 16 GB");
    expect(out).toContain("Not measured");
    expect(out).not.toContain("What frees room");
    expect(out).toContain("Change thresholds");
    expect(out).not.toContain("Save thresholds");
  });

  it("a disk alert, behind the disclosure: what frees room, never filled", () => {
    const out = details(
      view({
        level: "critical",
        alerts: [
          {
            metric: "disk:data",
            level: "critical",
            since: at(21, 5),
            value: 96,
          },
        ],
      })
    );
    expect(out).toContain("What frees room");
    expect(out).toContain("Frees up to 853 MB. Docker keeps 2 GB");
    expect(out).toContain("Keeps the current and the previous release");
    expect(out).toContain(">Trim<");
    expect(out).not.toContain("Restart a service");
    // The page's one filled button is the header's.
    expect(filled(out)).toBe(0);
  });

  it("memory pressure: pause doors and a restart, never a disk action", () => {
    const out = details(
      view({
        level: "warning",
        alerts: [
          {
            metric: "memoryPressure",
            level: "warning",
            since: at(22, 40),
            value: 12,
          },
        ],
      })
    );
    // Runs left the console, and no door leaves pod admin for them.
    expect(out).not.toContain('href="/runs"');
    expect(out).not.toContain("synap://");
    expect(out).toContain('href="/automations"');
    expect(out).toContain('href="/agents"');
    expect(out).toContain("Restart a service");
    expect(out).toContain("The database is never restarted from here.");
    expect(out).not.toContain("Trim the build cache");
  });
});

// Founder, 21 Dec 2026: pod admin never tells a person to type a command on
// the server, and never claims an operator was told (the pod cannot know).
describe("readings stopped: no server command, no claim about the operator", () => {
  const stopped = view({
    level: "critical",
    hostState: "stale",
    alerts: [
      { metric: "readings", level: "critical", since: at(22, 0), value: null },
    ],
  });
  const html = (cpLinked: boolean | undefined) =>
    renderToStaticMarkup(
      <MachineDetails
        view={stopped}
        handlers={{ ...handlers, cpLinked }}
        now={NOW}
      />
    );

  it("a pod linked to the Control Plane: the operator is notified automatically, no fix time promised", () => {
    const out = html(true);
    expect(out).toContain("Readings stopped");
    expect(out).toContain("Your Synap operator is notified automatically.");
    expect(out).not.toMatch(/synap doctor|run this|within|minutes? to fix/i);
  });

  it("an unlinked pod (or unknown): an honest status, no operator promise, no command", () => {
    for (const linked of [false, undefined]) {
      const out = html(linked);
      expect(out).toContain("Readings stopped");
      expect(out).toContain("nothing on this screen can restart it");
      expect(out).not.toContain("operator");
      expect(out).not.toMatch(/synap doctor|run this/i);
    }
  });

  it("no word of Pod health sends a person to the server to type a command", () => {
    for (const k of Object.keys(en)) {
      const text = `${en[k as keyof typeof en]} ${fr[k as keyof typeof fr]}`;
      expect(text, k).not.toMatch(
        /synap doctor|run this|\blancez|on the machine that hosts|sur la machine qui héberge/i
      );
    }
  });
});
