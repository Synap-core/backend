// @vitest-environment jsdom
/**
 * The sentence edited in place, on the host: a line the person may change is
 * the door to change it; Save sends ONE update through the governed door and
 * says what changed; an agent's "proposed" is said as sent for review;
 * branches are drawn read-only; a step that starts a process names it with a
 * door to it; a graph past the outline's cap says so with a door to its map.
 * Each row rules out one way it breaks: a save that sends the wrong steps, a
 * "proposed" read as saved, an edit offered where the person may not edit, a
 * process shown as a bare "Run", a partial automation that hides it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import {
  COLLECTER_PLAYBOOK_ID,
  COLLECTER_PLAYBOOK_NAME,
  COLLECTER_SOIREES,
  DAILY_DIGEST,
  EMAIL_FILING,
  MERGED_PR_SETTLES,
  PR_MOVES,
} from "./sentence.fixture";
import type { ProcessNames } from "./sentence-model";

// jsdom has no `CSS.escape`; a menu that takes the keyboard asks for it.
globalThis.CSS ??= { escape: (v: string) => v } as typeof CSS;

const ID = "22222222-2222-4222-8222-222222222222";
const BRAND = "33333333-3333-4333-8333-333333333333";
const VIEWED = "44444444-4444-4444-8444-444444444444";

const h = vi.hoisted(() => ({
  update: vi.fn(),
  toast: vi.fn(),
  invalidated: 0,
  spaces: [] as { id: string; name: string; role: string }[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      automations: { invalidate: async () => void (h.invalidated += 1) },
      runs: { groups: { invalidate: async () => undefined } },
    }),
    workspaces: {
      list: {
        useQuery: () => ({
          data: h.spaces,
          error: null,
          refetch: async () => undefined,
        }),
      },
    },
    automations: {
      update: {
        useMutation: () => ({ mutateAsync: h.update, isPending: false }),
      },
    },
  },
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/automations/rule-1",
  useSearchParams: () => new URLSearchParams("focus=x"),
}));
vi.mock("@heroui/react", async (original) => ({
  ...(await original<typeof import("@heroui/react")>()),
  addToast: h.toast,
}));

import { SentenceSection } from "./sentence-section";

let root: Root | null = null;
let host: HTMLDivElement;

beforeEach(() => {
  setAmbientCatalogLocale("en");
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  h.update.mockReset();
  h.toast.mockReset();
  h.invalidated = 0;
  h.spaces = [
    { id: BRAND, name: "Brand", role: "editor" },
    { id: VIEWED, name: "Viewed", role: "viewer" },
  ];
  host = document.createElement("div");
  document.body.appendChild(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host.remove();
});

const NAMES: ProcessNames = {
  state: "ready",
  byId: new Map([[COLLECTER_PLAYBOOK_ID, COLLECTER_PLAYBOOK_NAME]]),
};

function draw(
  automation: typeof DAILY_DIGEST,
  editable: boolean,
  processNames: ProcessNames = NAMES,
  startOf: { id: string; name: string } | null = null
) {
  act(() => {
    root = createRoot(host);
    root.render(
      <SentenceSection
        id={ID}
        automation={automation}
        editable={editable}
        processNames={processNames}
        startOf={startOf}
      />
    );
  });
}

const buttons = () => [...host.querySelectorAll("button")];
const byLabel = (prefix: string) =>
  buttons().find((b) => b.getAttribute("aria-label")?.startsWith(prefix));
const byText = (text: string) =>
  buttons().find((b) => b.textContent?.trim() === text);

/** Types into a controlled input the way a person does (React reads the native setter). */
function type(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(button: HTMLButtonElement | undefined) {
  expect(button).toBeDefined();
  // A click with no pointer is a virtual press: react-aria's `usePress` (under
  // HeroUI's Button) answers it with onPress, as it does for a keyboard user.
  await act(async () => {
    button!.click();
  });
  // A save awaits the door, then the invalidations: let every step of it land.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

// A process id the object-page door accepts (it refuses a non-uuid id).
const PROCESS_ID = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";

describe("a start a process compiled", () => {
  it("reads the sentence with no change door, says whose start it is and opens the process", () => {
    draw(DAILY_DIGEST, true, NAMES, { id: PROCESS_ID, name: "Weekly review" });
    expect(
      buttons().filter((b) =>
        b.getAttribute("aria-label")?.startsWith("Change")
      )
    ).toHaveLength(0);
    const line = host.querySelector("[data-compiled-start]");
    expect(line?.textContent).toContain(
      "This is how Weekly review starts. Change it on the process."
    );
    const door = line?.querySelector("a");
    expect(door?.getAttribute("href")).toContain(PROCESS_ID);
    expect(host.textContent).toContain("When");
  });

  it("an ordinary automation shows no such line and keeps its change doors", () => {
    draw(DAILY_DIGEST, true);
    expect(host.querySelector("[data-compiled-start]")).toBeNull();
    expect(
      buttons().filter((b) =>
        b.getAttribute("aria-label")?.startsWith("Change")
      )
    ).toHaveLength(3);
  });
});

describe("the sentence, edited in place", () => {
  it("draws When and Then, each line the person may change a door to change it", () => {
    draw(DAILY_DIGEST, true);
    const text = host.textContent ?? "";
    expect(text).toContain("When");
    expect(text).toContain("Then");
    expect(text).toContain("Create a report");
    const doors = buttons().map((b) => b.getAttribute("aria-label"));
    expect(doors.filter((l) => l?.startsWith("Change: "))).toHaveLength(3);
  });

  it("the outline is a list, one item per line", () => {
    draw(PR_MOVES, false);
    const list = host.querySelector("ul[role=list]");
    expect(list).not.toBeNull();
    expect(list!.querySelectorAll(":scope > li").length).toBeGreaterThan(1);
  });

  it("Remove this step asks first and saves nothing until confirmed", async () => {
    h.update.mockResolvedValue({ status: "updated" });
    draw(DAILY_DIGEST, true);
    await press(byLabel("Change: Create a report"));
    const remove = byText("Remove this step");
    expect(remove).toBeDefined();
    await press(remove);
    expect(h.update).not.toHaveBeenCalled();
    expect(host.textContent).toContain("The automation stops doing it.");
    await press(byText("Keep it"));
    expect(h.update).not.toHaveBeenCalled();
    await press(byText("Remove this step"));
    await press(byText("Yes, remove it"));
    expect(h.update).toHaveBeenCalledTimes(1);
  });

  it("offers no change where the person may not edit (the receiver card)", () => {
    draw(DAILY_DIGEST, false);
    expect(buttons()).toHaveLength(0);
    expect(host.textContent).toContain("Create a report");
  });

  it("Save sends ONE update with that step changed, then says what changed", async () => {
    h.update.mockResolvedValue({ status: "updated" });
    draw(DAILY_DIGEST, true);
    await press(byLabel("Change: Create a report"));
    // One edit is open: no other line is a door while it is.
    expect(
      buttons().filter((b) =>
        b.getAttribute("aria-label")?.startsWith("Change: ")
      )
    ).toHaveLength(0);
    const title = [...host.querySelectorAll("input")].find(
      (i) => i.value === "Morning digest"
    ) as HTMLInputElement;
    expect(title).toBeDefined();
    type(title, "Morning brief");
    await press(byText("Save"));
    expect(h.update).toHaveBeenCalledTimes(1);
    const input = h.update.mock.calls[0]![0] as {
      id: string;
      flowDefinition: { nodes: { id: string; data: { config?: unknown } }[] };
    };
    expect(input.id).toBe(ID);
    expect(Object.keys(input).sort()).toEqual(["flowDefinition", "id"]);
    const node = input.flowDefinition.nodes.find((n) => n.id === "action-2")!;
    expect(node.data.config).toEqual({
      profileSlug: "report",
      title: "Morning brief",
    });
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Saved. “Create a report” changed." })
    );
    expect(h.invalidated).toBe(1);
    // The edit folded back to its line.
    expect(byText("Save")).toBeUndefined();
  });

  it("an agent's change comes back proposed: said as sent for review, never as saved", async () => {
    h.update.mockResolvedValue({ status: "proposed", proposalId: "p-1" });
    draw(DAILY_DIGEST, true);
    await press(byLabel("Change: Create a report"));
    const title = [...host.querySelectorAll("input")].find(
      (i) => i.value === "Morning digest"
    ) as HTMLInputElement;
    type(title, "Morning brief");
    await press(byText("Save"));
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({
        title: "Sent for review. It keeps running as it was until then.",
      })
    );
  });

  it("a refused save keeps the edit open and says why", async () => {
    h.update.mockRejectedValue(
      Object.assign(new Error("no"), { data: { code: "FORBIDDEN" } })
    );
    draw(DAILY_DIGEST, true);
    await press(byLabel("Change: Create a report"));
    const title = [...host.querySelectorAll("input")].find(
      (i) => i.value === "Morning digest"
    ) as HTMLInputElement;
    type(title, "Morning brief");
    await press(byText("Save"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      "You can’t change this automation"
    );
    expect(byText("Save")).toBeDefined();
    expect(h.toast).not.toHaveBeenCalled();
  });

  it("an automation with branches draws each case and its steps, read-only, and no map line when nothing is left out", () => {
    draw(PR_MOVES, true);
    const text = host.textContent ?? "";
    expect(text).toContain("What happened to it");
    expect(text).toContain("When “opened:false”");
    expect(text).toContain("Record dev.pr_opened");
    expect(text).toContain("When “closed:true”");
    expect(text).toContain("Record dev.pr_merged");
    expect(text).not.toContain("Open the map");
    // A webhook When and a branched step are shown, never offered to change.
    expect(buttons()).toHaveLength(0);
  });

  it("a branch line is its keyword as its own element, then the author's label exactly as written", () => {
    draw(MERGED_PR_SETTLES, false);
    const text = host.textContent ?? "";
    expect(text).toContain("A pull request merged");
    const keywords = [...host.querySelectorAll("[data-outline-keyword]")];
    expect(keywords.map((k) => k.textContent)).toEqual(["If", "If", "If"]);
    // The label is never re-cased: a name keeps its capitals.
    expect(keywords.map((k) => k.nextElementSibling?.textContent)).toEqual([
      "It merged into the default branch",
      "It has a change",
      "Its change is not Merged yet",
    ]);
  });

  it("a switch's cases read When + the case's label, an Otherwise its keyword alone", () => {
    draw(PR_MOVES, false);
    const cases = [...host.querySelectorAll("[data-outline-keyword]")].map(
      (k) => [k.textContent, k.nextElementSibling?.textContent ?? null]
    );
    expect(cases).toEqual([
      ["When", "“opened:false”"],
      ["When", "“closed:true”"],
    ]);
  });

  it("a step that starts a process names it, and the name is the door to the process", () => {
    draw(COLLECTER_SOIREES, false);
    const door = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === COLLECTER_PLAYBOOK_NAME
    );
    expect(door?.getAttribute("href")).toContain(COLLECTER_PLAYBOOK_ID);
    expect(host.textContent).toContain(`Run “${COLLECTER_PLAYBOOK_NAME}”`);
  });

  it("a process the pod cannot find, or a names read that failed, says so, never a bare Run", () => {
    draw(COLLECTER_SOIREES, false, { state: "ready", byId: new Map() });
    expect(host.textContent).toContain(
      "Run a process that no longer exists or that you can’t open"
    );
    expect(host.querySelectorAll("a")).toHaveLength(0);
    act(() => root?.unmount());
    root = null;
    draw(COLLECTER_SOIREES, false, { state: "failed" });
    expect(host.textContent).toContain(
      "Run a process (its name couldn’t be read)"
    );
  });
});

