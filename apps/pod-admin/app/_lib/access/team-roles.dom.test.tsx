// @vitest-environment jsdom
/**
 * Roles for people (team roles) in a real DOM, tRPC stubbed and every write
 * recorded: "New role" asks what it is for and creates a role FOR PEOPLE;
 * the people's role picker gives a custom role through `grantRoles.give` and
 * a default row through the seat's own door; a role wider than the giver's
 * own is refused by the pod and the picker says why, with a door to the role.
 * A role's page lists who holds it and edits a default row's permissions
 * (Owner's is fixed); the person's pod seat shows its role and a project seat
 * is chosen, then given a role.
 * The role picker's `Select` is a native select here: HeroUI's hidden select
 * hands `setSelectedKeys` the option's value as a STRING (read as one key per
 * character), so a change on it never reaches `onSelectionChange`; a person
 * chooses through the popover, which this stand-in stands for.
 * The pod's own checks are the API's tests.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { HIDDEN_FIELDS } from "@synap-core/types/grants";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({
  answers: new Map<string, unknown>(),
  sent: [] as Array<{ path: string; input: unknown }>,
  /** A write that the pod refuses: path → the error it answers. */
  refuse: new Map<
    string,
    { message: string; data: { code: string; reasonCode?: string } }
  >(),
  params: {} as Record<string, string>,
  /** Reads that fail: path → isError, with no data. */
  failing: new Set<string>(),
  refetched: [] as string[],
  /** With `defer`, a write waits: the test settles each one, in any order. */
  defer: false,
  waiting: [] as Array<(ok: boolean) => void>,
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type Item = { key: string | null; props: { children: unknown } };
  return {
    ...real,
    SelectItem: () => null,
    Select: (props: {
      "aria-label"?: string;
      placeholder?: string;
      children: Item | Item[];
      selectedKeys?: string[];
      isDisabled?: boolean;
      onSelectionChange?: (keys: Set<string>) => void;
    }) => (
      <select
        aria-label={props["aria-label"]}
        value={props.selectedKeys?.[0] ?? ""}
        disabled={props.isDisabled}
        onChange={(e) => props.onSelectionChange?.(new Set([e.target.value]))}
      >
        <option value="">{props.placeholder ?? ""}</option>
        {([] as Item[]).concat(props.children).map((c) => (
          <option key={c.key} value={c.key ?? ""}>
            {c.props.children as string}
          </option>
        ))}
      </select>
    ),
  };
});

