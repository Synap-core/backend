// @vitest-environment jsdom
/**
 * The picker shell (`picker.tsx`, `model.ts`), on its own, with the words and
 * rows a caller would bring: the rows are radios in ONE named radio group
 * (one Tab stop, the arrow keys move and select, the selected row checked),
 * a list caps its rows behind "Show all" (a search or a selection past the cap
 * opens them), the search field appears only above its threshold, the phone's
 * two steps move focus (to the back button, then back to the selected row),
 * and the footer holds a quiet Cancel and at most ONE filled act. The Home
 * picker's own behaviour is `scope-home/scope-home.test.tsx`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cloneElement,
  isValidElement,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

/* Plain elements for HeroUI: a button that presses and takes a ref. */
vi.mock("@heroui/react", () => {
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => void;
    color?: string;
    className?: string;
    "aria-label"?: string;
    ref?: Ref<HTMLButtonElement>;
  }) => (
    <button
      type="button"
      ref={props.ref}
      aria-label={props["aria-label"]}
      className={props.className}
      data-color={props.color ?? "default"}
      onClick={props.onPress}
    >
      {props.children}
    </button>
  );
  /*
   * The dialog as HeroUI 2.2.29 draws its close button (`@heroui/modal`
   * ModalContent): unless `hideCloseButton`, it clones the `closeButton` it
   * was given with its own `aria-label="Close"`, or draws a default one. It
   * draws its children even while closed, so the shell (not this mock) has to
   * keep a closed picker empty.
   */
  const Modal = (props: {
    isOpen?: boolean;
    children?: ReactNode;
    closeButton?: ReactNode;
    hideCloseButton?: boolean;
  }) => (
    <div role="dialog" data-open={props.isOpen ? "true" : "false"}>
      {!props.hideCloseButton &&
        (isValidElement<{ "aria-label"?: string }>(props.closeButton) ? (
          cloneElement(props.closeButton, { "aria-label": "Close" })
        ) : (
          <button type="button" aria-label="Close" />
        ))}
      {props.children}
    </div>
  );
  const Box = (props: { children?: ReactNode }) => <div>{props.children}</div>;
  const ModalFooter = (props: { children?: ReactNode; className?: string }) => (
    <footer className={props.className}>{props.children}</footer>
  );
  const Input = (props: { "aria-label"?: string }) => (
    <input type="search" aria-label={props["aria-label"]} />
  );
  return {
    Button,
    Modal,
    ModalContent: Box,
    ModalHeader: Box,
    ModalBody: Box,
    ModalFooter,
    Input,
  };
});

import {
  PickerFooter,
  PickerGroupTitle,
  PickerList,
  PickerModal,
  PickerPanes,
  PickerRow,
  PickerSearch,
  usePickerSteps,
  type PickerSteps,
} from "./picker";
import { capRows, nextRadioIndex, phoneStepOf, showsSearch } from "./model";

const html = (el: ReactElement) => renderToStaticMarkup(el);
const count = (out: string, re: RegExp) => (out.match(re) ?? []).length;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});
function mount(el: ReactElement): HTMLElement {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(el));
  return host;
}

/** A caller's picker: three rows, a preview, a footer, over the shell. */
function Harness({ initial = null }: { initial?: string | null }) {
  const [selected, setSelected] = useState<string | null>(initial);
  const steps = usePickerSteps(selected);
  const keys = ["a", "b", "c"];
  return (
    <>
      <PickerPanes
        steps={steps}
        backLabel="Back to the list"
        list={
          <PickerList label="Choices">
            <PickerGroupTitle>Group</PickerGroupTitle>
            {keys.map((key) => (
              <PickerRow
                key={key}
                selected={selected === key}
                rowRef={steps.rowRef(key)}
                onPress={() => {
                  setSelected(key);
                  steps.toPreview();
                }}
                icon={null}
                name={`Row ${key}`}
                meta="meta"
              />
            ))}
          </PickerList>
        }
        preview={<p>Preview of {selected ?? "nothing"}</p>}
      />
      <PickerFooter
        steps={steps}
        why={null}
        cancelLabel="Cancel"
        onCancel={() => {}}
        act={selected ? <button data-color="primary">Use it</button> : null}
      />
    </>
  );
}

const rowButton = (el: HTMLElement, name: string) =>
  [...el.querySelectorAll("button")].find((b) =>
    b.textContent?.includes(name)
  )!;

