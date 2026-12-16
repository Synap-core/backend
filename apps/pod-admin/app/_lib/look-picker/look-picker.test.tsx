// @vitest-environment jsdom
/**
 * A document's Look picker, mounted as the document header mounts it
 * (`DocumentLook`: the real renderer switch, its "Change look…" item, the
 * real picker on the shared shell, the real model, resolution and write hook)
 * against a fake tRPC. HeroUI's Button, Modal and Dropdown are drawn plain so
 * a press is a click; the preview's cell is recorded, not run:
 *   - "Change look…" opens the picker: Read and the installed document cells,
 *     the CURRENT look marked, no "Suggested" (no template declares one yet),
 *     no "make a new look" row (no door makes a document cell yet); the
 *     editor is "Read" in the header menu too
 *   - "Use for this document" makes exactly ONE write: `surfaces.create` on
 *     the `document` anchor, body cell, slot detail; Read while a look is
 *     saved takes it off (`surfaces.detach`), even when the saved cell was
 *     uninstalled; Read with nothing saved writes nothing; a detach that found
 *     nothing says "Nothing to change"
 *   - a proposed save says "Waiting for review" with a door to the request,
 *     still after a remount, and no longer once the request is decided
 *   - a refusal is said; a reader who cannot write is told so, with no act
 *   - the preview runs in review mode, on the person's data, with NO live room
 *   - a failed read says so with Try again (never an empty list)
 *   - a device pick is said; "Show the saved look" only when it hides one
 *   - the picker never holds more than ONE filled button
 *   - closing gives focus back to the header's switch button
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { catalogProblems } from "@synap-core/types/i18n";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "77777777-7777-4777-8777-777777777777";
const SPACE = "22222222-2222-4222-8222-222222222222";
const EDITOR = "cell:synap-renderers:document";
const REPORT = "cell:mine:report";

type Read = { isLoading: boolean; error: unknown; data: unknown };
const ok = (data: unknown): Read => ({ isLoading: false, error: null, data });

const h = vi.hoisted(() => ({
  status: null as unknown as Read,
  effective: null as unknown as Read,
  spaces: null as unknown as Read,
  proposal: null as unknown as Read,
  proposalAsked: [] as unknown[],
  created: [] as unknown[],
  detached: [] as unknown[],
  answer: { status: "created" } as { status: string; proposalId?: string },
  throws: null as unknown,
  toasts: [] as string[],
  invalidated: [] as string[],
  onAction: null as null | ((key: string) => void),
  previews: [] as Record<string, unknown>[],
}));

vi.mock("../../../lib/trpc", () => {
  const query = (get: () => Read) => ({
    useQuery: () => ({
      ...get(),
      isError: !!get().error,
      refetch: async () => {},
    }),
  });
  const mutation = (into: () => unknown[]) => ({
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: unknown) => {
        into().push(input);
        if (h.throws) throw h.throws;
        return h.answer;
      },
    }),
  });
  return {
    trpc: {
      useUtils: () => ({
        profiles: {
          getEffectiveRenderers: {
            invalidate: async () => {
              h.invalidated.push("profiles.getEffectiveRenderers");
            },
            getData: () => undefined,
          },
        },
        surfaces: {
          forObject: {
            invalidate: async () => {
              h.invalidated.push("surfaces.forObject");
            },
          },
        },
        views: { get: { invalidate: async () => {} } },
        client: {},
      }),
      renderers: {
        status: query(() => h.status),
        hostModuleManifest: query(() => ({
          isLoading: true,
          error: null,
          data: undefined,
        })),
      },
      profiles: { getEffectiveRenderers: query(() => h.effective) },
      widgetDefinitions: {
        get: query(() => ({ isLoading: true, error: null, data: undefined })),
        listMeta: query(() =>
          ok([
            { typeKey: EDITOR, name: "Document editor" },
            { typeKey: REPORT, name: "Report" },
          ])
        ),
      },
      workspaces: { list: query(() => h.spaces) },
      proposals: {
        get: {
          useQuery: (input: unknown, opts: { enabled?: boolean }) => {
            if (opts?.enabled) h.proposalAsked.push(input);
            return opts?.enabled
              ? { ...h.proposal, isError: !!h.proposal.error }
              : { isLoading: false, error: null, data: undefined };
          },
        },
      },
      surfaces: {
        create: mutation(() => h.created),
        detach: mutation(() => h.detached),
        context: { useQuery: () => ({ data: { brand: null } }) },
      },
    },
  };
});

/* A link is a plain anchor here (no Next router in this test). */
vi.mock("next/link", () => ({
  default: (props: {
    href: string;
    className?: string;
    children?: ReactNode;
  }) => (
    <a href={props.href} className={props.className}>
      {props.children}
    </a>
  ),
}));

