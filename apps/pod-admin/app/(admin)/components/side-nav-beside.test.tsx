/**
 * The beside panel's switch in the console's side nav: the one place it
 * always comes back on (brief 4b90083c §1, risk 3). Drawn for every
 * viewer inside a beside host, pressed when on; its icon's shape changes
 * with the state, not its fill alone.
 *
 * Not covered: the click itself (no browser here). What the click does
 * (`setOn(!on)`) is the host's `setOn`, and an open after it goes beside
 * (`beside-actions.test.ts`, "the switch is read at the moment of the open").
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/home",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("./side-nav-badges", () => ({ useConsoleBadges: () => ({}) }));

import { BesideHost } from "../../_lib/beside/beside-host";
import { en } from "../../_lib/beside/copy";
import { SideNav } from "./side-nav";

function draw(on: boolean | null): string {
  if (on === null) return renderToStaticMarkup(<SideNav />);
  return renderToStaticMarkup(
    <BesideHost email="a@x" canSwitchOff initialOn={on}>
      <SideNav />
    </BesideHost>
  );
}

/** The switch's button, found by its label (wide nav: the label is text). */
function besideButton(html: string): string | null {
  const buttons = html.match(/<button[^>]*>[\s\S]*?<\/button>/g) ?? [];
  // Non-vacuity: the nav draws buttons at all.
  expect(buttons.length).toBeGreaterThan(0);
  return buttons.find((b) => b.includes(en["nav.switch"])) ?? null;
}

describe("the side nav's Open beside the page switch", () => {
  it("is drawn inside a beside host, pressed when on", () => {
    const button = besideButton(draw(true));
    expect(button, "the switch row is in the nav").not.toBeNull();
    expect(button).toContain('aria-pressed="true"');
    expect(button).toContain(`title="${en["nav.switch.hint"]}"`);
  });

  it("switched off, it is still there to turn back on, not pressed, and its icon changes shape", () => {
    const on = besideButton(draw(true))!;
    const off = besideButton(draw(false));
    expect(off, "the way back on is in the nav").not.toBeNull();
    expect(off).toContain('aria-pressed="false"');
    const icon = (b: string) => b.match(/<svg[^>]*class="([^"]*)"/)?.[1];
    expect(icon(off!)).toBeTruthy();
    expect(icon(off!)).not.toBe(icon(on));
  });

  it("outside a beside host there is no switch", () => {
    expect(besideButton(draw(null))).toBeNull();
  });
});
