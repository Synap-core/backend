// @vitest-environment jsdom
/**
 * How an automation is doing, drawn (`runs-column.tsx`): an automation that
 * fails often says its count ONCE ("6 of the latest 15 failed"), never a
 * failed count and a went-through count of the same runs; the other states
 * keep their went-through tally.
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

function text(runs: ReturnType<typeof run>[]) {
  setAmbientCatalogLocale("en");
  const html = renderToStaticMarkup(
    <RunsColumn
      automation={ACTIVE}
      runs={runs}
      isLoading={false}
      error={false}
      onRetry={() => undefined}
    />
  );
  const host = document.createElement("div");
  host.innerHTML = html;
  return host.textContent ?? "";
}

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
});
