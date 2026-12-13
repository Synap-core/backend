// @vitest-environment jsdom
/**
 * The picker shell (`picker.tsx`, `model.ts`), on its own, with the words and
 * rows a caller would bring: the rows are pressed buttons in a named group,
 * a list caps its rows behind "Show all" (a search or a selection past the cap
 * opens them), the search field appears only above its threshold, the phone's
 * two steps move focus (to the back button, then back to the selected row),
 * and the footer holds a quiet Cancel and at most ONE filled act. The Home
 * picker's own behaviour is `scope-home/scope-home.test.tsx`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  act,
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
  const Modal = (props: {
    isOpen?: boolean;
    children?: ReactNode;
    closeButton?: ReactNode;
  }) =>
    props.isOpen ? (
      <div role="dialog">
        {props.closeButton}
        {props.children}
      </div>
    ) : null;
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
import { capRows, phoneStepOf, showsSearch } from "./model";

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
        showBack={selected !== null}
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

describe("rows: pressed buttons in a named group, never a listbox", () => {
  it("each row is a button whose pressed state is the selection", () => {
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
    expect(out).toContain('role="group"');
    expect(out).toContain('aria-label="Choices"');
    expect(count(out, /<button type="button" aria-pressed="true"/g)).toBe(1);
    expect(count(out, /<button type="button" aria-pressed="false"/g)).toBe(1);
    expect(out).toContain("Suggested");
    expect(out).not.toContain('role="listbox"');
    expect(out).not.toContain('role="option"');
  });
  it("a group title is a heading", () => {
    expect(html(<PickerGroupTitle>New</PickerGroupTitle>)).toMatch(
      /^<h3[^>]*>New<\/h3>$/
    );
  });
});

describe("the phone's two steps: the list and the preview take turns, focus follows", () => {
  it("nothing selected: the list shows; a selection starts on the preview", () => {
    expect(phoneStepOf(null, null)).toBe("list");
    expect(phoneStepOf(null, "a")).toBe("preview");
    expect(phoneStepOf("list", "a")).toBe("list");
  });
  it("pressing a row moves focus to the back button; back returns it to the row", () => {
    const el = mount(<Harness />);
    act(() => rowButton(el, "Row b").click());
    const back = rowButton(el, "Back to the list");
    expect(document.activeElement).toBe(back);
    // The list pane is hidden on a phone while the preview shows.
    expect(
      el.querySelector('[role="group"]')?.parentElement?.className
    ).toContain("hidden md:flex");
    act(() => back.click());
    expect(document.activeElement).toBe(rowButton(el, "Row b"));
    expect(rowButton(el, "Row b").getAttribute("aria-pressed")).toBe("true");
  });
  it("no back button while nothing is selected", () => {
    const el = mount(<Harness />);
    expect(el.textContent).not.toContain("Back to the list");
  });
});

describe("the footer: a quiet Cancel and at most ONE filled act", () => {
  const steps = (phoneStep: "list" | "preview"): PickerSteps => ({
    phoneStep,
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
  it("Cancel is never filled; the act is the one filled button", () => {
    const out = footer("preview", filled, "Why it does this");
    expect(count(out, /data-color="primary"/g)).toBe(1);
    expect(out).toMatch(/data-color="default"[^>]*>Cancel</);
    expect(out).toContain("Why it does this");
  });
  it("no act, nothing filled", () => {
    expect(count(footer("preview", null), /data-color="primary"/g)).toBe(0);
  });
  it("on a phone's list step the act's footer waits for the preview", () => {
    expect(footer("list", filled)).toContain('class="hidden md:flex');
    expect(footer("preview", filled)).not.toContain("hidden md:flex");
    // With no act the footer's Cancel stays reachable on the list step.
    expect(footer("list", null)).not.toContain("hidden md:flex");
  });
});

describe("the dialog: named close, content only while open", () => {
  it("open: the close button is named and the content mounts", () => {
    const out = html(
      <PickerModal isOpen onClose={() => {}} closeLabel="Close the picker">
        <p>Inside</p>
      </PickerModal>
    );
    expect(out).toContain('role="dialog"');
    expect(out).toContain('aria-label="Close the picker"');
    expect(out).toContain("Inside");
  });
  it("closed: nothing is drawn", () => {
    const out = html(
      <PickerModal isOpen={false} onClose={() => {}} closeLabel="Close">
        <p>Inside</p>
      </PickerModal>
    );
    expect(out).toBe("");
  });
});
