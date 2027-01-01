// @vitest-environment jsdom
/**
 * How an automation is doing, drawn (`runs-column.tsx`): an automation that
 * fails often says its count ONCE ("6 of the latest 15 failed"), never a
 * failed count and a went-through count of the same runs; the other states
 * keep their went-through tally. The latest failed run opens from the one
 * filled button; older failures are rows, never a second door to the same run.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

vi.mock("next/navigation", () => ({
  usePathname: () => "/automations/rule-1",
  useSearchParams: () => new URLSearchParams(""),
}));

import { RunsColumn } from "./runs-column";

const ago = (h: number) => new Date(Date.now() - h * 3_600_000);
const run = (i: number, status: string) => ({
  id: `r${i}`,
  status,
  startedAt: ago(24 * i + 1),
  errorMessage: status === "failed" ? "Boom" : null,
});
const ACTIVE = {
  status: "active",
  errorMessage: null,
  runCount: 15,
  failureCount: 6,
};

function draw(runs: ReturnType<typeof run>[]) {
  setAmbientCatalogLocale("en");
  const html = renderToStaticMarkup(
    <RunsColumn
      automation={ACTIVE}
      runs={runs}
      isLoading={false}
      error={false}
      onRetry={() => undefined}
      onOpenRun={() => undefined}
    />
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  return host;
}
const text = (runs: ReturnType<typeof run>[]) => draw(runs).textContent ?? "";

describe("RunsColumn's count line", () => {
  it("fails often: one count of what failed, never a went-through count beside it", () => {
    const failedAt = new Set([2, 4, 6, 8, 10, 12]);
    const t = text(
      Array.from({ length: 15 }, (_, i) =>
        run(i, failedAt.has(i) ? "failed" : "completed")
      )
    );
    expect(t).toContain("Fails often");
    expect(t).toContain("6 of the latest 15 failed");
    expect(t).not.toContain("went through");
    expect(t.match(/of the latest 15/g)).toHaveLength(1);
  });

  it("running well keeps its went-through tally", () => {
    const t = text(Array.from({ length: 5 }, (_, i) => run(i, "completed")));
    expect(t).toContain("5 of the latest 5 went through");
  });

  it("the latest failed run: its reason once, ONE filled button opens it, older failures are rows", () => {
    const host = draw([
      run(0, "failed"),
      run(1, "completed"),
      { ...run(2, "failed"), errorMessage: "Older boom" },
    ]);
    expect(host.textContent).toContain("The latest run failed");
    expect(host.textContent?.match(/Boom/g)).toHaveLength(1);
    const doors = [...host.querySelectorAll("button, a[href]")].map(
      (d) => d.textContent?.trim() ?? ""
    );
    // The lead's run opens from the button; the older one is its own row.
    expect(doors).toEqual(["Open the failed run", "Older boom", "All runs"]);
  });

  it("last and next run are not repeated here (the header names them)", () => {
    const t = text([run(0, "completed")]);
    expect(t).not.toContain("Last run");
    expect(t).not.toContain("Next run");
  });

  it("a paused automation reads turned off, with its status in lower case", () => {
    setAmbientCatalogLocale("en");
    const host = document.createElement("div");
    host.innerHTML = renderToStaticMarkup(
      <RunsColumn
        automation={{ ...ACTIVE, status: "paused" }}
        runs={[run(0, "completed")]}
        isLoading={false}
        error={false}
        onRetry={() => undefined}
        onOpenRun={() => undefined}
      />
    );
    const t = host.textContent ?? "";
    expect(t).toContain("Turned off");
    expect(t).toContain("It is paused:");
    expect(t).not.toContain("Running well");
  });

  it("one the pod paused says why, in the pod's words, before an older failure", () => {
    setAmbientCatalogLocale("en");
    for (const why of [
      "Paused: the person it runs for was no longer a member of this pod. Turn it on to start it again.",
      "Paused: the person it runs for was no longer a member of this space. Turn it on to start it again.",
    ])
      for (const runs of [[], [run(0, "failed")]]) {
        const host = document.createElement("div");
        host.innerHTML = renderToStaticMarkup(
          <RunsColumn
            automation={{ ...ACTIVE, status: "paused", errorMessage: why }}
            runs={runs}
            isLoading={false}
            error={false}
            onRetry={() => undefined}
            onOpenRun={() => undefined}
          />
        );
        expect(host.textContent).toContain("Turned off");
        expect(host.querySelector("p")?.textContent).toBe(why);
      }
  });
});
