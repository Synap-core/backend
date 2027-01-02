// @vitest-environment jsdom
/**
 * Where Ownership sends a reader the pod refuses: a pod admin who is not the
 * owner reads that the page is the owner's, as on the server path; anyone else
 * gets the plain refusal; the owner stays. Stood in: tRPC, the router and the
 * page's own pieces.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  read: {} as { data?: unknown; error?: unknown; isError?: boolean },
  router: { replace: vi.fn() },
}));
vi.mock("next/navigation", () => ({ useRouter: () => h.router }));
vi.mock("../../../../../lib/trpc", () => ({
  trpc: { workspaces: { ownerChange: { useQuery: () => h.read } } },
}));
vi.mock("../../../components/admin-shell", () => ({
  useOperatorEmail: () => "o@pod.test",
}));
vi.mock("../../../components/page-header", () => ({
  PageShell: ({ children }: { children: ReactNode }) => <>{children}</>,
  PageHeader: () => null,
}));
vi.mock("../../../components/section-card", () => ({
  SectionCard: () => null,
}));
vi.mock("./owner-change", () => ({
  ChangeOwnerModal: () => null,
  PendingOwnerChange: () => null,
}));

import { OwnershipView } from "./owner-card";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root;
beforeEach(() => {
  h.router.replace.mockClear();
  root = createRoot(document.createElement("div"));
});
afterEach(() => act(() => root.unmount()));

describe("Ownership, once the pod answered", () => {
  it.each([
    [
      "an admin who is not the owner",
      { data: { isOwner: false, pending: null } },
      [["/forbidden?for=owner"]],
    ],
    [
      "someone who is no admin",
      { isError: true, error: { data: { code: "FORBIDDEN" } } },
      [["/forbidden"]],
    ],
    ["the owner", { data: { isOwner: true, pending: null } }, []],
  ])("%s", async (_, read, sent) => {
    h.read = read;
    await act(async () => root.render(<OwnershipView />));
    expect(h.router.replace.mock.calls).toEqual(sent);
  });
});