/* The preview's cell: recorded with the props it is drawn with, never run. */
vi.mock("../object/content/rendered-object", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../object/content/rendered-object")
  >()),
  CellByKey: (props: Record<string, unknown>) => {
    h.previews.push(props);
    return <div data-preview="" />;
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
    isDisabled?: boolean;
    "aria-label"?: string;
    ref?: Ref<HTMLButtonElement>;
  }) => (
    <button
      type="button"
      ref={props.ref}
      aria-label={props["aria-label"]}
      data-color={props.color ?? "default"}
      disabled={props.isDisabled || undefined}
      onClick={() => void props.onPress?.()}
    >
      {props.children}
    </button>
  );
  const Box = (props: { children?: ReactNode; className?: string }) => (
    <div className={props.className}>{props.children}</div>
  );
  const Modal = (props: { isOpen?: boolean; children?: ReactNode }) =>
    props.isOpen ? <div role="dialog">{props.children}</div> : null;
  // The header menu drawn open and plain; its onAction is what a press of an
  // item calls (an item's key is React's, so the test names it).
  const DropdownMenu = (props: {
    children?: ReactNode;
    onAction?: (key: string) => void;
  }) => {
    h.onAction = props.onAction ?? null;
    return <ul data-menu="">{props.children}</ul>;
  };
  const DropdownSection = (props: { children?: ReactNode; title?: string }) =>
    createElement("li", null, props.title, props.children);
  const DropdownItem = (props: { children?: ReactNode }) => (
    <li data-item="">{props.children}</li>
  );
  return {
    ...real,
    Button,
    Modal,
    ModalContent: Box,
    ModalHeader: Box,
    ModalBody: Box,
    ModalFooter: Box,
    Dropdown: Box,
    DropdownTrigger: Box,
    DropdownMenu,
    DropdownSection,
    DropdownItem,
    Tooltip: Box,
    addToast: (t: { title: string }) => {
      h.toasts.push(t.title);
      return "";
    },
  };
});

import { DocumentLook } from "./look-picker";
import { LOOK_PICKER_CATALOGS, en } from "./copy";
import { forgetPendingLooks } from "./pending";
import { en as switchEn } from "../object/content/renderer-switch-copy";
import {
  forgetPicks,
  writePick,
  pickKeyOf,
} from "../object/content/renderer-pick";

const subject = {
  kind: "document" as const,
  documentId: DOC,
  documentType: "markdown",
};
const flush = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let root: Root | null = null;
let host: HTMLElement | null = null;
function unmount() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}
afterEach(unmount);
function mount(): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root!.render(
      <DocumentLook
        subject={subject}
        workspaceId={SPACE}
        title="Q3 memo"
        readBody={<div data-read-body="" />}
      />
    )
  );
  return host;
}
const dialog = () => document.querySelector('[role="dialog"]');
/** "Change look…", pressed through the header menu's own handler. */
function openPicker() {
  expect(document.body.textContent).toContain(switchEn["switch.changeLook"]);
  act(() => h.onAction?.("menu:change-look"));
  expect(dialog()).not.toBeNull();
}
const radios = () => [
  ...(dialog()?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []),
];
const row = (name: string) => {
  const r = radios().find((el) => el.textContent?.includes(name));
  if (!r) throw new Error(`no row ${name}`);
  return r;
};
const buttons = () => [...(dialog()?.querySelectorAll("button") ?? [])];
const button = (text: string) => {
  const b = buttons().find((el) => el.textContent === text);
  if (!b) throw new Error(`no button ${text}`);
  return b as HTMLButtonElement;
};
async function press(el: HTMLElement) {
  await act(async () => {
    el.click();
    await flush();
  });
}
/** Filled buttons in the picker: the body and the footer together. */
const filled = () =>
  dialog()?.querySelectorAll('button[data-color="primary"]').length ?? 0;
