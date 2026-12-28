/**
 * What a rule's row says about its date, RENDERED (react-dom/server): a rule
 * past it is marked Ended and offers Renew to who may renew it; before it, the
 * row says "Until {date}". And the day Renew sends.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../../lib/trpc", () => ({ trpc: {} }));

import { RuleLine } from "./knowhow-parts";
import { renewUntil } from "./renew-rule";
import { rulesOf } from "./rules-model";

const ruleUntil = (expiresAt: string) =>
  rulesOf([
    {
      id: "r",
      name: "Never publish on Friday",
      approved: true,
      category: "rule",
      metadata: { rule: { expiresAt } },
    },
  ])[0]!;

const draw = (expiresAt: string, renewable: boolean) =>
  renderToStaticMarkup(
    <RuleLine
      rule={ruleUntil(expiresAt)}
      where="Everywhere"
      href="/x"
      renewable={renewable}
    />
  );

describe("a rule's row and its date", () => {
  it("past it: Ended, with Renew for who may renew", () => {
    const html = draw("2020-01-01T00:00:00.000Z", true);
    expect(html).toContain("Ended");
    expect(html).toContain("Renew");
    expect(draw("2020-01-01T00:00:00.000Z", false)).not.toContain("Renew");
  });

  it("before it: until that date, nothing to renew", () => {
    const html = draw("2999-01-01T00:00:00.000Z", true);
    expect(html).toContain("Until ");
    expect(html).not.toContain("Review by");
    expect(html).not.toContain("Ended");
    expect(html).not.toContain("Renew");
  });

  it("within seven days: says how many are left, not the date", () => {
    const soon = new Date(Date.now() + 2.5 * 86_400_000).toISOString();
    const html = draw(soon, true);
    expect(html).toContain("Ends in 3 days");
    expect(html).not.toContain("Until ");
  });

  it("renews to the end of a day after today, never a past one", () => {
    const now = new Date("2026-12-22T12:00:00");
    expect(renewUntil("2026-12-21", now)).toBeNull();
    expect(renewUntil("", now)).toBeNull();
    expect(renewUntil("2027-03-01", now)).toBe(
      new Date("2027-03-01T23:59:59").toISOString()
    );
  });
});