vi.mock("../../../lib/trpc", async () => {
  const { useState } = await import("react");
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery")
          return () => ({
            data: h.failing.has(path) ? undefined : h.answers.get(path),
            isLoading: false,
            isError: h.failing.has(path),
            isSuccess: h.answers.has(path) && !h.failing.has(path),
            error: h.failing.has(path) ? { message: "failed" } : null,
            refetch: () => void h.refetched.push(path),
          });
        if (key === "useMutation")
          return (opts?: {
            onSuccess?: (r: unknown, v: unknown) => void;
            onError?: (e: unknown, v: unknown) => void;
          }) => {
            // Its own error state, as the real mutation holds it.
            const [isError, setError] = useState(false);
            return {
              isPending: false,
              isError,
              mutate: (input: unknown) => {
                h.sent.push({ path, input });
                if (h.defer) {
                  h.waiting.push((ok) => {
                    setError(!ok);
                    if (ok) opts?.onSuccess?.({ status: "done" }, input);
                    else
                      opts?.onError?.(
                        { message: "no", data: { code: "FORBIDDEN" } },
                        input
                      );
                  });
                  return;
                }
                const refusal = h.refuse.get(path);
                setError(Boolean(refusal));
                if (refusal) opts?.onError?.(refusal, input);
                else
                  opts?.onSuccess?.(
                    {
                      status: "done",
                      id: "new",
                      // setHiddenFields: the records queued again.
                      reindex: { kinds: [], records: 0, queued: true },
                    },
                    input
                  );
              },
            };
          };
        if (key === "useUtils") return () => leaf("utils");
        if (key === "invalidate") return () => Promise.resolve();
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});
// The role's own edit goes through the presence door; the test drives it as
// the plain mutation it wraps (the proof dialog has its own tests).
vi.mock("../presence/use-sensitive-actions", async () => {
  const { trpc } = await import("../../../lib/trpc");
  return {
    useUpdateRole: (defaults?: unknown) =>
      (
        trpc as unknown as {
          grantRoles: { update: { useMutation: (o?: unknown) => unknown } };
        }
      ).grantRoles.update.useMutation(defaults),
  };
});
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: unknown; href: string }) => (
    <a href={href}>{children as never}</a>
  ),
}));
vi.mock("next/navigation", () => ({
  useParams: () => h.params,
  usePathname: () => "/permissions/roles",
  useRouter: () => ({ push() {}, replace() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

import RolesPage from "../../(admin)/permissions/roles/page";
import RolePage from "../../(admin)/permissions/roles/[id]/page";
import {
  PodSeatPicker,
  ProjectSeatPicker,
} from "../../(admin)/members/_lib/person-may-do";
import { SpaceSeatPicker } from "../../(admin)/members/_lib/person-spaces";
import { systemRolePermissions } from "@synap-core/types/grants";
import { TeamRolePicker } from "./team-role-picker";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addListener() {},
  removeListener() {},
  addEventListener() {},
  removeEventListener() {},
  dispatchEvent: () => false,
})) as unknown as typeof window.matchMedia;
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const ID = {
  owner: "a0000000-0000-4000-8000-000000000001",
  admin: "a0000000-0000-4000-8000-000000000002",
  editor: "a0000000-0000-4000-8000-000000000003",
  viewer: "a0000000-0000-4000-8000-000000000004",
  member: "a0000000-0000-4000-8000-000000000005",
  field: "b0000000-0000-4000-8000-000000000001",
  keyRole: "b0000000-0000-4000-8000-000000000002",
};
const USER = "u-1";
const SPACE = "c0000000-0000-4000-8000-000000000001";

const row = (
  id: string,
  name: string,
  extra: Record<string, unknown>
): Record<string, unknown> => ({
  id,
  name,
  description: "",
  stored: true,
  scope: "pod",
  createdBy: null,
  forPeople: false,
  systemKey: null,
  base: null,
  acts: {},
  cameFrom: null,
  grant: { permissions: ["entity.*.read"] },
  ...extra,
});
const system = (key: string, base: string) =>
  row(ID[key as keyof typeof ID], key, {
    forPeople: true,
    systemKey: key,
    base,
    cameFrom: "system",
  });

function answerRoles() {
  h.answers.set("grantRoles.list", [
    system("owner", "owner"),
    system("admin", "admin"),
    system("editor", "editor"),
    system("viewer", "viewer"),
    system("member", "viewer"),
    row(ID.field, "Field worker", {
      forPeople: true,
      base: "viewer",
      cameFrom: "person",
    }),
    row(ID.keyRole, "Sales helper", {}),
  ]);
  h.answers.set("grantRoles.holders", {
    canManage: true,
    scope: "pod",
    roles: [],
  });
  h.answers.set("access.list", { holders: [] });
}

let root: Root | null = null;
function mount(el: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(el);
  });
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
  h.answers.clear();
  h.sent.length = 0;
  h.refuse.clear();
  h.params = {};
  h.failing.clear();
  h.refetched.length = 0;
  h.defer = false;
  h.waiting.length = 0;
});

const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  ) ?? null;