const text = () => dialog()?.textContent ?? "";

const statusOf = (installed: string[]) =>
  ok({
    bundle: {
      slug: "synap-renderers",
      version: "1",
      setSha256: "abc",
      reactVersion: "19",
    },
    defaults: { document: "document" },
    installed: installed.map((key) => ({
      key,
      runtime: "frame",
      contentKind: "document",
      viewTypes: [],
    })),
  });
const looks = (detail: unknown) =>
  ok({ attached: { "entity-detail": detail, "entity-card": null } });
const savedReport = {
  surface: { type: "cell_instance", id: "ci-report" },
  body: "cell",
  cellKey: REPORT,
  props: {},
};

beforeEach(() => {
  h.status = statusOf([EDITOR, REPORT]);
  h.effective = looks(null);
  h.spaces = ok([{ id: SPACE, name: "Brand", role: "editor" }]);
  h.proposal = ok({ id: "p-1", status: "pending" });
  h.proposalAsked = [];
  h.created = [];
  h.detached = [];
  h.answer = { status: "created" };
  h.throws = null;
  h.toasts = [];
  h.invalidated = [];
  h.onAction = null;
  h.previews = [];
  // The device pick and the kept request live in sessionStorage too: a test
  // starts with neither (forgetting the memory alone reloads them).
  window.sessionStorage.clear();
  forgetPicks();
  forgetPendingLooks();
});

describe("Change look… opens the picker on the looks that exist", () => {
  it("Read and the installed document cells, Read marked Current when nothing is saved", () => {
    mount();
    expect(dialog()).toBeNull();
    openPicker();
    const names = radios().map((r) => r.textContent ?? "");
    expect(names).toHaveLength(2);
    expect(names[0]).toContain(en["look.pick.read.name"]);
    expect(names[0]).toContain(en["look.pick.currentTag"]);
    expect(names[1]).toContain("Report");
    expect(names[1]).not.toContain(en["look.pick.currentTag"]);
    // No template declares a look yet: nothing is suggested; and no row
    // offers to make a look (no door makes a document cell yet).
    expect(text()).not.toContain("Suggested");
    expect(text()).not.toMatch(/Ask an AI/);
    expect(row(en["look.pick.read.name"]).getAttribute("aria-checked")).toBe(
      "true"
    );
    expect(text()).toContain(en["look.pick.saved.everyone"]);
    expect(text()).not.toContain(en["look.pick.none"]);
  });

  it("one look, one name: the editor is Read in the header menu too, never its cell name", () => {
    mount();
    const menu = document.querySelector("[data-menu]")?.textContent ?? "";
    expect(menu).toContain(en["look.pick.read.name"]);
    expect(menu).not.toContain("Document editor");
  });

  it("only Read exists: one sentence says so", () => {
    h.status = statusOf([EDITOR]);
    mount();
    openPicker();
    expect(radios()).toHaveLength(1);
    expect(text()).toContain(en["look.pick.none"]);
  });

  it("a saved look is the Current one", () => {
    h.effective = looks(savedReport);
    mount();
    openPicker();
    expect(row("Report").textContent).toContain(en["look.pick.currentTag"]);
    expect(row(en["look.pick.read.name"]).textContent).not.toContain(
      en["look.pick.currentTag"]
    );
    expect(row("Report").getAttribute("aria-checked")).toBe("true");
  });
});

