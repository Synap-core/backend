// @vitest-environment jsdom
/**
 * The events-hook page takes its header moves from the server's `actions`
 * (`controlsOf`): NO filled button (the address is in the rail), and ⋯ holds
 * Rotate secret, Pause or Resume, and Remove, each calling the SAME admin door
 * the rail used to. A member (no actions) gets no ⋯ and is told so.
 *
 * Stood in: tRPC, the role, the deliveries body, `next/link`, the language
 * (English), and the ⋯ popover (replaced by a list of what it would hold, from
 * the real `menuItemsOf`). Not covered: the look, the opened popover.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

const h = vi.hoisted(() => ({
  rotate: vi.fn(),
  adopt: vi.fn(),
  toggle: vi.fn(),
  remove: vi.fn(),
  role: { current: "admin" },
}));

vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../components/side-nav-role", () => ({
  useConsoleRole: () => h.role.current,
}));
vi.mock("./webhook-deliveries", () => ({ WebhookDeliveries: () => null }));
vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      connectors: {
        sources: { invalidate: vi.fn() },
        connection: { invalidate: vi.fn() },
      },
      integrations: { adminListInboundSources: { invalidate: vi.fn() } },
    }),
    integrations: {
      adminListInboundSources: {
        useQuery: () => ({
          data: [
            {
              id: "src-1",
              active: true,
              inboundUrl: "https://pod.example/hook/abc",
            },
          ],
        }),
      },
      adminRotateInboundSourceSecret: {
        useMutation: () => ({ mutate: h.rotate, isPending: false }),
      },
      adminSetInboundSourceService: {
        useMutation: () => ({ mutate: h.adopt, isPending: false }),
      },
      adminToggleForWorkspace: {
        useMutation: () => ({ mutate: h.toggle, isPending: false }),
      },
      adminDeleteForWorkspace: {
        useMutation: () => ({ mutate: h.remove, isPending: false }),
      },
    },
  },
}));
vi.mock("../../../_lib/connections/connection-menu", async (orig) => {
  const real =
    await orig<typeof import("../../../_lib/connections/connection-menu")>();
  const { CONNECTION_CATALOGS } =
    await import("../../../_lib/connections/connection-copy");
  return {
    ...real,
    // The popover is the library's; what it would hold is ours.
    ConnectionMenu: ({
      controls,
      handlers,
    }: {
      controls: ConnectionControls;
      handlers: ConnectionHandlers;
    }) => (
      <ul data-menu="">
        {menuItemsOf(controls, handlers).map((m) => (
          <li key={m.action}>
            <button type="button" onClick={handlers[m.action as "remove"]}>
              {CONNECTION_CATALOGS.en[`action.${m.action}`]}
            </button>
          </li>
        ))}
      </ul>
    ),
  };
});

import { WebhookSourcePage } from "./webhook-source-page";
import {
  menuItemsOf,
  type ConnectionAction,
  type ConnectionControls,
  type ConnectionHandlers,
} from "../../../_lib/connections/connection-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement;
beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.role.current = "admin";
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const ROW = {
  id: "src-1",
  name: "Acme events",
  binding: null,
  workspaceId: "11111111-1111-4111-8111-111111111111",
  state: "live" as const,
  intakes: [{ lastArrivalAt: null }],
};

function draw(actions: ConnectionAction[], service: "github" | null = null) {
  act(() => {
    root = createRoot(host);
    root.render(
      <WebhookSourcePage
        row={ROW}
        actions={actions}
        serviceCrumb={null}
        spaceName="Builder"
        service={service}
      />
    );
  });
}
const menu = () =>
  [...host.querySelectorAll<HTMLButtonElement>("[data-menu] button")].map(
    (b) => b.textContent
  );
const press = (label: string) =>
  act(() =>
    [...host.querySelectorAll<HTMLButtonElement>("[data-menu] button")]
      .find((b) => b.textContent === label)!
      .click()
  );

describe("the events-hook page's header moves", () => {
  it("holds Rotate secret, Pause and Remove in the ⋯, and draws NO filled button (not even Copy)", () => {
    draw(["rotate", "pause", "remove"]);
    expect(menu()).toEqual(["Rotate secret", "Pause", "Remove"]);
    const filled = [
      ...host.querySelectorAll(
        "[data-header-actions] button, [data-header-actions] a"
      ),
    ].filter((e) => !e.closest("[data-menu]"));
    expect(filled).toEqual([]);
    expect(host.textContent).not.toContain("Copy URL");
  });

  it("a paused hook offers Resume, which switches it on through the same door", () => {
    draw(["rotate", "resume", "remove"]);
    expect(menu()).toEqual(["Rotate secret", "Resume", "Remove"]);
    press("Resume");
    expect(h.toggle).toHaveBeenCalledWith({
      id: "src-1",
      workspaceId: ROW.workspaceId,
      active: true,
    });
  });

  it("Pause switches it off; Remove and Rotate go through their own doors", () => {
    draw(["rotate", "pause", "remove"]);
    press("Pause");
    expect(h.toggle).toHaveBeenCalledWith({
      id: "src-1",
      workspaceId: ROW.workspaceId,
      active: false,
    });
    expect(h.remove).not.toHaveBeenCalled();
    expect(h.rotate).not.toHaveBeenCalled();
  });

  it("Adopt as GitHub events calls the service door with github, and is not the filled button", () => {
    draw(["adopt", "rotate", "pause", "remove"]);
    expect(menu()[0]).toBe("Adopt as GitHub events");
    press("Adopt as GitHub events");
    expect(h.adopt).toHaveBeenCalledWith({
      id: "src-1",
      workspaceId: ROW.workspaceId,
      service: "github",
    });
  });

  it("once it is GitHub's the page says so, and Adopt is gone", () => {
    draw(["rotate", "pause", "remove"], "github");
    expect(menu()).not.toContain("Adopt as GitHub events");
    expect(host.textContent).toContain("Marked as GitHub’s");
  });

  it("a member (no actions) has no moves and is told only an admin can change it", () => {
    h.role.current = "member";
    draw([]);
    expect(menu()).toEqual([]);
    expect(host.textContent).toContain(
      "Only a pod admin can change this source."
    );
  });
});
