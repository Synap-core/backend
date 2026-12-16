// @vitest-environment jsdom
/**
 * A document's Look picker, mounted as the document header mounts it
 * (`DocumentLook`: the real renderer switch, its "Change look…" item, the
 * real picker on the shared shell, the real model and resolution) against a
 * fake tRPC. HeroUI's Button, Modal and Dropdown are drawn plain so a press is
 * a click:
 *   - "Change look…" opens the picker: Read and the installed document cells,
 *     the CURRENT look marked (Read when nothing is saved, the saved cell
 *     otherwise), no "Suggested" (no template declares one yet)
 *   - "Use this look" makes exactly ONE write: `surfaces.create` on the
 *     `document` anchor, body cell, slot detail; Read while a look is saved
 *     takes it off with `surfaces.detach`
 *   - an applied save is a receipt and the picker closes; a proposed one says
 *     "Waiting for review" and offers no second press; a refusal is said
 *   - a failed read says so with Try again and draws no look (never an empty
 *     list); loading says so
 *   - a device pick that comes before the saved look is said, and cleared
 *   - the picker's body never holds more than ONE filled button
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, createElement, type ReactNode } from "react";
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
  created: [] as unknown[],
  detached: [] as unknown[],
  answer: { status: "created" } as { status: string; proposalId?: string },
  throws: null as unknown,
  toasts: [] as string[],
  invalidated: [] as string[],
  onAction: null as null | ((key: string) => void),
}));

vi.mock("../../../lib/trpc", () => {
  const query = (get: () => Read) => ({
    useQuery: () => ({ ...get(), refetch: async () => {} }),
  });
  const door = (into: () => unknown[]) => ({
    mutate: async (input: unknown) => {
      into().push(input);
      if (h.throws) throw h.throws;
      return h.answer;
    },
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
        // The look's doors, called only when a look is used.
        client: {
          surfaces: {
            create: door(() => h.created),
            detach: door(() => h.detached),
          },
        },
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
      workspaces: { list: query(() => ok([{ id: SPACE, name: "Brand" }])) },
      surfaces: {
        context: { useQuery: () => ({ data: { brand: null } }) },
      },
    },
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
    isDisabled?: boolean;
    "aria-label"?: string;
  }) => (
    <button
      type="button"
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
const flush = () => new Promise((r) => setTimeout(r, 0));

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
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
const button = (text: string) => {
  const b = [...(dialog()?.querySelectorAll("button") ?? [])].find(
    (el) => el.textContent === text
  );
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

const status = ok({
  bundle: {
    slug: "synap-renderers",
    version: "1",
    setSha256: "abc",
    reactVersion: "19",
  },
  defaults: { document: "document" },
  installed: [
    { key: EDITOR, runtime: "frame", contentKind: "document", viewTypes: [] },
    { key: REPORT, runtime: "frame", contentKind: "document", viewTypes: [] },
  ],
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
  h.status = status;
  h.effective = looks(null);
  h.created = [];
  h.detached = [];
  h.answer = { status: "created" };
  h.throws = null;
  h.toasts = [];
  h.invalidated = [];
  h.onAction = null;
  forgetPicks();
});

describe("Change look… opens the picker on the looks that exist", () => {
  it("Read and the installed document cells, Read marked Current when nothing is saved", () => {
    mount();
    expect(dialog()).toBeNull();
    openPicker();
    const names = radios().map((r) => r.textContent ?? "");
    expect(names).toHaveLength(3);
    expect(names[0]).toContain(en["look.pick.read.name"]);
    expect(names[0]).toContain(en["look.pick.currentTag"]);
    expect(names[1]).toContain("Report");
    expect(names[1]).not.toContain(en["look.pick.currentTag"]);
    expect(names[2]).toContain(en["look.pick.ai.name"]);
    // The editor is Read, never a second row of its own.
    expect(names.join(" ")).not.toContain("Document editor");
    // No template declares a look yet: nothing is suggested.
    expect(dialog()?.textContent).not.toContain("Suggested");
    // The current look starts selected; it cannot be set again.
    expect(row(en["look.pick.read.name"]).getAttribute("aria-checked")).toBe(
      "true"
    );
    expect(button(en["look.pick.use"]).disabled).toBe(true);
    expect(dialog()?.textContent).toContain(en["look.pick.saved.everyone"]);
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

describe("Use this look: exactly one write through the surface door", () => {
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

  it("a proposed save says Waiting for review and offers no second press", async () => {
    h.answer = { status: "proposed", proposalId: "p-1" };
    mount();
    openPicker();
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    expect(h.created).toHaveLength(1);
    expect(h.toasts).toEqual([en["look.proposed"]]);
    expect(dialog()).not.toBeNull();
    const statuses = [
      ...(dialog()?.querySelectorAll('[role="status"]') ?? []),
    ].map((el) => el.textContent);
    expect(statuses).toContain(en["look.waiting"]);
    expect(
      [...(dialog()?.querySelectorAll("button") ?? [])].some(
        (b) => b.textContent === en["look.pick.use"]
      )
    ).toBe(false);
    expect(filled()).toBe(0);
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
    expect(dialog()?.textContent).toContain(en["look.pick.failed"]);
    expect(button(en["look.pick.retry"])).toBeTruthy();
    expect(radios().map((r) => r.textContent)).toEqual([
      expect.stringContaining(en["look.pick.ai.name"]),
    ]);
    expect(filled()).toBe(0);
  });

  it("loading says so, and draws no look yet", () => {
    h.effective = { isLoading: true, error: null, data: undefined };
    mount();
    openPicker();
    expect(dialog()?.textContent).toContain(en["look.pick.loading"]);
    expect(radios()).toHaveLength(1);
  });
});

describe("where the look is kept: everyone, unless this device picked its own", () => {
  it("a device pick comes before the saved look: said, and cleared", async () => {
    h.effective = looks(savedReport);
    writePick(pickKeyOf(subject), { pick: { kind: "basic" } });
    mount();
    openPicker();
    expect(dialog()?.textContent).toContain(
      "On this device you see the plain text: it comes before the saved look."
    );
    await press(button(en["look.pick.device.clear"]));
    expect(dialog()?.textContent).toContain(en["look.pick.saved.everyone"]);
  });
});

describe("Ask an AI: the invitation copies a request, it writes nothing", () => {
  it("the request names the doors an agent has; Copy is the one filled act", async () => {
    mount();
    openPicker();
    await press(row(en["look.pick.ai.name"]));
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("synap_create_cell");
    expect(text).toContain("synap_create_surface");
    expect(text).toContain(DOC);
    expect(button(en["look.pick.ai.copy"]).getAttribute("data-color")).toBe(
      "primary"
    );
    expect(filled()).toBe(1);
    expect(h.created).toEqual([]);
  });
});

describe("the one-filled-button rule holds in every state", () => {
  it("at rest, on a look, on Read, on the AI row, after a failure: at most one filled button", async () => {
    mount();
    openPicker();
    const counts: number[] = [filled()];
    await press(row("Report"));
    counts.push(filled());
    await press(row(en["look.pick.read.name"]));
    counts.push(filled());
    await press(row(en["look.pick.ai.name"]));
    counts.push(filled());
    h.throws = new Error("network");
    await press(row("Report"));
    await press(button(en["look.pick.use"]));
    expect(dialog()?.textContent).toContain(en["look.failed"]);
    counts.push(filled());
    expect(counts).toEqual([1, 1, 1, 1, 1]);
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems(LOOK_PICKER_CATALOGS)).toEqual([]);
  });
});