describe("Use for this document: exactly one write through the surface door", () => {
  it("a cell: ONE surfaces.create on the document anchor, body cell, slot detail; applied closes with a receipt", async () => {
    mount();
    openPicker();
    await press(row("Report"));
    expect(filled()).toBe(1);
    await press(button(en["look.pick.use"]));
    expect(h.created).toEqual([
      {
        anchor: { kind: "document", id: DOC },
        body: "cell",
        title: "Report",
        slot: "detail",
        spec: { cellKey: REPORT, workspaceId: SPACE },
      },
    ]);
    expect(h.detached).toEqual([]);
    expect(h.toasts).toEqual(["Look saved: Report"]);
    expect(h.invalidated).toContain("profiles.getEffectiveRenderers");
    expect(dialog()).toBeNull();
  });

  it("Read with nothing saved writes nothing: the act is there, and pressing it calls no door", async () => {
    mount();
    openPicker();
    const use = button(en["look.pick.use"]);
    expect(use.disabled).toBe(true);
    await press(use);
    expect(h.created).toEqual([]);
    expect(h.detached).toEqual([]);
    expect(h.toasts).toEqual([]);
  });

  it("Read while a look is saved: ONE surfaces.detach of that look, nothing created", async () => {
    h.effective = looks(savedReport);
    mount();
    openPicker();
    await press(row(en["look.pick.read.name"]));
    await press(button(en["look.pick.use"]));
    expect(h.detached).toEqual([
      {
        anchor: { kind: "document", id: DOC },
        surface: { type: "cell_instance", id: "ci-report" },
      },
    ]);
    expect(h.created).toEqual([]);
  });

  it("a saved look whose cell was uninstalled: Read is current, yet still takes it off", async () => {
    h.status = statusOf([EDITOR]);
    h.effective = looks(savedReport);
    mount();
    openPicker();
    expect(row(en["look.pick.read.name"]).textContent).toContain(
      en["look.pick.currentTag"]
    );
    const use = button(en["look.pick.use"]);
    expect(use.disabled).toBe(false);
    await press(use);
    expect(h.detached).toEqual([
      {
        anchor: { kind: "document", id: DOC },
        surface: { type: "cell_instance", id: "ci-report" },
      },
    ]);
  });

  it("a detach that found nothing says Nothing to change, never Look saved", async () => {
    h.effective = looks(savedReport);
    h.answer = { status: "absent" };
    mount();
    openPicker();
    await press(row(en["look.pick.read.name"]));
    await press(button(en["look.pick.use"]));
    expect(h.toasts).toEqual([en["look.unchanged"]]);
  });

  it("a refusal is said, with its detail behind Copy details", async () => {
    h.throws = Object.assign(new Error("Access denied"), {
      data: { code: "FORBIDDEN" },
    });
    mount();
    openPicker();
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toContain(
      en["look.refused"]
    );
  });

  it("a reader who cannot write in the document's space is told so, with no act", () => {
    h.spaces = ok([{ id: SPACE, name: "Brand", role: "viewer" }]);
    mount();
    openPicker();
    expect(text()).toContain(en["look.pick.readOnly"]);
    expect(buttons().some((b) => b.textContent === en["look.pick.use"])).toBe(
      false
    );
    expect(filled()).toBe(0);
  });
});

describe("a request sent for review: read from the request, not remembered by the dialog", () => {
  const waitingShown = () =>
    [...(dialog()?.querySelectorAll('[role="status"]') ?? [])].some(
      (el) => el.textContent === en["look.waiting"]
    );

  it("proposed: Waiting for review with a door to the request, no second press; still so after a remount", async () => {
    h.answer = { status: "proposed", proposalId: "p-1" };
    mount();
    openPicker();
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    expect(h.created).toHaveLength(1);
    expect(h.toasts).toEqual([en["look.proposed"]]);
    expect(waitingShown()).toBe(true);
    const door = dialog()?.querySelector('a[href="/proposal/p-1"]');
    expect(door?.textContent).toBe(en["look.waiting.open"]);
    expect(buttons().some((b) => b.textContent === en["look.pick.use"])).toBe(
      false
    );
    expect(filled()).toBe(0);
    // Another look is not held up by this request.
    await press(row(en["look.pick.read.name"]));
    expect(waitingShown()).toBe(false);

    // A remount (a reload of the page in this tab) reads the request again.
    unmount();
    mount();
    openPicker();
    await press(row("Report"));
    expect(waitingShown()).toBe(true);
    expect(h.proposalAsked).toContainEqual({ proposalId: "p-1" });
  });

  it("once the request is decided, nothing waits and the look can be used", async () => {
    h.answer = { status: "proposed", proposalId: "p-1" };
    mount();
    openPicker();
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    unmount();
    h.proposal = ok({ id: "p-1", status: "rejected" });
    mount();
    openPicker();
    await act(async () => {
      await flush();
    });
    await press(row("Report"));
    expect(waitingShown()).toBe(false);
    expect(button(en["look.pick.use"]).disabled).toBe(false);
  });
});