/** Choose an option of the picker through its native select (what a form posts). */
function choose(id: string, label?: string) {
  const select = document.querySelector(
    label ? `select[aria-label="${label}"]` : "select"
  );
  expect(select).toBeTruthy();
  act(() => {
    const set = Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value"
    )!.set!;
    set.call(select, id);
    select!.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

// Hidden fields are switched off in the product (`HIDDEN_FIELDS`): this suite is
// about what they do once on.
HIDDEN_FIELDS.enabled = true;

describe("New role for people", () => {
  it("asks what it is for, then creates a role for people and lists the people's roles apart from the keys'", async () => {
    answerRoles();
    mount(<RolesPage />);
    // The people's roles are rows of their own: the default rows and the
    // pod's own; a key role is not among them.
    const text = document.body.textContent ?? "";
    expect(text).toContain("Field worker");
    expect(text).toContain("Sales helper");
    expect(h.sent).toEqual([]);

    await act(async () => button("New role")!.click());
    // The one question, "People" chosen first.
    expect(document.body.textContent).toContain("What is it for?");
    const people = document.querySelector<HTMLInputElement>(
      'input[type="radio"][value="people"]'
    );
    expect(people?.checked).toBe(true);
    await act(async () => button("Create role")!.click());
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.create"]);
    expect(h.sent[0]!.input).toMatchObject({
      forPeople: true,
      grant: { permissions: ["entity.*.read"] },
    });
  });

  it("a role for people reads with the areas it sets no limit on; a key role with what it lists", () => {
    answerRoles();
    mount(<RolesPage />);
    const text = document.body.textContent ?? "";
    expect(text).toContain("Field workerSees Records, Content,");
    // Records alone: the next words are the row's "No one yet".
    expect(text).toContain("Sales helperSees RecordsNo one yet");
  });

  it("creates a key role when it is for agents and keys", async () => {
    answerRoles();
    mount(<RolesPage />);
    await act(async () => button("New role")!.click());
    await act(async () =>
      document
        .querySelector<HTMLInputElement>('input[type="radio"][value="keys"]')!
        .click()
    );
    await act(async () => button("Create role")!.click());
    expect(h.sent[0]!.input).not.toHaveProperty("forPeople");
  });
});

describe("the people's role picker", () => {
  const space = { kind: "space" as const, workspaceId: SPACE };
  const picker = (over: Record<string, unknown> = {}) => (
    <TeamRolePicker
      userId={USER}
      at={space}
      placeName="Brand"
      seatRole="editor"
      teamRoleId={null}
      {...over}
    />
  );

  it("reads 'as their seat' by default and offers the roles that fit a space", () => {
    answerRoles();
    mount(picker());
    const options = [...document.querySelectorAll("select option")].map(
      (o) => o.textContent
    );
    expect(options).toContain("Editor (default)");
    expect(options).toContain("Field worker");
    // Owner is never offered; the key role is not a role for people.
    expect(options).not.toContain("Owner");
    expect(options).not.toContain("Sales helper");
    expect(document.querySelector("select")!.value).toBe(ID.editor);
  });

  it("gives a custom role to the seat through grantRoles.give", () => {
    answerRoles();
    mount(picker());
    choose(ID.field);
    expect(h.sent).toEqual([
      {
        path: "grantRoles.give",
        input: { roleId: ID.field, userId: USER, at: space },
      },
    ]);
  });

  it("gives a default row through the seat's own door", () => {
    answerRoles();
    mount(picker());
    choose(ID.viewer);
    expect(h.sent).toEqual([
      {
        path: "workspaces.updateMemberRole",
        input: { workspaceId: SPACE, userId: USER, role: "viewer" },
      },
    ]);
  });

  it("says why a role wider than the giver's own is refused, with a door to it", () => {
    answerRoles();
    h.refuse.set("grantRoles.give", {
      // Reworded on purpose: the picker reads the pod's reason code, never
      // its English sentence.
      message: "Not allowed.",
      data: { code: "FORBIDDEN", reasonCode: "ROLE_WIDER_THAN_GIVER" },
    });
    mount(picker());
    choose(ID.field);
    const alert = document.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain(
      "allows more than yours does, so you can’t give it"
    );
    expect(alert?.querySelector("a")?.getAttribute("href")).toContain(ID.field);
  });
});

const PROJECT = "d0000000-0000-4000-8000-000000000001";

describe("a refusal without the pod's reason code", () => {
  it("is not read from the English words: no wider-role alert", () => {
    answerRoles();
    h.refuse.set("grantRoles.give", {
      message: "You cannot make or give a role wider than your own: x.",
      data: { code: "FORBIDDEN" },
    });
    mount(
      <TeamRolePicker
        userId={USER}
        at={{ kind: "space", workspaceId: SPACE }}
        placeName="Brand"
        seatRole="editor"
        teamRoleId={null}
      />
    );
    choose(ID.field);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });
});

describe("a role's page: renaming", () => {
  const typeName = (value: string) => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Role name"]'
    )!;
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      input.focus();
      input.blur();
    });
    return input;
  };

  it("keeps a name that exists as typed, says so, and does not save", () => {
    answerRoles();
    h.params = { id: ID.field };
    h.answers.set("profiles.list", { profiles: [] });
    mount(<RolePage />);
    const input = typeName("Sales helper");
    expect(input.value).toBe("Sales helper");
    expect(document.body.textContent).toContain(
      "A role named Sales helper already exists."
    );
    expect(h.sent).toEqual([]);
  });
});