describe("capRows: a list shows its first rows, the rest behind Show all", () => {
  const items = Array.from({ length: 6 }, (_, i) => `Item ${i}`);
  const opts = { query: "", expanded: false, cap: 4, text: (s: string) => s };
  it("caps at `cap` and counts what is hidden", () => {
    expect(capRows(items, opts)).toEqual({
      rows: items.slice(0, 4),
      hidden: 2,
    });
  });
  it("shows every row once expanded", () => {
    expect(capRows(items, { ...opts, expanded: true })).toEqual({
      rows: items,
      hidden: 0,
    });
  });
  it("a search shows every row it matched, matched by the caller's text", () => {
    expect(capRows(items, { ...opts, query: " item 5 " })).toEqual({
      rows: ["Item 5"],
      hidden: 0,
    });
    expect(
      capRows(items, { ...opts, query: "x", text: (s) => `${s} x` }).rows
    ).toHaveLength(6);
  });
  it("a selected row past the cap opens the list; one inside it does not", () => {
    expect(capRows(items, { ...opts, selectedIndex: 4 }).hidden).toBe(0);
    expect(capRows(items, { ...opts, selectedIndex: 3 }).hidden).toBe(2);
    expect(capRows(items, { ...opts, selectedIndex: -1 }).hidden).toBe(2);
  });
});

describe("showsSearch: the field appears above its threshold, and stays while searching", () => {
  it("not at the threshold, from one row above it", () => {
    expect(showsSearch({ search: "", total: 6, min: 6 })).toBe(false);
    expect(showsSearch({ search: "", total: 7, min: 6 })).toBe(true);
  });
  it("a search in progress keeps its field, whatever it finds", () => {
    expect(showsSearch({ search: "zz", total: 0, min: 6 })).toBe(true);
  });
  it("draws one named search field", () => {
    const out = html(
      <PickerSearch label="Search views" value="" onValueChange={() => {}} />
    );
    expect(out).toContain('aria-label="Search views"');
    expect(count(out, /<input/g)).toBe(1);
  });
});

describe("rows: radios in ONE named radio group, never a listbox", () => {
  it("each row is a radio whose checked state is the selection, the selected one marked", () => {
    const out = html(
      <PickerList label="Choices">
        <PickerRow
          selected
          icon={null}
          name="One"
          meta="m"
          tag="Suggested"
          onPress={() => {}}
        />
        <PickerRow
          selected={false}
          icon={null}
          name="Two"
          meta="m"
          onPress={() => {}}
        />
      </PickerList>
    );
    expect(out).toContain('role="radiogroup"');
    expect(out).toContain('aria-label="Choices"');
    expect(count(out, /role="radio" aria-checked="true"/g)).toBe(1);
    expect(count(out, /role="radio" aria-checked="false"/g)).toBe(1);
    // A check mark, not only a tint, on the selected row alone.
    expect(count(out, /data-picker-check/g)).toBe(1);
    expect(out).toContain("Suggested");
    expect(out).not.toContain('role="listbox"');
    expect(out).not.toContain('role="option"');
  });
  it("a row carries several marks in order (Suggested then Current), blanks dropped", () => {
    const out = html(
      <PickerRow
        selected={false}
        icon={null}
        name="One"
        meta="m"
        tags={["Suggested", "", "Current"]}
        onPress={() => {}}
      />
    );
    const marks = [
      ...out.matchAll(/<span class="text-tiny text-primary">([^<]*)<\/span>/g),
    ].map((m) => m[1]);
    expect(marks).toEqual(["Suggested", "Current"]);
  });
  it("a group title is a heading", () => {
    expect(html(<PickerGroupTitle>New</PickerGroupTitle>)).toMatch(
      /^<h3[^>]*>New<\/h3>$/
    );
  });
});

describe("the keyboard: ONE Tab stop for the rows, the arrows move and select", () => {
  const radios = (el: HTMLElement) => [
    ...el.querySelectorAll<HTMLElement>('[role="radio"]'),
  ];
  const press = (target: HTMLElement, key: string) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
      );
    });

  it("nothing selected: the first row is the group's one Tab stop", () => {
    const el = mount(<Harness />);
    expect(radios(el).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
  });

  it("the selected row is the Tab stop; Down selects the next, Up wraps, End the last", () => {
    const el = mount(<Harness initial="a" />);
    expect(radios(el).map((r) => r.tabIndex)).toEqual([0, -1, -1]);
    press(radios(el)[0]!, "ArrowDown");
    expect(radios(el)[1]!.getAttribute("aria-checked")).toBe("true");
    expect(radios(el).map((r) => r.tabIndex)).toEqual([-1, 0, -1]);
    press(radios(el)[1]!, "End");
    expect(radios(el)[2]!.getAttribute("aria-checked")).toBe("true");
    press(radios(el)[2]!, "ArrowDown");
    expect(radios(el)[0]!.getAttribute("aria-checked")).toBe("true");
    press(radios(el)[0]!, "ArrowUp");
    expect(radios(el)[2]!.getAttribute("aria-checked")).toBe("true");
    expect(radios(el).filter((r) => r.tabIndex === 0)).toHaveLength(1);
  });

  it("where each key goes (pure)", () => {
    expect(nextRadioIndex("ArrowDown", 2, 3)).toBe(0);
    expect(nextRadioIndex("ArrowRight", 0, 3)).toBe(1);
    expect(nextRadioIndex("ArrowUp", 0, 3)).toBe(2);
    expect(nextRadioIndex("ArrowLeft", 1, 3)).toBe(0);
    expect(nextRadioIndex("Home", 2, 3)).toBe(0);
    expect(nextRadioIndex("End", 0, 3)).toBe(2);
    expect(nextRadioIndex("Tab", 0, 3)).toBeNull();
    expect(nextRadioIndex("ArrowDown", 0, 0)).toBeNull();
  });
});