describe("the preview never edits the document", () => {
  it("the selected look runs in review mode on the person's data, with NO live room", async () => {
    mount();
    openPicker();
    await press(row("Report"));
    const last = h.previews.at(-1)!;
    expect(last.cellKey).toBe(REPORT);
    expect(last.identity).toEqual({ documentId: DOC });
    expect(last.roomDocumentId).toBeUndefined();
    expect(last.review).toMatchObject({ source: "pod", withMyData: true });
  });
});

describe("loading and a failed read are not an empty list", () => {
  it("a failed read: the words and Try again, no look drawn, no act", () => {
    h.effective = {
      isLoading: false,
      error: new Error("boom"),
      data: undefined,
    };
    mount();
    openPicker();
    expect(text()).toContain(en["look.pick.failed"]);
    expect(button(en["look.pick.retry"])).toBeTruthy();
    expect(radios()).toEqual([]);
    expect(filled()).toBe(0);
  });

  it("loading says so, and draws no look yet", () => {
    h.effective = { isLoading: true, error: null, data: undefined };
    mount();
    openPicker();
    expect(text()).toContain(en["look.pick.loading"]);
    expect(radios()).toHaveLength(0);
  });
});

describe("where the look is kept: everyone, unless this device picked its own", () => {
  it("a device pick hiding a saved look: said in the switch's own words, and cleared", async () => {
    h.effective = looks(savedReport);
    writePick(pickKeyOf(subject), { pick: { kind: "basic" } });
    mount();
    openPicker();
    expect(text()).toContain(
      `On this device you see ${switchEn["switch.basic"]}: it comes before the saved look.`
    );
    await press(button(en["look.pick.device.clear"]));
    expect(text()).toContain(en["look.pick.saved.everyone"]);
  });

  it("a device pick with no saved look: said, and no Show the saved look", () => {
    writePick(pickKeyOf(subject), { pick: { kind: "basic" } });
    mount();
    openPicker();
    expect(text()).toContain(
      `On this device you see ${switchEn["switch.basic"]}. Everyone else sees ${en["look.pick.read.name"]}.`
    );
    expect(
      buttons().some((b) => b.textContent === en["look.pick.device.clear"])
    ).toBe(false);
  });
});

describe("the one-filled-button rule holds in every state", () => {
  it("at rest, on a look, on Read, after a failure: at most one filled button", async () => {
    mount();
    openPicker();
    const counts: number[] = [filled()];
    await press(row("Report"));
    counts.push(filled());
    await press(row(en["look.pick.read.name"]));
    counts.push(filled());
    h.throws = new Error("network");
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    expect(text()).toContain(en["look.failed"]);
    counts.push(filled());
    expect(counts).toEqual([1, 1, 1, 1]);
  });
});

describe("focus", () => {
  it("closing the picker gives focus back to the header's switch button", async () => {
    mount();
    openPicker();
    await press(button(en["look.pick.cancel"]));
    expect(dialog()).toBeNull();
    await act(async () => {
      await flush(40);
    });
    const active = document.activeElement as HTMLElement | null;
    expect(active?.getAttribute("aria-label")).toBe(
      `Drawn by ${en["look.pick.read.name"]}. Choose how this is drawn`
    );
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems(LOOK_PICKER_CATALOGS)).toEqual([]);
  });
});
