// @vitest-environment jsdom
/**
 * A Home its reader cannot open (review of backend#2477): the page says one is
 * set, never "no Home", and a choice that would replace it is ASKED first.
 * The picker is mounted and pressed for real over a fake tRPC; HeroUI's
 * Button and Modal are drawn plain so a press is a click.
 *   - the page: the sentence and its act, no invitation, no id or title
 *   - Set as Home writes NOTHING until the question is confirmed, then once
 *   - Cancel writes nothing
 *   - with no Home at all, the same press writes at once (the control)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const SPACE = "22222222-2222-4222-8222-222222222222";
const GOAL = "33333333-3333-4333-8333-333333333333";
const VIEW = "55555555-5555-4555-8555-555555555555";

const h = vi.hoisted(() => ({
  look: null as unknown,
  attached: [] as unknown[],
}));

vi.mock("../../../lib/trpc", () => {
  const query = (get: () => unknown) => ({
    useQuery: () => ({
      data: get(),
      isLoading: false,
      isError: false,
      error: null,
      refetch: async () => {},
    }),
  });
  const mutation = {
    useMutation: () => ({
      isPending: false,
      mutateAsync: async (input: unknown) => {
        h.attached.push(input);
        return { status: "attached" };
      },
    }),
  };
  const invalidate = { invalidate: async () => {} };
  return {
    trpc: {
      useUtils: () => ({
        profiles: { getEffectiveRenderers: invalidate },
        surfaces: { forObject: invalidate },
        client: {},
      }),
      renderers: {
        status: query(() => ({ bundle: null, defaults: {}, installed: [] })),
      },
      profiles: {
        getEffectiveRenderers: query(() => ({
          attached: { "entity-detail": h.look, "entity-card": null },
        })),
      },
      workspaces: {
        list: query(() => [{ id: SPACE, name: "Brand", role: "editor" }]),
      },
      views: {
        adminList: query(() => ({
          items: [{ id: VIEW, name: "Cockpit", type: "bento" }],
          total: 1,
        })),
        get: query(() => undefined),
      },
      documents: {
        list: query(() => ({ documents: [] })),
        get: query(() => null),
      },
      surfaces: { attach: mutation, create: mutation },
      widgetDefinitions: { get: query(() => null) },
    },
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: {
    children?: ReactNode;
    onPress?: () => unknown;
    isDisabled?: boolean;
  }) => (
    <button
      type="button"
      disabled={props.isDisabled || undefined}
      onClick={() => void props.onPress?.()}
    >
      {props.children}
    </button>
  );
  const Box = (props: { children?: ReactNode }) => <div>{props.children}</div>;
  const Modal = (props: { isOpen?: boolean; children?: ReactNode }) =>
    props.isOpen ? <div role="dialog">{props.children}</div> : null;
  return {
    ...real,
    Button,
    Modal,
    ModalContent: Box,
    ModalHeader: Box,
    ModalBody: Box,
    ModalFooter: Box,
    addToast: () => "",
  };
});

import { en } from "./copy";
import { viewKey } from "./model";
import {
  HomePicker,
  ScopeHome,
  useHomeControl,
  type HomeScope,
} from "./scope-home";

const goal: HomeScope = {
  of: "track",
  id: GOAL,
  name: "Landing page",
  workspaceId: SPACE,
};

function Page({ picking }: { picking: boolean }) {
  const control = { ...useHomeControl(goal), picking };
  return (
    <>
      <ScopeHome scope={goal} control={control} />
      <HomePicker scope={goal} control={control} initialKey={viewKey(VIEW)} />
    </>
  );
}

let root: Root | null = null;
let host: HTMLElement;
const show = (picking: boolean) => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Page picking={picking} />));
};
const press = async (label: string) => {
  const button = [...host.querySelectorAll("button")].filter(
    (b) => b.textContent === label
  );
  expect(button, label).not.toHaveLength(0);
  await act(async () => {
    button.at(-1)!.click();
    await new Promise((r) => setTimeout(r, 0));
  });
};

beforeEach(() => {
  h.look = { surface: null, body: "hidden", hidden: true };
  h.attached.length = 0;
});
afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("a Home its reader cannot open", () => {
  it("is said on the page, never shown as no Home", () => {
    show(false);
    expect(host.textContent).toContain("This goal has a Home you can’t open");
    expect(host.textContent).toContain(en["home.undrawable.choose"]);
    expect(host.textContent).not.toContain(en["home.invite.choose"]);
  });

  it("is replaced only once the person says so", async () => {
    show(true);
    await press(en["home.pick.set"]);
    expect(h.attached).toEqual([]);
    expect(host.textContent).toContain(en["home.hidden.replace.title"]);
    await press(en["home.hidden.replace.confirm"]);
    expect(h.attached).toEqual([
      expect.objectContaining({
        anchor: { kind: "track", id: GOAL },
        surface: { type: "view", id: VIEW },
        slot: "detail",
      }),
    ]);
    expect(host.textContent).not.toContain(en["home.hidden.replace.title"]);
  });

  it("Cancel keeps it", async () => {
    show(true);
    await press(en["home.pick.set"]);
    await press(en["home.pick.cancel"]);
    expect(h.attached).toEqual([]);
    expect(host.textContent).not.toContain(en["home.hidden.replace.title"]);
  });

  it("with no Home at all, the same press writes at once", async () => {
    h.look = null;
    show(true);
    await press(en["home.pick.set"]);
    expect(h.attached).toHaveLength(1);
  });
});
