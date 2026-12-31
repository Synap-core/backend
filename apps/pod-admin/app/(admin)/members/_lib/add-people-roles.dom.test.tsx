// @vitest-environment jsdom
/**
 * Add people's role choice: up to five roles are radios, each with its one
 * line (a default row says what it is, a custom role its description); more
 * than five are a searchable list. tRPC and the dialog's shell are stubbed;
 * the two controls are stand-ins that show which one was drawn. Not covered:
 * the look.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";

const h = vi.hoisted(() => ({ roles: [] as unknown[] }));

vi.mock("../../../../lib/trpc", () => {
  const query = (data: () => unknown) => ({
    useQuery: () => ({
      data: data(),
      isError: false,
      isLoading: false,
      error: null,
    }),
  });
  const idle = { invalidate: () => Promise.resolve() };
  return {
    trpc: {
      useUtils: () => ({
        workspaces: { ownerChange: idle, listInvites: idle },
      }),
      grantRoles: { list: query(() => h.roles) },
      workspaces: {
        adminListAll: query(() => []),
        podInviteSpaces: query(() => [{ name: "Research" }]),
        createInvite: {
          useMutation: () => ({ mutateAsync: async () => ({}) }),
        },
      },
    },
  };
});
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
    RadioGroup: ({ children }: { children?: ReactNode }) => (
      <div data-testid="role-radios">{children}</div>
    ),
    Radio: ({
      children,
      description,
    }: {
      children?: ReactNode;
      description?: string;
    }) => (
      <label data-testid="role-radio">
        {children}
        <small>{description}</small>
      </label>
    ),
    Autocomplete: ({ children }: { children?: ReactNode }) => (
      <div data-testid="role-list">{children}</div>
    ),
    AutocompleteItem: ({ children }: { children?: ReactNode }) => (
      <span>{children}</span>
    ),
  };
});

import { AddPeopleModal } from "./add-people-modal";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
const row = (
  id: string,
  name: string,
  systemKey: string | null,
  description: string | null = null
) => ({
  id,
  name,
  forPeople: true,
  base: systemKey === "member" ? "viewer" : (systemKey ?? "editor"),
  systemKey,
  description,
});
const DEFAULTS = [
  row("r-admin", "Admin", "admin"),
  row("r-editor", "Editor", "editor"),
  row("r-viewer", "Viewer", "viewer"),
  row("r-member", "Member", "member"),
];
function mount() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(<AddPeopleModal isOpen onClose={() => undefined} />);
  });
  return host;
}
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("Add people: the role choice", () => {
  it("five roles or fewer are radios, each with one line", () => {
    h.roles = [
      ...DEFAULTS,
      row("r-crew", "Crew", null, "Works the jobs, never the money"),
    ];
    const host = mount();
    expect(host.querySelector('[data-testid="role-list"]')).toBeNull();
    const radios = [...host.querySelectorAll('[data-testid="role-radio"]')];
    expect(radios).toHaveLength(5);
    // Every one carries its line: a default row's, or the custom description.
    for (const r of radios)
      expect(r.querySelector("small")?.textContent?.length).toBeGreaterThan(0);
    expect(radios.at(-1)?.textContent).toContain("Works the jobs");
  });

  it("more than five roles are a searchable list, not radios", () => {
    h.roles = [
      ...DEFAULTS,
      row("r-crew", "Crew", null),
      row("r-field", "Field worker", null),
    ];
    const host = mount();
    expect(host.querySelector('[data-testid="role-radios"]')).toBeNull();
    expect(host.querySelector('[data-testid="role-list"]')).toBeTruthy();
  });
});
