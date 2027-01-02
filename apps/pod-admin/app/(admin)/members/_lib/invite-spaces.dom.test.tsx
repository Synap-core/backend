// @vitest-environment jsdom
/**
 * "Invite to the team": one invitation with the ticked spaces and their rights.
 * The spaces open to the pod come ticked and stay so; the closed ones start
 * unticked and are named as staying closed. tRPC, the dialog's shell and the
 * drop-down are stubbed. Not covered: the look (the shot test beside it).
 */
import {
  act,
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  spaces: { data: undefined as unknown, isError: false },
  sent: [] as unknown[],
}));

vi.mock("../../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({
      workspaces: { listInvites: { invalidate: () => Promise.resolve() } },
    }),
    workspaces: {
      podInviteSpaces: {
        useQuery: () => ({ ...h.spaces, error: null, refetch: async () => 0 }),
      },
      createInvite: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            h.sent.push(input);
            return { token: "tok1", emailSent: true, emailIssue: null };
          },
        }),
      },
    },
  },
}));
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Pass = ({ children }: { children?: ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ...real,
    Modal: Pass,
    ModalContent: Pass,
    ModalHeader: Pass,
    ModalBody: Pass,
    ModalFooter: Pass,
    Input: (p: { value: string; onValueChange: (v: string) => void }) => (
      <input
        type="email"
        value={p.value}
        onChange={(e) => p.onValueChange(e.target.value)}
      />
    ),
    Checkbox: (p: {
      children?: ReactNode;
      isSelected: boolean;
      isReadOnly?: boolean;
      onValueChange: (on: boolean) => void;
    }) => (
      <label>
        <input
          type="checkbox"
          checked={p.isSelected}
          data-fixed={p.isReadOnly ? "yes" : "no"}
          onChange={() => p.onValueChange(!p.isSelected)}
        />
        {p.children}
      </label>
    ),
    SelectItem: () => null,
    Select: (p: {
      "aria-label": string;
      selectedKeys: string[];
      children: ReactNode;
      onSelectionChange: (keys: Set<string>) => void;
    }) => (
      <select
        aria-label={p["aria-label"]}
        value={p.selectedKeys[0]}
        onChange={(e) => p.onSelectionChange(new Set([e.target.value]))}
      >
        {Children.map(p.children, (item) =>
          isValidElement<{ children: ReactNode }>(item) ? (
            <option value={String(item.key)}>{item.props.children}</option>
          ) : null
        )}
      </select>
    ),
    Button: (p: {
      children?: ReactNode;
      onPress?: () => void;
      isDisabled?: boolean;
    }) => (
      <button type="button" disabled={p.isDisabled} onClick={p.onPress}>
        {p.children}
      </button>
    ),
  };
});

import { AddPeopleModal } from "./add-people-modal";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const space = (id: string, name: string, openToPod: boolean) => ({
  id,
  name,
  description: `About ${name}`,
  openToPod,
});
const SPACES = [
  space("s1", "Clients", false),
  space("s2", "Money", false),
  space("s3", "Sites", true),
];

let root: Root;
let host: HTMLDivElement;

async function draw(el: ReactElement) {
  await act(async () => root.render(el));
}
const box = (name: string) =>
  [...host.querySelectorAll("label")]
    .find((l) => l.textContent?.startsWith(name))!
    .querySelector("input")!;
const right = (name: string) =>
  host.querySelector<HTMLSelectElement>(
    `select[aria-label="Right in ${name}"]`
  );
const inviteButton = () =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === "Invite")!;
const said = () => host.textContent ?? "";

async function type(el: HTMLInputElement | HTMLSelectElement, value: string) {
  const select = el instanceof HTMLSelectElement;
  const proto = select
    ? HTMLSelectElement.prototype
    : HTMLInputElement.prototype;
  await act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event(select ? "change" : "input", { bubbles: true }));
  });
}
const email = () =>
  type(
    host.querySelector<HTMLInputElement>("input[type=email]")!,
    "paul@example.test"
  );

