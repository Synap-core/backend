/**
 * Building blocks › Renderers explains and reads only: what draws
 * each type, for everyone. The controls live in Settings: an admin gets one
 * door there, a member the sentence saying who chooses.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { h } = vi.hoisted(() => ({
  h: { search: "", role: "member", status: {} as Record<string, unknown> },
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("../../../../../lib/trpc", () => ({
  trpc: { renderers: { status: { useQuery: () => h.status } } },
}));
vi.mock("../../../components/side-nav-role", () => ({
  useConsoleRole: () => h.role,
}));

import DisplayRenderersPage from "./renderers-page";
import { en } from "./copy";

const draw = () => renderToStaticMarkup(<DisplayRenderersPage />);

describe("Building blocks › Renderers: read only", () => {
  beforeEach(() => {
    h.search = "";
    h.role = "member";
    h.status = { data: { bundle: null, installed: [] } };
  });

  it("a member reads what draws each type, with no control and no door", () => {
    const out = draw();
    expect(out).toContain(en["types.views"]);
    expect(out).toContain(en.plain);
    expect(out).toContain(en["member.note"]);
    expect(out).not.toContain("<button");
    expect(out).not.toContain("/settings/renderers");
  });

  it("an admin gets one door to Settings, which keeps the tab", () => {
    h.role = "admin";
    h.search = "tab=who-draws";
    const out = draw();
    expect(out.match(/href="\/settings\/renderers/g)).toHaveLength(1);
    expect(out).toContain('href="/settings/renderers?tab=who-draws"');
  });

  it("a failed read is said, never the plain card", () => {
    h.status = { isError: true };
    const out = draw();
    expect(out).toContain(en.failed);
    expect(out).not.toContain(en.plain);
  });
});