describe("a role's page: who holds it", () => {
  it("lists the seats that point to a custom role, each a door to the person", () => {
    answerRoles();
    h.params = { id: ID.field };
    h.answers.set("profiles.list", { profiles: [] });
    h.answers.set("grantRoles.teamRoleHolders", [
      {
        roleId: ID.field,
        userId: "u-2",
        userName: "Ada",
        at: { kind: "space", name: "Brand", workspaceId: SPACE },
        seatRole: "viewer",
      },
      {
        roleId: ID.field,
        userId: "u-3",
        userName: "Bo",
        at: { kind: "pod" },
        seatRole: "member",
      },
    ]);
    mount(<RolePage />);
    const links = [...document.querySelectorAll("a")].filter((a) =>
      a.getAttribute("href")?.includes("u-")
    );
    expect(links.map((a) => a.textContent)).toEqual(["Ada", "Bo"]);
    expect(links[0]!.getAttribute("href")).toContain("u-2");
    const text = document.body.textContent ?? "";
    expect(text).toContain("Brand");
    expect(text).toContain("the pod");
  });

  it("says no one yet for a custom role nobody holds, and lists nothing for a default row", () => {
    answerRoles();
    h.params = { id: ID.field };
    h.answers.set("profiles.list", { profiles: [] });
    h.answers.set("grantRoles.teamRoleHolders", []);
    mount(<RolePage />);
    expect(document.body.textContent).toContain("No one yet.");
    act(() => root?.unmount());
    document.body.innerHTML = "";
    h.params = { id: ID.viewer };
    mount(<RolePage />);
    expect(document.body.textContent).not.toContain("Who holds it");
  });
});

