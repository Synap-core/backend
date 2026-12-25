// @vitest-environment jsdom
/**
 * The built-in tools somebody removed, on the real Tools page with fixtures
 * (the readme in `app/_lib/__shots__`): some, opened, none, a failed read. Then
 * "Put back", pressed for real over a fake door.
 */
import { act, useEffect, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  toasts: [] as Array<{ title: string; description?: string }>,
  refuse: null as string | null,
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/tools",
  useSearchParams: () => new URLSearchParams(""),
}));
vi.mock("../../../../lib/trpc", async () => {
  const mock = await import("../../../_lib/__shots__/mock-trpc");
  return { trpc: mock.trpc };
});
vi.mock("@heroui/react", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  addToast: (toast: (typeof h.toasts)[number]) => h.toasts.push(toast),
}));
// Its page-by-page read is its own; no code skill here.
vi.mock("./use-all-skills", () => ({
  useAllSkills: () => ({
    skills: [],
    isLoading: false,
    isError: false,
    error: null,
    capped: false,
    shown: 0,
    refetch: () => undefined,
  }),
}));
// The proof has its own suites: here, what the button sends and says.
vi.mock("../../../_lib/presence/use-sensitive-actions", () => ({
  usePutBackBuiltIn: (on: {
    onSuccess: (res: unknown, input: { name: string }) => void;
    onError: (err: unknown, input: { name: string }) => void;
  }) => ({
    isPending: false,
    variables: undefined,
    mutate: (input: { name: string }) => {
      h.sent.push(input);
      if (h.refuse) on.onError({ message: h.refuse }, input);
      else on.onSuccess({}, input);
    },
  }),
}));

import {
  installReads,
  reads,
  type Reads,
} from "../../../_lib/__shots__/mock-trpc";
import { renderShot } from "../../../_lib/__shots__/shot-harness";
import { en as rowEn } from "../../components/copy";
import { ConsoleRoleProvider } from "../../components/side-nav-role";
import ToolsPage from "../page";
import { en } from "./copy";
import { RemovedTools } from "./removed-tools";

const CORE = "11111111-0000-4000-8000-000000000001";
const base = () =>
  reads()
    .ok("capabilities.compositions", [
      {
        id: CORE,
        name: "Synap Core",
        description: "What the pod does by itself.",
        members: [],
        health: { status: "healthy", failedRuns: 0, stuckRuns: 0 },
        gaps: [],
      },
    ])
    .ok("capabilities.catalog", [])
    .ok("workspaces.list", []);
const SOME = { tools: ["channel.create", "entity.query"] };
const fold = (box: ParentNode) =>
  [...box.querySelectorAll("button")].find((b) =>
    b.textContent?.startsWith("Removed (")
  );

/** The page as a person sees it once they opened the line. */
function Opened({ children }: { children: ReactNode }) {
  useEffect(() => fold(document)?.click(), []);
  return children;
}

describe("Tools › Removed", () => {
  const draw = (
    state: string,
    read: Reads,
    shows: string[],
    { opened = false, width = 1440 } = {}
  ) =>
    renderShot({
      screen: "tools-removed",
      state,
      width,
      height: 520,
      reads: read,
      element: (
        <ConsoleRoleProvider role="admin">
          {opened ? (
            <Opened>
              <ToolsPage />
            </Opened>
          ) : (
            <ToolsPage />
          )}
        </ConsoleRoleProvider>
      ),
      shows: ["Synap Core", ...shows],
    });

  it("some: one closed line with their number, and no button of theirs yet", async () => {
    const html = await draw(
      "closed",
      base().ok("capabilities.removedBuiltIns", SOME),
      ["Removed (2)"]
    );
    expect(html).not.toContain("Put back");
  });

  it.each([1440, 390])(
    "opened at %i: each by its name, never its id",
    async (width) => {
      const html = await draw(
        "open",
        base().ok("capabilities.removedBuiltIns", SOME),
        ["Removed (2)", "Put back"],
        { opened: true, width }
      );
      expect(html.match(/>Put back</g)).toHaveLength(2);
      expect(html).not.toContain("entity.query");
    }
  );

  it("none: no line", async () => {
    const html = await draw(
      "none",
      base().ok("capabilities.removedBuiltIns", { tools: [] }),
      []
    );
    expect(html).not.toContain("Removed");
  });

  it("a failed read says so, never none", async () => {
    await draw("failed", base().failed("capabilities.removedBuiltIns"), [
      en["removed.failed"],
      rowEn.retry,
    ]);
  });
});

describe("Put back", () => {
  beforeEach(() => {
    h.sent = [];
    h.toasts = [];
    h.refuse = null;
  });
  async function pressLast() {
    installReads(reads().ok("capabilities.removedBuiltIns", SOME));
    const box = document.body.appendChild(document.createElement("div"));
    const root = createRoot(box);
    await act(async () =>
      root.render(
        <ConsoleRoleProvider role="admin">
          <RemovedTools />
        </ConsoleRoleProvider>
      )
    );
    await act(async () => fold(box)!.click());
    const buttons = [...box.querySelectorAll("button")].filter(
      (b) => b.textContent === "Put back"
    );
    await act(async () => buttons.at(-1)!.click());
    await act(async () => root.unmount());
    box.remove();
  }

  it("sends that one tool's id, and says it is back and on", async () => {
    await pressLast();
    expect(h.sent).toEqual([{ name: "entity.query" }]);
    expect(h.toasts).toEqual([
      expect.objectContaining({
        title: expect.stringMatching(/is back, and on/),
      }),
    ]);
  });

  it("refused: the pod's own sentence", async () => {
    h.refuse =
      'The built-in tool "entity.query" is back, but not switched on. Switch it on from its page.';
    await pressLast();
    expect(h.toasts).toEqual([
      expect.objectContaining({
        title: expect.stringMatching(/isn’t on/),
        description: h.refuse,
      }),
    ]);
  });
});
