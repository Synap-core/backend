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
  after: null as unknown,
  warning: undefined as string | undefined,
  // The last read of the update, as the page's query reports it.
  read: { error: null as unknown, dataUpdatedAt: 1 },
  redraw: () => {},
}));
vi.mock("../_lib/use-package-updates", () => {
  const idle = () => ({ isPending: false, mutateAsync: async () => ({}) });
  return {
    usePackageUpdatePlan: () => ({
      data: h.plan,
      ...h.read,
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
        // The page reads the update again after every answer. One that is
        // finished has none: "not found", and the last one stays on screen.
        if (h.next) {
          h.plan = h.next;
          h.read = { error: null, dataUpdatedAt: h.read.dataUpdatedAt + 1 };
        } else h.read = { ...h.read, error: h.after };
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
    after: { data: { code: "NOT_FOUND" } },
    read: { error: null, dataUpdatedAt: 1 },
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

it("one space stopped and another waits for a key: both are said", async () => {
  h.plan = {
    ...plan([]),
    unfinished: "Its last update stopped half way.",
    waitsForSetup: ["Google"],
  };
  await draw();
  expect(box.textContent).toContain("Its last update stopped half way.");
  expect(box.textContent).toContain("Waits for: Google.");
});

it("a space that waits for a key says which, and is finished from here", async () => {
  h.plan = { ...plan([]), waitsForSetup: ["Apify API token", "Google"] };
  await draw();
  expect(box.textContent).toContain(
    "Waits for: Apify API token, Google. Once they are there, update here to finish."
  );
  await press(/^Update/);
  expect(h.sent).toMatchObject([{ slug: "crm", expectedVersion: "h-2" }]);
});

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
    // The button is gone: the keyboard goes on at the step's heading.
    expect(document.activeElement?.id).toBe("update-step");
    expect(ticked()).toEqual(["Box a", "Box b"]);
    h.refusal = null;
    await press(/^Update/);
    expect(h.sent.at(-1)).toMatchObject({
      acceptItems: ["a", "b"],
      shownItems: ["a", "b", "late"],
    });
  });

  it("a box somebody else refused meanwhile: folded on Reload, its tick not sent", async () => {
    await tick("b");
    h.refusal = STALE;
    h.next = plan([
      choice("a", { suggested: true }),
      choice("b", { saidNo: true }),
    ]);
    await press(/^Update/);
    await press(/^Reload/);
    expect(box.textContent).toContain("Said no before (1)");
    h.refusal = null;
    await press(/^Update/);
    expect(h.sent.at(-1)).toMatchObject({
      acceptItems: ["a"],
      shownItems: ["a"],
    });
  });

  it("a space whose boxes could not be read says so, and the other's ticks are sent", async () => {
    const p = plan([choice("a", { suggested: true })]);
    h.plan = {
      ...p,
      spaces: [...p.spaces, { workspaceId: "x", name: "Second", changes: [] }],
    };
    await draw();
    expect(box.textContent).toContain(
      "could not be read. Nothing here is taken as a no."
    );
    await press(/^Update/);
    expect(h.sent.at(-1)).toMatchObject({
      acceptItems: ["a"],
      shownItems: ["a"],
    });
  });

  it("a box that came up meanwhile is still asked: the receipt leads to it", async () => {
    h.next = plan([choice("late")]);
    h.warning = "Reload the page: there are new choices for you.";
    await press(/^Update/);
    expect(box.textContent).toContain(h.warning);
    expect(box.textContent).toContain("The update of Clients stays open.");
    expect(box.textContent).not.toContain("Updated.");
    await press(/^See the choices left/);
    expect(box.textContent).toContain("Box late");
    expect(ticked()).toEqual([]);
  });

  it("the receipt has the Undo of a skill opened to every space", async () => {
    h.plan = plan([
      choice("reach:s1:scope:pod"),
      choice("reach:s2:agents:"),
      choice("reach:s3:scope:pod"),
    ]);
    await draw();
    await tick("reach:s1");
    await tick("reach:s2");
    await press(/^Update/);
    expect([...box.querySelectorAll("i")].map((i) => i.textContent)).toEqual([
      "Opened s1",
    ]);
  });

  it("a box they ticked that did not land is still asked: never said as updated", async () => {
    // The very same page is read again: nothing on it is new.
    h.next = h.plan;
    h.warning = '"Run it" did not come here.';
    await press(/^Update/);
    expect(box.textContent).toContain("The update of Clients stays open.");
    expect(box.textContent).toContain(h.warning);
    expect(box.textContent).not.toMatch(/Updated\.|Up to date/);
    await press(/^See the choices left/);
    expect(box.textContent).toContain("Box b");
  });

  it("still open with nothing left for them: said, with no door to boxes", async () => {
    h.next = plan([choice("no", { saidNo: true })]);
    h.warning = "1 private space on this template keeps waiting for its owner.";
    await press(/^Update/);
    expect(box.textContent).toContain("The update of Clients stays open.");
    expect(box.textContent).toContain(h.warning);
    expect(button(/^See the choices left/)).toBeUndefined();
  });

  it("finished: says it is updated, and offers no such door", async () => {
    await press(/^Update/);
    expect(h.sent).toHaveLength(1);
    expect(box.textContent).toContain("Updated. Clients follows");
    expect(button(/^See the choices left/)).toBeUndefined();
  });

  it("the read after their yes failed: says neither updated nor open", async () => {
    h.after = new Error("network");
    await press(/^Update/);
    expect(box.textContent).toContain("could not be read");
    expect(box.textContent).not.toMatch(/Updated\.|stays open/);
    expect(button(/^See the choices left/)).toBeUndefined();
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

describe("an owner whose update also waits for a pod admin", () => {
  const half = (answered: Record<string, string>, choices: unknown[]) => ({
    ...plan(choices),
    forAdmin: ["A shared type"],
    answered,
  });
  beforeEach(async () => {
    h.space = "w";
    h.plan = half({}, [choice("a")]);
    await draw();
  });

  it("their half recorded: their part is updated", async () => {
    h.next = half({ owner: "yes" }, []);
    await press(/^Update/);
    expect(box.textContent).toContain("Your part is updated in Clients.");
  });

  it("a box of theirs still asked: their part is not said as updated", async () => {
    h.next = half({}, [choice("a")]);
    await press(/^Update/);
    expect(box.textContent).toContain("The update of Clients stays open.");
    expect(box.textContent).not.toContain("Your part is updated");
    expect(button(/^See the choices left/)).toBeDefined();
  });

  it("both answered and still open: not said as updated", async () => {
    h.next = half({ owner: "yes", admin: "yes" }, []);
    await press(/^Update/);
    expect(box.textContent).toContain("The update of Clients stays open.");
    expect(box.textContent).not.toMatch(/Updated\.|Your part is updated/);
  });
});