describe("Save to", () => {
  const NONE = "Nothing chosen: it can’t save records in that case.";
  const options = () => [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  const openList = () =>
    press(buttons().find((b) => b.getAttribute("aria-haspopup") === "listbox"));
  const pick = (name: string) =>
    press(options().find((o) => o.textContent === name) as HTMLButtonElement);

  it("is shown for an automation that covers all spaces, not for one in a space", () => {
    draw(EMAIL_FILING, true);
    expect(host.textContent).toContain("Save to");
    expect(host.textContent).toContain(NONE);
    act(() => root?.unmount());
    root = null;
    draw({ ...EMAIL_FILING, workspaceId: BRAND }, true);
    expect(host.textContent).not.toContain("Save to");
  });

  it("is read, never opened, where the person may not edit", () => {
    draw(EMAIL_FILING, false);
    expect(host.textContent).toContain(NONE);
    expect(buttons()).toHaveLength(0);
  });

  it("offers only the spaces the person may write in, and saves the whole trigger", async () => {
    h.update.mockResolvedValue({ status: "updated" });
    draw(EMAIL_FILING, true);
    await press(byLabel(`Change: ${NONE}`));
    await openList();
    expect(options().map((o) => o.textContent)).toEqual(["No space", "Brand"]);
    await pick("Brand");
    await press(byText("Save"));
    expect(h.update).toHaveBeenCalledWith({
      id: ID,
      triggerConfig: {
        eventPattern: "email.received",
        audience: "me",
        saveWorkspaceId: BRAND,
      },
    });
    expect(h.toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Saved. It saves to Brand." })
    );
  });

  it("says the chosen space’s name, and shows the pod’s refusal", async () => {
    const refusal =
      "You cannot save to that space: it does not exist, or you may not write in it.";
    h.update.mockRejectedValue(
      Object.assign(new Error(refusal), { data: { code: "BAD_REQUEST" } })
    );
    draw(
      {
        ...EMAIL_FILING,
        triggerConfig: {
          ...EMAIL_FILING.triggerConfig,
          saveWorkspaceId: BRAND,
        },
      },
      true
    );
    await press(byLabel("Change: Brand"));
    await openList();
    await pick("No space");
    await press(byText("Save"));
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      `The pod refused this change: ${refusal}`
    );
    expect(byText("Save")).toBeDefined();
  });
});