beforeEach(() => {
  h.spaces = { data: SPACES, isError: false };
  h.sent = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const modal = (props: Partial<Parameters<typeof AddPeopleModal>[0]> = {}) => (
  <AddPeopleModal isOpen onClose={() => undefined} {...props} />
);

describe("the spaces of one invitation", () => {
  it("open ones come ticked, closed ones do not and are named", async () => {
    await draw(modal());
    expect(["Clients", "Money", "Sites"].map((n) => box(n).checked)).toEqual([
      false,
      false,
      true,
    ]);
    expect(said()).toContain("These stay closed: Clients, Money.");
    expect(said()).toContain("About Money");
    expect(right("Money")).toBeNull();
    expect(right("Sites")!.value).toBe("editor");
  });

  it("sends one invitation: the ticked spaces, each with its right", async () => {
    await draw(modal());
    await email();
    await act(async () => box("Money").click());
    await type(right("Money")!, "viewer");
    expect(said()).toContain("This one stays closed: Clients.");
    await act(async () => inviteButton().click());
    expect(h.sent).toEqual([
      {
        type: "pod",
        email: "paul@example.test",
        spaces: [
          { id: "s2", role: "viewer" },
          { id: "s3", role: "editor" },
        ],
      },
    ]);
    expect(said()).toContain("/invite/tok1");
  });

  it("an open space cannot be unticked: it can be given to view only", async () => {
    await draw(modal());
    await email();
    expect(said()).toContain("Open to the whole pod");
    expect(box("Sites").dataset.fixed).toBe("yes");
    await act(async () => box("Sites").click());
    await type(right("Sites")!, "viewer");
    await act(async () => inviteButton().click());
    expect(h.sent).toMatchObject([{ spaces: [{ id: "s3", role: "viewer" }] }]);
  });

  it("nothing ticked: says to pick one, and does not send", async () => {
    h.spaces = { data: SPACES.slice(0, 2), isError: false };
    await draw(modal());
    await email();
    expect(said()).toContain("Pick at least one space.");
    expect(inviteButton().disabled).toBe(true);
    for (const name of ["Clients", "Money"])
      await act(async () => box(name).click());
    expect(said()).toContain("Access to every space in this list.");
    expect(inviteButton().disabled).toBe(false);
  });

  it("opened from a space's people, that space is ticked", async () => {
    await draw(modal({ spaceId: "s2" }));
    expect(box("Money").checked).toBe(true);
    expect(box("Clients").checked).toBe(false);
  });

  it("opened from a space they may not give: says so, sends nothing", async () => {
    await draw(modal({ spaceId: "s9", spaceName: "Board" }));
    await email();
    expect(said()).toContain("You can’t give access to Board.");
    expect(host.querySelector("input[type=checkbox]")).toBeNull();
    expect(inviteButton().disabled).toBe(true);
    await act(async () => inviteButton().click());
    expect(h.sent).toEqual([]);
  });

  it("opened from a person's page, their spaces are not offered", async () => {
    await draw(modal({ email: "a@b.test", excludeSpaceIds: ["s1", "s3"] }));
    expect(said()).not.toContain("Clients");
    expect(said()).not.toContain("Sites");
    expect(box("Money").checked).toBe(false);
  });

  it("no space on the pod yet: the person can still be let in", async () => {
    h.spaces = { data: [], isError: false };
    await draw(modal());
    await email();
    expect(said()).toContain("There is no space to offer yet.");
    await act(async () => inviteButton().click());
    expect(h.sent).toMatchObject([{ spaces: [] }]);
  });

  it("already in every space: nothing to send", async () => {
    await draw(
      modal({ email: "a@b.test", excludeSpaceIds: ["s1", "s2", "s3"] })
    );
    expect(said()).toContain("already in every space");
    expect(inviteButton().disabled).toBe(true);
  });

  it("the list could not be read: says so, sends nothing", async () => {
    h.spaces = { data: undefined, isError: true };
    await draw(modal());
    await email();
    expect(said()).toContain("Couldn’t read the spaces.");
    expect(inviteButton().disabled).toBe(true);
  });
});