describe("a default row's permissions", () => {
  const kinds = {
    profiles: [{ slug: "task", displayName: "Task", profileKind: "kind" }],
  };
  const box = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);

  it("edits on a default row through grantRoles.update, name and description kept", async () => {
    answerRoles();
    h.params = { id: ID.editor };
    h.answers.set("profiles.list", kinds);
    mount(<RolePage />);
    // Editor's own grant is `entity.*.read`: Create is a cell it can switch
    // on. It gives more, so it waits for Save and nothing is sent before.
    await act(async () => box("Task: Create")!.click());
    expect(h.sent).toEqual([]);
    await act(async () => button("Save")!.click());
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.update"]);
    expect(h.sent[0]!.input).toMatchObject({
      id: ID.editor,
      name: "editor",
      grant: { permissions: expect.arrayContaining(["entity.task.create"]) },
    });
    // The name is fixed: no field to rename it.
    expect(document.querySelector('input[aria-label="Role name"]')).toBeNull();
  });

  it("shows an untouched Editor row no kind rows at rest, says so, and 'All kinds' reveals them", () => {
    answerRoles();
    h.answers.set(
      "grantRoles.list",
      (h.answers.get("grantRoles.list") as Array<Record<string, unknown>>).map(
        (r) =>
          r.id === ID.editor
            ? {
                ...r,
                grant: {
                  permissions: systemRolePermissions("editor"),
                },
              }
            : r
      )
    );
    h.params = { id: ID.editor };
    h.answers.set("profiles.list", kinds);
    mount(<RolePage />);
    expect(box("Task: Create")).toBeNull();
    expect(document.body.textContent).toContain("Same answer for every kind");
    act(() => button("Change for one kind…")!.click());
    expect(box("Task: Create")).toBeTruthy();
  });

  it("keeps the Owner row read-only", () => {
    answerRoles();
    h.params = { id: ID.owner };
    h.answers.set("profiles.list", kinds);
    mount(<RolePage />);
    expect(document.querySelectorAll('input[type="checkbox"]').length).toBe(0);
    expect(document.body.textContent).toContain("The Owner role is fixed");
  });

  it("lists the hidden fields with a way to show one again, and one Hide a field button", () => {
    answerRoles();
    const list = h.answers.get("grantRoles.list") as Array<
      Record<string, unknown>
    >;
    h.answers.set(
      "grantRoles.list",
      list.map((r) =>
        r.id === ID.field ? { ...r, cannotSee: ["task.value"] } : r
      )
    );
    h.params = { id: ID.field };
    h.answers.set("profiles.list", kinds);
    h.answers.set("profiles.get", {
      effectiveProperties: [{ slug: "value", uiHints: { label: "Price" } }],
    });
    mount(<RolePage />);
    expect(document.body.textContent).toContain("Price");
    expect(document.body.textContent).toContain("Task");
    expect(button("Hide a field")).not.toBeNull();
    act(() =>
      document
        .querySelector<HTMLButtonElement>('button[aria-label^="Show Price"]')!
        .click()
    );
    expect(h.sent).toContainEqual({
      path: "grantRoles.setHiddenFields",
      input: { id: ID.field, cannotSee: [] },
    });
  });

  it("gives the Owner row no Hide a field button", () => {
    answerRoles();
    h.params = { id: ID.owner };
    h.answers.set("profiles.list", kinds);
    mount(<RolePage />);
    expect(document.body.textContent).toContain("An owner sees every field.");
    expect(button("Hide a field")).toBeNull();
  });
});

describe("a custom role's page: kinds, acts, delete", () => {
  const kinds = {
    profiles: ["task", "note", "deal", "project"].map((slug) => ({
      slug,
      displayName: slug[0]!.toUpperCase() + slug.slice(1),
      profileKind: "kind",
    })),
  };
  /** The Field worker role, holding only these permissions. */
  function mountField(permissions: string[]) {
    answerRoles();
    const list = h.answers.get("grantRoles.list") as Array<
      Record<string, unknown>
    >;
    h.answers.set(
      "grantRoles.list",
      list.map((r) =>
        r.id === ID.field ? { ...r, grant: { permissions } } : r
      )
    );
    h.params = { id: ID.field };
    h.answers.set("profiles.list", kinds);
    h.answers.set("grantRoles.teamRoleHolders", []);
    mount(<RolePage />);
  }
  const box = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  const openActs = () =>
    act(() =>
      [...document.querySelectorAll("button")]
        .find((b) =>
          b.textContent?.startsWith("What it may do without asking")
        )!
        .click()
    );
  const offered = (label: string) =>
    [
      ...document.querySelectorAll<HTMLOptionElement>(
        `select[aria-label="${label}"] option`
      ),
    ]
      .map((o) => o.value)
      .filter(Boolean);

  it("draws at rest only the kinds the role names, and 'All kinds' reveals the rest", () => {
    mountField(["entity.task.read", "entity.note.update"]);
    expect(box("Task: See")).toBeTruthy();
    expect(box("Note: Change")).toBeTruthy();
    expect(box("Deal: See")).toBeNull();
    expect(box("Project: See")).toBeNull();
    act(() => button("All kinds")!.click());
    expect(box("Deal: See")).toBeTruthy();
    expect(box("Project: See")).toBeTruthy();
  });

  const text = () => document.body.textContent ?? "";

  it("a role that names no record says so, and every kind reads as seen", () => {
    mountField(["document.read", "view.read"]);
    expect(text()).toContain(
      "This role sets no limit on records. People with it see every kind."
    );
    expect(box("Deal: See")).toBeNull();
    act(() => button("All kinds")!.click());
    expect(box("Deal: See")!.checked).toBe(true);
    expect(box("Deal: Change")!.checked).toBe(false);
  });

  it("names the areas it does not limit in one capped line, and not the ones it names", () => {
    mountField(["entity.task.read", "document.read"]);
    const line = /It does not limit: ([^.]*)\./.exec(text())?.[1] ?? "";
    expect(line.split(", ")).toHaveLength(4);
    expect(line).toContain("views");
    expect(line).not.toContain("documents");
    expect(line).toMatch(/\+\d+$/);
    expect(text()).not.toContain("sets no limit on records");
  });

  it("a new role, as it is created, reads as seeing every kind", () => {
    mountField(["entity.*.read"]);
    expect(box("Task: See")!.checked).toBe(true);
    expect(box("Deal: See")!.checked).toBe(true);
    expect(text()).not.toContain("names no kind");
  });

  it("offers an interaction act no 'asks first'", () => {
    mountField(["entity.task.read"]);
    openActs();
    expect(offered("Posting a message, for Field worker")).toEqual([
      "never",
      "goes_ahead",
    ]);
  });

  it("offers a Viewer-based role only 'never' on deleting a record (a viewer never changes a record)", () => {
    mountField(["entity.task.read"]);
    openActs();
    expect(offered("Deleting a record, for Field worker")).toEqual(["never"]);
  });

  it("keeps Delete in the ⋯ menu, not at rest", () => {
    mountField(["entity.task.read"]);
    expect(button("Delete role")).toBeNull();
    expect(document.querySelector('button[aria-label="More"]')).toBeTruthy();
  });
});

