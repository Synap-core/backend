/**
 * Account recovery lands on `/settings/security?flow=<id>` with a session the
 * pod may know no role for (the role check failed, or it is a member's). The
 * page then opens in the console shell with the person's own Settings alone,
 * and keeps the flow. Drawn from the real layout and page.
 *
 * Stood in: what asks the pod (the top bar, the live reads, the page's own
 * cards). The proxy letting the request through with no role is
 * `lib/view-as-stamp.test.ts`.
 */
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({ headers: new Headers() }));
vi.mock("next/headers", () => ({ headers: async () => h.headers }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/settings/security",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams("flow=flow-1"),
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("../../components/top-nav", () => ({ TopNav: () => null }));
vi.mock("../../components/use-due-setup-step", () => ({
  useDueSetupStep: () => null,
}));
vi.mock("../../components/use-attention-live", () => ({
  useAttentionLive: () => {},
}));
vi.mock("../../components/view-as", () => ({
  ViewAsBanner: () => null,
}));
vi.mock("../../../_lib/presence/device-link/DeviceLinkRequests", () => ({
  DeviceLinkRequests: ({ placement }: { placement: string }) => (
    <i data-requests={placement} />
  ),
}));
vi.mock("../../../_lib/beside/beside-host", () => ({
  BesideHost: ({ children }: { children: ReactNode }) => <>{children}</>,
  useBeside: () => null,
}));
vi.mock("../../../_lib/beside/beside-panel", () => ({
  BesideSlot: () => null,
}));
vi.mock("./SecurityView", () => ({
  SecurityView: ({ initialFlowId }: { initialFlowId: string | null }) => (
    <div data-flow={initialFlowId ?? "none"} />
  ),
}));

import { en } from "../../components/copy";
import Layout from "../../layout";
import Page from "./page";

async function open(): Promise<string> {
  const page = await Page({
    searchParams: Promise.resolve({ flow: "flow-1" }),
  });
  return renderToStaticMarkup(await Layout({ children: page }));
}

beforeEach(() => {
  h.headers = new Headers({ "x-pod-admin-email": "lea@example.com" });
});

describe("recovery on Profile and security", () => {
  it("opens with no role, the flow kept, the person's own Settings alone", async () => {
    const html = await open();
    expect(html).toContain('data-flow="flow-1"');
    expect(html).toContain('href="/my-devices"');
    expect(html).toContain(en["settings.group.you"]);
    expect(html).not.toContain('href="/keys"');
    expect(html).not.toContain('href="/settings/ownership"');
  });

  it("opens for a member the same way, and for an admin with the pod's pages", async () => {
    h.headers.set("x-pod-console-role", "member");
    expect(await open()).not.toContain('href="/keys"');
    h.headers.set("x-pod-console-role", "admin");
    const admin = await open();
    expect(admin).toContain('data-flow="flow-1"');
    expect(admin).toContain('href="/keys"');
  });

  it("leaves the new devices asking to the page, which draws them itself", async () => {
    expect(await open()).not.toContain("data-requests");
  });
});
