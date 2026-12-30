// @vitest-environment jsdom
/**
 * A document's ⋯ menu, tRPC and the toast bar stubbed: Delete asks the pod
 * once; its answer is drawn (deleted with Undo, sent for review with a door,
 * a refusal in the console's own words, never the pod's agent sentence); Undo
 * restores that document. Not covered: the look, the menu's opening.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";

type Options = {
  onSuccess?: (answer: unknown) => void;
  onError?: (err: unknown) => void;
};
type Toast = {
  title: string;
  description?: string;
  endContent?: ReactElement;
};
const h = vi.hoisted(() => ({
  calls: [] as Array<{ door: string; input: unknown }>,
  options: {} as Record<string, unknown>,
  toasts: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => {
  const door = (name: string) => ({
    useMutation: (options: unknown) => {
      h.options[name] = options;
      return {
        isPending: false,
        mutate: (input: unknown) => h.calls.push({ door: name, input }),
      };
    },
  });
  const read = { invalidate: async () => undefined };
  return {
    trpc: {
      documents: { delete: door("delete"), restore: door("restore") },
      useUtils: () => ({
        documents: { get: read, list: read },
        proposals: read,
      }),
    },
  };
});
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  const Press = ({
    children,
    onPress,
  }: {
    children?: ReactNode;
    onPress?: () => void;
  }) => <button onClick={onPress}>{children}</button>;
  return {
    ...real,
    addToast: (toast: unknown) => {
      h.toasts.push(toast);
      return "toast";
    },
    closeToast: () => undefined,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Press,
    Button: Press,
  };
});

import { DocumentMoreMenu } from "./document-more-menu";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let roots: Root[] = [];
function mount(el: ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    const root = createRoot(host);
    roots.push(root);
    root.render(el);
  });
}
function press(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (b) => b.textContent === label
  );
  expect(button, label).toBeDefined();
  act(() => button!.click());
}
const answerOf = (door: string) => h.options[door] as Options;
const toasts = () => h.toasts as Toast[];

beforeEach(() => {
  setAmbientCatalogLocale("en");
  h.calls = [];
  h.options = {};
  h.toasts = [];
});
afterEach(() => {
  act(() => roots.forEach((r) => r.unmount()));
  roots = [];
  document.body.innerHTML = "";
});

describe("DocumentMoreMenu", () => {
  it("deletes, then Undo restores the same document", () => {
    mount(<DocumentMoreMenu documentId="d1" />);
    press("Delete");
    expect(h.calls).toEqual([{ door: "delete", input: { documentId: "d1" } }]);
    act(() => answerOf("delete").onSuccess?.({ status: "deleted" }));
    expect(toasts()[0]!.title).toBe("Document deleted");

    mount(toasts()[0]!.endContent!);
    press("Undo");
    expect(h.calls[1]).toEqual({
      door: "restore",
      input: { documentId: "d1" },
    });
    act(() => answerOf("restore").onSuccess?.({ restored: true }));
    expect(toasts()[1]!.title).toBe("Document restored");
  });

  it("one that needs a yes says it was sent, never that it is deleted", () => {
    mount(<DocumentMoreMenu documentId="d1" />);
    press("Delete");
    act(() =>
      answerOf("delete").onSuccess?.({ status: "proposed", proposalId: "p1" })
    );
    expect(toasts().map((t) => t.title)).toEqual(["Sent for review"]);
  });

  it("a refusal says what to do instead, in the console's words", () => {
    mount(<DocumentMoreMenu documentId="d1" />);
    press("Delete");
    act(() =>
      answerOf("delete").onError?.({
        message: "This is the body of the record (synap_delete_entity).",
        data: { code: "CONFLICT", reasonCode: "body_of_entity" },
      })
    );
    expect(toasts()[0]!.title).toBe("The document couldn’t be deleted.");
    expect(toasts()[0]!.description).toContain("Delete the record instead");
  });
});