describe("the phone's two steps: the list and the preview take turns, focus follows", () => {
  it("nothing selected: the list shows; a selection starts on the preview", () => {
    expect(phoneStepOf(null, null)).toBe("list");
    expect(phoneStepOf(null, "a")).toBe("preview");
    expect(phoneStepOf("list", "a")).toBe("list");
  });
  it("nothing selected: the list, whatever step was asked (no preview to show)", () => {
    expect(phoneStepOf("preview", null)).toBe("list");
  });
  it("pressing a row moves focus to the back button; back returns it to the row", () => {
    const el = mount(<Harness />);
    act(() => rowButton(el, "Row b").click());
    const back = rowButton(el, "Back to the list");
    expect(document.activeElement).toBe(back);
    // The list pane is hidden on a phone while the preview shows.
    expect(
      el.querySelector('[role="radiogroup"]')?.parentElement?.className
    ).toContain("hidden md:flex");
    act(() => back.click());
    expect(document.activeElement).toBe(rowButton(el, "Row b"));
    expect(rowButton(el, "Row b").getAttribute("aria-checked")).toBe("true");
  });
  it("no back button while nothing is selected", () => {
    const el = mount(<Harness />);
    expect(el.textContent).not.toContain("Back to the list");
  });
});

/*
 * The shell gives the act ONE slot; it does not check that the act is a single
 * filled button (the caller draws it). Enforcing that is a slice-2 decision.
 */
describe("the footer: a quiet Cancel beside the caller's act", () => {
  const steps = (phoneStep: "list" | "preview"): PickerSteps => ({
    phoneStep,
    showBack: false,
    toPreview: () => {},
    toList: () => {},
    backRef: null,
    rowRef: () => () => {},
  });
  const footer = (
    phoneStep: "list" | "preview",
    act: ReactNode,
    why: string | null = null
  ) =>
    html(
      <PickerFooter
        steps={steps(phoneStep)}
        why={why}
        cancelLabel="Cancel"
        onCancel={() => {}}
        act={act}
      />
    );
  const filled = <button data-color="primary">Set</button>;
  it("Cancel is quiet (never filled), the caller's act comes after it, the why before", () => {
    const out = footer("preview", filled, "Why it does this");
    expect(out).toMatch(/data-color="default"[^>]*>Cancel</);
    expect(out.indexOf("Why it does this")).toBeLessThan(out.indexOf("Cancel"));
    expect(out.indexOf("Cancel")).toBeLessThan(out.indexOf(">Set<"));
  });
  it("with no act the footer adds none of its own: Cancel alone", () => {
    const out = footer("preview", null);
    expect(count(out, /<button/g)).toBe(1);
    expect(out).not.toContain('data-color="primary"');
  });
  it("on a phone's list step the act's footer waits for the preview", () => {
    expect(footer("list", filled)).toContain('class="hidden md:flex');
    expect(footer("preview", filled)).not.toContain("hidden md:flex");
    // With no act the footer's Cancel stays reachable on the list step.
    expect(footer("list", null)).not.toContain("hidden md:flex");
  });
});

describe("the dialog: named close, content only while open", () => {
  it("open: ONE close button, named with the caller's words, and the content mounts", () => {
    const out = html(
      <PickerModal isOpen onClose={() => {}} closeLabel="Fermer">
        <p>Inside</p>
      </PickerModal>
    );
    expect(out).toContain('role="dialog"');
    expect(count(out, /aria-label="/g)).toBe(1);
    expect(out).toContain('aria-label="Fermer"');
    expect(out).toContain("Inside");
  });
  it("the close button closes", () => {
    const onClose = vi.fn();
    const el = mount(
      <PickerModal isOpen onClose={onClose} closeLabel="Fermer">
        <p>Inside</p>
      </PickerModal>
    );
    act(() =>
      el.querySelector<HTMLButtonElement>('[aria-label="Fermer"]')!.click()
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
  it("closed: neither the content nor the close button is drawn", () => {
    const out = html(
      <PickerModal isOpen={false} onClose={() => {}} closeLabel="Fermer">
        <p>Inside</p>
      </PickerModal>
    );
    expect(out).not.toContain("Inside");
    expect(out).not.toContain("<button");
  });
});
