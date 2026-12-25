// @vitest-environment jsdom
/**
 * "Make a page from a document", slice 1: the sheet, the door and the note, as
 * the document page mounts them, against a fake tRPC. HeroUI's Button, Modal
 * and Radio are drawn plain so a press is a click.
 *   - the door is ONE quiet (not filled) button
 *   - choose state: 3 radios + Close + Make it = 5 controls, exactly ONE filled
 *   - Make it sends the chosen look for THIS document
 *   - made state: 2 controls ("Back to the document", "Open the page"), ONE
 *     filled, the open door is the made page's route
 *   - a failure is said (never an empty result) and Make it stays to retry
 *   - the note: nothing for a page not made from a document; the source door
 *     always; "Regenerate" ONLY when the source revision moved; a failed read
 *     says so with Try again
 *   - French holds every English key
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  createContext,
  useContext,
  useState,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { catalogProblems } from "@synap-core/types/i18n";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "77777777-7777-4777-8777-777777777777";
const PAGE = "88888888-8888-4888-8888-888888888888";

type Made = { pageId: string; outcome: "created" | "regenerated" };

const h = vi.hoisted(() => ({
  sent: [] as unknown[],
  answer: { pageId: "p", outcome: "created" } as Made,
  fail: false,
  source: { isError: false, data: undefined as unknown },
  refetched: 0,
  toasts: [] as string[],
}));

vi.mock("../../../lib/trpc", async () => {
  const react = await import("react");
  return {
    trpc: {
      useUtils: () => ({
        documents: {
          get: { invalidate: async () => {} },
          pageSource: { invalidate: async () => {} },
          list: { invalidate: async () => {} },
        },
      }),
      documents: {
        makePage: {
          useMutation: (opts?: { onSuccess?: (m: Made) => void }) => {
            const [state, set] = react.useState<{
              pending: boolean;
              data: Made | null;
              error: unknown;
            }>({ pending: false, data: null, error: null });
            return {
              isPending: state.pending,
              isError: !!state.error,
              error: state.error,
              data: state.data,
              reset: () => set({ pending: false, data: null, error: null }),
              mutate: (
                input: unknown,
                o?: { onSuccess?: (m: Made) => void }
              ) => {
                h.sent.push(input);
                if (h.fail) {
                  set({ pending: false, data: null, error: new Error("x") });
                  return;
                }
                set({ pending: false, data: h.answer, error: null });
                opts?.onSuccess?.(h.answer);
                o?.onSuccess?.(h.answer);
              },
            };
          },
        },
        pageSource: {
          useQuery: () => ({
            ...h.source,
            refetch: async () => {
              h.refetched += 1;
            },
          }),
        },
      },
    },
  };
});

vi.mock("next/link", () => ({
  default: (props: { href: string; children?: ReactNode }) => (
    <a href={props.href}>{props.children}</a>
  ),
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => unknown;
    color?: string;
    isDisabled?: boolean;
    as?: unknown;
    href?: string;
  }) =>
    props.as ? (
      <a href={props.href} data-color={props.color ?? "default"} role="button">
        {props.children}
      </a>
    ) : (
      <button
        type="button"
        data-color={props.color ?? "default"}
        disabled={props.isDisabled || undefined}
        onClick={() => void props.onPress?.()}
      >
        {props.children}
      </button>
    );
  const Box = (props: { children?: ReactNode }) => <div>{props.children}</div>;
  const Modal = (props: { isOpen?: boolean; children?: ReactNode }) =>
    props.isOpen ? <div role="dialog">{props.children}</div> : null;
  const Group = createContext<(v: string) => void>(() => {});
  const RadioGroup = (props: {
    children?: ReactNode;
    onValueChange?: (v: string) => void;
  }) => (
    <Group.Provider value={props.onValueChange ?? (() => {})}>
      <div role="radiogroup">{props.children}</div>
    </Group.Provider>
  );
  const Radio = (props: { value: string; children?: ReactNode }) => {
    const on = useContext(Group);
    return (
      <label>
        <input
          type="radio"
          name="look"
          value={props.value}
          onChange={() => on(props.value)}
        />
        {props.children}
      </label>
    );
  };
  return {
    ...real,
    Button,
    Modal,
    ModalContent: Box,
    ModalHeader: Box,
    ModalBody: Box,
    ModalFooter: Box,
    RadioGroup,
    Radio,
    addToast: (t: { title: string }) => {
      h.toasts.push(t.title);
      return "";
    },
  };
});

import { MakePageDoor } from "./make-page-door";
import { MakePageSheet } from "./make-page-sheet";
import { SourceChangedNote } from "./source-changed-note";
import { MAKE_PAGE_CATALOGS } from "./copy";

let host: HTMLDivElement;
let root: Root;

const mount = (ui: ReactNode) => {
  act(() => {
    root.render(ui);
  });
};
const click = (el: Element) =>
  act(() => {
    (el as HTMLElement).click();
  });
const controls = () =>
  [...host.querySelectorAll("button, input, a[role=button]")] as HTMLElement[];
const filled = () => controls().filter((c) => c.dataset.color === "primary");
const byText = (text: string) =>
  controls().find((c) => c.textContent?.trim() === text)!;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  h.sent = [];
  h.fail = false;
  h.answer = { pageId: PAGE, outcome: "created" };
  h.source = { isError: false, data: undefined };
  h.refetched = 0;
  h.toasts = [];
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function Opened() {
  const [open] = useState(true);
  return (
    <MakePageSheet
      isOpen={open}
      onClose={() => {}}
      documentId={DOC}
      title="Launch plan"
    />
  );
}

describe("the door", () => {
  it("is one quiet button; the sheet opens on a press", () => {
    mount(<MakePageDoor documentId={DOC} title="Launch plan" />);
    expect(controls()).toHaveLength(1);
    expect(filled()).toHaveLength(0);
    expect(host.querySelector("[role=dialog]")).toBeNull();
    click(controls()[0]!);
    expect(host.querySelector("[role=dialog]")).not.toBeNull();
  });
});

describe("the sheet", () => {
  it("choose: 5 controls, ONE filled", () => {
    mount(<Opened />);
    expect(controls()).toHaveLength(5);
    expect(host.querySelectorAll("input[type=radio]")).toHaveLength(3);
    expect(filled().map((c) => c.textContent)).toEqual(["Make it"]);
  });

  it("Make it sends the chosen look for this document, then shows the made state", () => {
    mount(<Opened />);
    click(host.querySelector("input[value=slides]")!);
    click(byText("Make it"));
    expect(h.sent).toEqual([{ documentId: DOC, look: "slides" }]);
    // made: 2 controls, ONE filled, the door is the made page's route
    expect(controls()).toHaveLength(2);
    expect(filled()).toHaveLength(1);
    expect(filled()[0]!.getAttribute("href")).toBe(`/open/document/${PAGE}`);
    expect(host.textContent).toContain("Made from Launch plan.");
    expect(byText("Back to the document")).toBeTruthy();
  });

  it("a regenerate says the earlier version is kept", () => {
    h.answer = { pageId: PAGE, outcome: "regenerated" };
    mount(<Opened />);
    click(byText("Make it"));
    expect(host.textContent).toContain("earlier version is kept");
  });

  it("a failure is said and Make it stays to try again", () => {
    h.fail = true;
    mount(<Opened />);
    click(byText("Make it"));
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "couldn’t be made"
    );
    expect(filled().map((c) => c.textContent)).toEqual(["Make it"]);
  });
});

describe("the note on a made page", () => {
  const made = (over: Record<string, unknown> = {}) => ({
    isError: false,
    data: {
      madeFrom: { documentId: DOC, revision: 2, look: "slides" },
      source: { id: DOC, title: "Launch plan", revision: 2 },
      changed: false,
      ...over,
    },
  });

  it("says nothing for a page that was not made from a document", () => {
    h.source = { isError: false, data: { madeFrom: null } };
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toBe("");
  });

  it("says nothing while it reads", () => {
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toBe("");
  });

  it("names the source with a door and no Regenerate while it is current", () => {
    h.source = made();
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(
      host.querySelector(`a[href="/open/document/${DOC}"]`)?.textContent
    ).toBe("Launch plan");
    expect(host.textContent).not.toContain("Regenerate");
  });

  it("offers Regenerate only when the source moved, and regenerates that source in that look", () => {
    h.source = made({
      changed: true,
      source: { id: DOC, title: "Launch plan", revision: 5 },
    });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("changed since this page was made");
    click(byText("Regenerate"));
    expect(h.sent).toEqual([{ documentId: DOC, look: "slides" }]);
    expect(h.toasts).toHaveLength(1);
  });

  it("a source you cannot open is said, with no Regenerate", () => {
    h.source = made({ source: null, changed: false });
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.textContent).toContain("a document you can’t open");
    expect(host.textContent).not.toContain("Regenerate");
  });

  it("a failed read says so, with Try again", () => {
    h.source = { isError: true, data: undefined };
    mount(<SourceChangedNote pageId={PAGE} />);
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Couldn’t check"
    );
    click(byText("Try again"));
    expect(h.refetched).toBe(1);
  });
});

describe("words", () => {
  it("the French catalog holds every English key and parses", () => {
    expect(catalogProblems(MAKE_PAGE_CATALOGS)).toEqual([]);
  });
});