describe("a role's page: a change that gives more waits for Save", () => {
  const kinds = {
    profiles: [{ slug: "task", displayName: "Task", profileKind: "kind" }],
  };
  const box = (label: string) =>
    document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  function mountField(
    permissions: string[],
    acts: Record<string, string> = {}
  ) {
    answerRoles();
    const list = h.answers.get("grantRoles.list") as Array<
      Record<string, unknown>
    >;
    h.answers.set(
      "grantRoles.list",
      list.map((r) =>
        r.id === ID.field
          ? {
              ...r,
              grant: { permissions },
              acts,
              // A role that lists a change sits where its permissions do.
              base: permissions.some((p) => /\.(update|create|delete)$/.test(p))
                ? "editor"
                : "viewer",
            }
          : r
      )
    );
    h.params = { id: ID.field };
    h.answers.set("profiles.list", kinds);
    h.answers.set("grantRoles.teamRoleHolders", []);
    mount(<RolePage />);
  }
  const openActs = () =>
    act(() =>
      [...document.querySelectorAll("button")]
        .find((b) =>
          b.textContent?.startsWith("What it may do without asking")
        )!
        .click()
    );
  const choose = (label: string, value: string) =>
    act(() => {
      const el = document.querySelector<HTMLSelectElement>(
        `select[aria-label="${label}"]`
      )!;
      const set = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value"
      )!.set!;
      set.call(el, value);
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });

  it("a wider permission is held under a warning with Save and Cancel; Cancel drops it", async () => {
    mountField(["entity.task.read"]);
    await act(async () => box("Task: Change")!.click());
    expect(h.sent).toEqual([]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Nothing changes until you save"
    );
    expect(button("Save")).toBeTruthy();
    await act(async () => button("Cancel")!.click());
    expect(h.sent).toEqual([]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(box("Task: Change")!.checked).toBe(false);
  });

  const opens =
    "This role would no longer limit records: its holders would see every kind.";

  it.each([
    [
      "with another area named",
      ["entity.task.read", "document.read"],
      ["document.read"],
    ],
    ["with nothing else named", ["entity.task.read"], ["entity.*.read"]],
  ])(
    "unticking the last kind waits for Save under its own warning, %s",
    async (_name, before, after) => {
      mountField(before);
      await act(async () => box("Task: See")!.click());
      expect(h.sent).toEqual([]);
      expect(document.querySelector('[role="alert"]')?.textContent).toContain(
        opens
      );
      await act(async () => button("Save")!.click());
      expect(h.sent).toMatchObject([
        {
          path: "grantRoles.update",
          input: { grant: { permissions: after } },
        },
      ]);
    }
  );

  it("setting the first limit on a role that names no record applies at once", async () => {
    mountField(["document.read"]);
    act(() => button("All kinds")!.click());
    await act(async () => box("Task: See")!.click());
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.update"]);
  });

  it("Save then sends the wider list, once", async () => {
    mountField(["entity.task.read"]);
    await act(async () => box("Task: Change")!.click());
    await act(async () => button("Save")!.click());
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.update"]);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("a narrower permission applies at once and says Saved in place", async () => {
    mountField(["entity.task.read", "entity.task.update"]);
    await act(async () => box("Task: Change")!.click());
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.update"]);
    expect(document.querySelector('[role="status"]')?.textContent).toBe(
      "Saved"
    );
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  const rename = async (to: string) => {
    const input = document.querySelector<HTMLInputElement>(
      'input[aria-label="Role name"]'
    )!;
    await act(async () => {
      input.focus();
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )!.set!.call(input, to);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => input.blur());
  };

  it("a rename after a narrowing save sends the narrowed list, not the older one", async () => {
    mountField(["entity.task.read", "entity.task.update"]);
    await act(async () => box("Task: Change")!.click());
    expect(h.sent[0]!.input).toMatchObject({
      grant: { permissions: ["entity.task.read"] },
    });
    // The list has not reloaded: the page still holds the older copy.
    await rename("Field crew");
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.input).toMatchObject({
      name: "Field crew",
      grant: { permissions: ["entity.task.read"] },
    });
  });

  it("a second narrowing before the list reloads builds on the first", async () => {
    mountField([
      "entity.task.read",
      "entity.task.update",
      "entity.task.delete",
    ]);
    await act(async () => box("Task: Change")!.click());
    await act(async () => box("Task: Delete")!.click());
    expect(h.sent).toHaveLength(2);
    expect(h.sent[1]!.input).toMatchObject({
      grant: { permissions: ["entity.task.read"] },
    });
  });

  it("two saves in flight, the first refused after the second landed: no Saved, and the next edit builds on the newer list", async () => {
    mountField([
      "entity.task.read",
      "entity.task.update",
      "entity.task.delete",
    ]);
    h.defer = true;
    await act(async () => box("Task: Change")!.click());
    await act(async () => box("Task: Delete")!.click());
    expect(h.sent.map((s) => s.input)).toMatchObject([
      { grant: { permissions: ["entity.task.read", "entity.task.delete"] } },
      { grant: { permissions: ["entity.task.read"] } },
    ]);
    // The second answers first, then the first is refused.
    await act(async () => h.waiting[1]!(true));
    await act(async () => h.waiting[0]!(false));
    expect(document.querySelector('[role="status"]')).toBeNull();
    h.defer = false;
    await rename("Field crew");
    // What the newer save removed is not sent back.
    expect(h.sent[2]!.input).toMatchObject({
      name: "Field crew",
      grant: { permissions: ["entity.task.read"] },
    });
  });

  it("Saved goes away when one of the two saves of one Save fails", async () => {
    mountField(["entity.task.read"]);
    h.refuse.set("grantRoles.setActs", {
      message: "no",
      data: { code: "FORBIDDEN" },
    });
    // A wider permission and a freer act wait together; Save sends both.
    await act(async () => box("Task: Change")!.click());
    await openActs();
    await choose("Posting a message, for Field worker", "goes_ahead");
    await act(async () => button("Save")!.click());
    expect(h.sent.map((s) => s.path).sort()).toEqual([
      "grantRoles.setActs",
      "grantRoles.update",
    ]);
    expect(document.querySelector('[role="status"]')).toBeNull();
  });

  it("two answer changes in a row before the list reloads keep both", async () => {
    mountField(["entity.task.read"], {
      "message.post": "goes_ahead",
      "comment.create": "goes_ahead",
    });
    await openActs();
    await choose("Posting a message, for Field worker", "never");
    await choose("Commenting, for Field worker", "never");
    expect(h.sent.map((s) => s.path)).toEqual([
      "grantRoles.setActs",
      "grantRoles.setActs",
    ]);
    // The second answer builds on the first, never on the older copy.
    expect(h.sent[1]!.input).toMatchObject({
      acts: { "message.post": "never", "comment.create": "never" },
    });
  });

  it("an answer made freer again is judged against what was last sent", async () => {
    mountField(["entity.task.read"], { "message.post": "goes_ahead" });
    await openActs();
    await choose("Posting a message, for Field worker", "never");
    expect(h.sent).toHaveLength(1);
    // Back to goes ahead: more than what was last sent, so it waits for Save.
    await choose("Posting a message, for Field worker", "goes_ahead");
    expect(h.sent).toHaveLength(1);
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
  });

  it("an act made freer waits for Save, then sends its answer", async () => {
    // A Viewer-based role answers "never" to posting a message by default;
    // "goes ahead" gives more.
    mountField(["entity.task.read"]);
    await openActs();
    await choose("Posting a message, for Field worker", "goes_ahead");
    expect(h.sent).toEqual([]);
    expect(document.querySelector('[role="alert"]')).toBeTruthy();
    await act(async () => button("Save")!.click());
    expect(h.sent.map((s) => s.path)).toEqual(["grantRoles.setActs"]);
    expect(h.sent[0]!.input).toMatchObject({
      id: ID.field,
      acts: { "message.post": "goes_ahead" },
    });
  });
});

describe("a person's seats", () => {
  it("shows the role the POD seat holds", () => {
    answerRoles();
    h.answers.set("grantRoles.seatTeamRole", {
      seatRole: "member",
      teamRoleId: ID.field,
      role: { id: ID.field, name: "Field worker" },
    });
    mount(<PodSeatPicker userId={USER} />);
    expect(document.querySelector("select")!.value).toBe(ID.field);
  });

  it("shows each project seat as a row and gives a role on it", () => {
    answerRoles();
    h.answers.set("grantRoles.projectSeats", [
      {
        projectId: PROJECT,
        projectName: "Launch",
        workspaceId: SPACE,
        seatRole: "editor",
        teamRoleId: null,
      },
    ]);
    mount(<ProjectSeatPicker userId={USER} />);
    // The project is a row, its role picker at rest: no step to choose first.
    expect(document.body.textContent).toContain("Launch");
    expect(document.querySelectorAll("select").length).toBe(1);
    choose(ID.field, "Role in Launch");
    expect(h.sent).toEqual([
      {
        path: "grantRoles.give",
        input: {
          roleId: ID.field,
          userId: USER,
          at: { kind: "project", projectId: PROJECT },
        },
      },
    ]);
  });

  it("says a failed read of the POD seat, with Retry, in place of the picker", () => {
    answerRoles();
    h.failing.add("grantRoles.seatTeamRole");
    mount(<PodSeatPicker userId={USER} />);
    expect(document.querySelector("select")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t read what this seat holds."
    );
    act(() => button("Try again")!.click());
    expect(h.refetched).toContain("grantRoles.seatTeamRole");
  });

  it("says a failed read of a SPACE seat, with Retry, in place of the picker", () => {
    answerRoles();
    h.failing.add("workspaces.listMembers");
    mount(
      <SpaceSeatPicker
        userId={USER}
        space={
          { id: SPACE, name: "Brand", role: "editor" } as Parameters<
            typeof SpaceSeatPicker
          >[0]["space"]
        }
        disabled={false}
      />
    );
    expect(document.querySelector("select")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t read what this seat holds."
    );
    act(() => button("Try again")!.click());
    expect(h.refetched).toContain("workspaces.listMembers");
  });

  it("draws nothing for a person with no project seat", () => {
    answerRoles();
    h.answers.set("grantRoles.projectSeats", []);
    mount(<ProjectSeatPicker userId={USER} />);
    expect(document.querySelector("select")).toBeNull();
  });
});
