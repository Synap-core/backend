/**
 * Pod health's header action, rendered (react-dom/server) in each state, and
 * what the page tells the person after the run door answered.
 *
 * Rows, each ruling out a wrong outcome:
 *  - at most ONE filled button in every state (the page's budget);
 *  - live: "Analyzing… · Open run", nothing filled, nothing that starts a run;
 *  - failed: said with Try again, never the button;
 *  - omit: nothing drawn;
 *  - a pack: filled "Review the pack" opens it; "Analyze again" in ⋯;
 *  - the run door's answers: a started run opens; blocked, proposed and
 *    draft are said (the last two with a door); a failure is never "running".
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createT } from "@synap-core/types/i18n";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/health",
}));
vi.mock("../../../../lib/trpc", () => ({ trpc: {} }));

import { AnalyzeHeaderView, runNotice } from "./analyze-header";
import { HEALTH_CATALOGS } from "./copy";
import type { AnalyzeHeaderState } from "./health-page-model";

const PB = "4c1cc17b-4a76-4c0b-a22b-3f4d99f47cf8";
const t = createT("en", HEALTH_CATALOGS);

const render = (state: AnalyzeHeaderState, starting = false) =>
  renderToStaticMarkup(
    <AnalyzeHeaderView
      state={state}
      starting={starting}
      onAnalyze={() => {}}
      onRetry={() => {}}
    />
  );

/** HeroUI's solid (filled) button is the only one with this class. */
const filled = (html: string) =>
  (html.match(/text-primary-foreground/g) ?? []).length;

describe("the header's states", () => {
  it("ready: ONE filled Analyze with AI, the other scopes in ⋯", () => {
    const out = render({ kind: "ready", playbookId: PB });
    expect(out).toContain(">Analyze with AI<");
    expect(out).toContain('aria-label="More ways to analyze"');
    expect(filled(out)).toBe(1);
    expect(out).toContain("data-header-primary");
  });

  // Catches (R4): a header that ignores the live run offers a second run.
  it("live: Analyzing… with its run's door, nothing filled, no Analyze", () => {
    const out = render({
      kind: "live",
      runHref: "/open/session/s-1",
    });
    expect(out).toContain("Analyzing…");
    expect(out).toContain('href="/open/session/s-1"');
    expect(out).toContain(">Open run<");
    expect(out).not.toContain("Analyze with AI");
    expect(out).not.toContain("More ways to analyze");
    expect(filled(out)).toBe(0);
  });

  it("a pack waits: filled Review the pack opens it, Analyze again in ⋯", () => {
    const out = render({
      kind: "pack",
      packHref: "/proposal/p-1",
      playbookId: PB,
    });
    expect(out).toContain(">Review the pack<");
    expect(out).toContain('href="/proposal/p-1"');
    expect(out).toContain('aria-label="More ways to analyze"');
    expect(out).not.toContain("Analyze with AI");
    expect(filled(out)).toBe(1);
  });

  it("a pack on a pod without the playbook: Review only", () => {
    const out = render({
      kind: "pack",
      packHref: "/proposal/p-1",
      playbookId: null,
    });
    expect(out).toContain(">Review the pack<");
    expect(out).not.toContain("More ways to analyze");
  });

  // Catches: a failed read drawn as a working button.
  it("failed: said, with Try again, never filled", () => {
    const out = render({ kind: "failed" });
    expect(out).toContain("Couldn’t check the analysis");
    expect(out).toContain(">Try again<");
    expect(out).not.toContain("Analyze with AI");
    expect(filled(out)).toBe(0);
  });

  it("reading: a quiet placeholder", () => {
    const out = render({ kind: "reading" });
    expect(out).toContain('data-testid="analyze-reading"');
    expect(filled(out)).toBe(0);
  });

  it("no playbook: nothing", () => {
    expect(render({ kind: "omit" })).toBe("");
  });

  it("a run being asked for: the button waits", () => {
    const out = render({ kind: "ready", playbookId: PB }, true);
    expect(out).toContain('data-loading="true"');
  });
});

describe("what the page says after the run door answered", () => {
  it("a started or live run: opens it, no toast", () => {
    expect(runNotice(t, { kind: "opened", href: "/open/session/s-1" })).toEqual(
      { navigate: "/open/session/s-1", toast: null }
    );
  });

  it("blocked: names the skills to enable", () => {
    const n = runNotice(t, {
      kind: "blocked",
      skills: ["Pod hygiene", "Cleanup"],
      detail: "raw",
    });
    expect(n.navigate).toBeNull();
    expect(n.toast?.title).toBe(t("analyze.blocked"));
    expect(n.toast?.description).toBe(
      "Enable Pod hygiene, Cleanup in Tools, then analyze again."
    );
  });

  it("blocked by a person's refusal: the door's words as the detail", () => {
    const n = runNotice(t, {
      kind: "blocked",
      skills: [],
      detail: "raw words",
    });
    expect(n.toast?.title).toBe(t("analyze.blocked"));
    expect(n.toast?.description).toBe("raw words");
  });

  it("proposed and draft: said, with a door", () => {
    expect(runNotice(t, { kind: "proposed", href: "/proposal/p-1" })).toEqual({
      navigate: null,
      toast: {
        title: t("analyze.proposed"),
        color: "default",
        href: "/proposal/p-1",
      },
    });
    expect(
      runNotice(t, { kind: "draft", href: "/open/session/s-1" }).toast?.href
    ).toBe("/open/session/s-1");
  });

  // Catches: a thrown door reported as a run.
  it("a failure or a run that did not start is never 'running'", () => {
    for (const outcome of [
      { kind: "failed" as const, detail: null },
      { kind: "notStarted" as const, detail: null },
    ]) {
      const n = runNotice(t, outcome);
      expect(n.navigate).toBeNull();
      expect(n.toast?.title).toBe(
        outcome.kind === "failed"
          ? t("analyze.runFailed")
          : t("analyze.notStarted")
      );
      expect(n.toast?.color).not.toBe("success");
    }
  });
});
