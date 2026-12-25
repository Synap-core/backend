// @vitest-environment jsdom
/**
 * An update's page, pressed for real over a fake pod: it sends the boxes that
 * were on it, and when the pod says the page is out of date it says so, reads
 * the update again on "Reload" and keeps what was ticked. Its frame is drawn
 * plain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  space: undefined as string | undefined,
  plan: {} as Record<string, unknown>,
  next: null as null | Record<string, unknown>,
  sent: [] as Array<Record<string, unknown>>,
  refusal: null as unknown,
  warning: undefined as string | undefined,
  redraw: () => {},
}));
vi.mock("../_lib/use-package-updates", () => {
  const idle = () => ({ isPending: false, mutateAsync: async () => ({}) });
  return {
    usePackageUpdatePlan: () => ({
      data: h.plan,
      refetch: async () => {
        if (h.next) h.plan = h.next;
        h.redraw();
        return { isError: false };
      },
    }),
    usePackageUpdateList: () => ({ data: undefined }),
    useUpdateHolds: () => ({ holds: new Map(), failed: false }),
    useApplyPackageUpdate: () => ({
      isPending: false,
      mutateAsync: async (input: Record<string, unknown>) => {
        h.sent.push(input);
        if (h.refusal) throw h.refusal;
        // The page reads the update again after every answer.
        if (h.next) h.plan = h.next;
        h.redraw();
        return { status: "applied", receipt: null, warning: h.warning };
      },
    }),
    useDetachPackage: idle,
    useNotNow: idle,
    useSkipUpdate: idle,
    useUndoPackageUpdate: idle,
  };
});
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "crm", ...(h.space ? { id: h.space } : {}) }),
  useRouter: () => ({ push: () => {} }),
}));
vi.mock("@heroui/react", () => ({
  Button: ({
    children,
    onPress,
    isDisabled,
  }: {
    children: ReactNode;
    onPress?: () => void;
    isDisabled?: boolean;
  }) => (
    <button disabled={isDisabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("../../../../_lib/knowhow/skill-opened", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  SkillOpened: ({ skillId }: { skillId: string }) => <i>Opened {skillId}</i>,
}));
vi.mock("../../../../_lib/object/object-page", () => ({
  ObjectPage: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("../../../../_lib/object/object-header", () => ({
  Breadcrumbs: () => null,
}));
vi.mock("../../../components/confirm-modal", () => ({
  ConfirmModal: () => null,
}));
vi.mock("../_lib/updates-tab", () => ({ packageUpdateHref: () => "#" }));
vi.mock("../_lib/field-card", () => ({ FieldCard: () => null }));
vi.mock("../_lib/data-change-preview", () => ({
  DataChangePreviewBlock: () => null,
}));

import PackageUpdatePage from "./page";

const choice = (id: string, more: Record<string, unknown> = {}) => ({
  id,
  label: `Box ${id}`,
  suggested: false,
  ...more,
});
const plan = (choices: unknown[]) => ({
  slug: "crm",
  kind: "workspace",
  comparedBy: "package",
  name: "Clients",
  installedVersion: "h-1",
  latestVersion: "h-2",
  rows: [],
  counts: { updates: 0, yours: 0, both: 0, same: 0 },
  needs: "review",
  recommended: {},
  spaces: [{ workspaceId: "w", name: "Clients", changes: [], choices }],
});
const STALE = {
  message: "Reload the page: there are choices for you. Nothing was written.",
  data: { code: "PRECONDITION_FAILED", reasonCode: "PAGE_OUT_OF_DATE" },
};

let root: Root;
let box: HTMLElement;
const draw = () => act(async () => root.render(<PackageUpdatePage />));
beforeEach(async () => {
  Object.assign(h, {
    space: undefined,
    next: null,
    sent: [],
    refusal: null,
    warning: undefined,
  });
  h.plan = plan([
    choice("a", { suggested: true }),
    choice("b"),
    choice("no", { saidNo: true }),
  ]);
  window.scrollTo = () => {};
  box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  h.redraw = () => root.render(<PackageUpdatePage />);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
});
const button = (words: RegExp) =>
  [...box.querySelectorAll("button")].find((b) =>
    words.test(b.textContent ?? "")
  );
const press = (words: RegExp) => act(async () => button(words)!.click());
const tick = (id: string) =>
  act(async () =>
    [...box.querySelectorAll("label")]
      .find((l) => l.textContent!.startsWith(`Box ${id}`))!
      .querySelector("input")!
      .click()
  );
const ticked = () =>
  [...box.querySelectorAll("label")]
    .filter((l) => l.querySelector("input")!.checked)
    .map((l) => l.textContent);

describe.each([
  ["the whole space's page", undefined],
  ["its owner's page", "w"],
])("%s", (_page, space) => {
  beforeEach(async () => {
    h.space = space;
    await draw();
  });

  it("sends the boxes that were on it, a folded one only once opened", async () => {
    h.refusal = new Error("network");
    await press(/^Update/);
    await act(async () => {
      const fold = [...box.querySelectorAll("details")].find((d) =>
        d.textContent!.includes("Box no")
      )!;
      fold.open = true;
      fold.dispatchEvent(new Event("toggle"));
    });
    await press(/^Update/);
    expect(h.sent.map((s) => [s.acceptItems, s.shownItems])).toEqual([
      [["a"], ["a", "b"]],
      [["a"], ["a", "b", "no"]],
    ]);
  });

  it("out of date: says it in the pod's words, and Reload keeps the ticks", async () => {
    await tick("b");
    h.refusal = STALE;
    h.next = plan([
      choice("a", { suggested: true }),
      choice("b"),
      choice("late"),
    ]);
    await press(/^Update/);
    expect(box.textContent).toContain(STALE.message);
    expect(box.textContent).not.toContain("Box late");
    await press(/^Reload/);
    expect(box.textContent).not.toContain(STALE.message);
    expect(box.textContent).toContain("Box late");
    expect(ticked()).toEqual(["Box a", "Box b"]);
    h.refusal = null;
    await press(/^Update/);
    expect(h.sent.at(-1)).toMatchObject({
      acceptItems: ["a", "b"],
      shownItems: ["a", "b", "late"],
    });
  });

  it("a box that came up meanwhile is still asked: the receipt leads to it", async () => {
    h.next = plan([choice("late")]);
    h.warning = "Reload the page: there are new choices for you.";
    await press(/^Update/);
    expect(box.textContent).toContain(h.warning);
    await press(/^See the new choices/);
    expect(box.textContent).toContain("Box late");
    expect(ticked()).toEqual([]);
  });

  it("the receipt has the Undo of a skill opened to every space", async () => {
    h.plan = plan([choice("reach:s1:scope:pod"), choice("reach:s2:agents:")]);
    await draw();
    await press(/^Update/);
    expect([...box.querySelectorAll("i")].map((i) => i.textContent)).toEqual([
      "Opened s1",
    ]);
  });

  it("with nothing new to answer, the receipt offers no such door", async () => {
    await press(/^Update/);
    expect(h.sent).toHaveLength(1);
    expect(button(/^See the new choices/)).toBeUndefined();
  });

  it("refused for a reason of its own: says why, with nothing to reload", async () => {
    h.refusal = {
      message: "Untick it and accept again.",
      data: { code: "CONFLICT", reasonCode: "CANNOT_OPEN" },
    };
    await press(/^Update/);
    expect(box.textContent).toContain("Untick it and accept again.");
    expect(button(/^Reload/)).toBeUndefined();
  });
});
