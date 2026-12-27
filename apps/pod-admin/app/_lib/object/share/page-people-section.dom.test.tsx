// @vitest-environment jsdom
/**
 * Share › a made page › with a person, mounted for real (jsdom): the REAL
 * hook and section against a fake tRPC that keeps the pod's list, so an act
 * shows what the pod then says. HeroUI's controls are drawn plain; a row's
 * menu is a double, so its opening is not checked here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import type { PagePerson } from "./page-people-model";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const h = vi.hoisted(() => ({
  /** The pod's list, and its newest version. */
  people: [] as unknown[],
  latest: "v1" as string | null,
  allowed: true,
  listError: null as string | null,
  asked: [] as unknown[],
  calls: [] as [string, Record<string, unknown>][],
  /** What the next act is refused with. */
  refuse: null as string | null,
  /** What `sharePage` says about the person. */
  person: {} as Record<string, unknown>,
}));

vi.mock("../../../../lib/trpc", async () => {
  const react = await import("react");
  const mutation =
    (name: string, then: (input: Record<string, unknown>) => unknown) =>
    () => ({
      mutateAsync: async (input: Record<string, unknown>) => {
        h.calls.push([name, input]);
        if (h.refuse) throw { data: { code: h.refuse } };
        return then(input);
      },
    });
  const answer = () => ({
    latestVersion: h.latest && { id: h.latest, number: 1 },
    allowed: h.allowed,
    people: h.people,
    truncated: false,
  });
  return {
    trpc: {
      shares: {
        listPageShares: {
          useQuery: (input: unknown, { enabled }: { enabled: boolean }) => {
            const [, redraw] = react.useState(0);
            if (enabled) h.asked.push(input);
            return {
              data: enabled && !h.listError ? answer() : undefined,
              error:
                enabled && h.listError ? { data: { code: h.listError } } : null,
              refetch: async () => {
                redraw((n) => n + 1);
                return { data: h.listError ? undefined : answer() };
              },
            };
          },
        },
        sharePage: {
          useMutation: mutation("sharePage", (input) => ({
            status: "created",
            shareId: "new",
            email: input.email,
            person: h.person,
          })),
        },
        updatePage: { useMutation: mutation("updatePage", () => ({})) },
        unsharePage: {
          useMutation: mutation("unsharePage", (input) => {
            h.people = (h.people as PagePerson[]).filter(
              (p) => p.shareId !== input.shareId
            );
            return {};
          }),
        },
      },
    },
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  type P = Record<string, unknown> & { children?: ReactNode };
  const Button = (p: P) => (
    <button
      type={p.type === "submit" ? "submit" : "button"}
      aria-label={p["aria-label"] as string}
      data-color={p.color as string}
      disabled={(p.isDisabled as boolean) || undefined}
      onClick={() => (p.onPress as (() => void) | undefined)?.()}
    >
      {p.children}
    </button>
  );
  const Pass = (p: P) => <>{p.children}</>;
  const Input = (p: P) => (
    <>
      <input
        aria-label={(p["aria-label"] ?? p.label) as string}
        value={p.value as string}
        onChange={(e) =>
          (p.onValueChange as (v: string) => void)(e.target.value)
        }
      />
      <span>{(p.errorMessage ?? p.description) as string}</span>
    </>
  );
  return {
    ...real,
    Button,
    Input,
    Dropdown: Pass,
    DropdownTrigger: Pass,
    DropdownMenu: Pass,
    DropdownItem: Button,
  };
});

import { PagePeopleSection, usePagePeople } from "./page-people-section";

const said: string[] = [];
function Harness({ documentId = "page-1", enabled = true }) {
  const people = usePagePeople(documentId, (w) => said.push(w), { enabled });
  return (
    <>
      <button onClick={people.onOpen}>open</button>
      <PagePeopleSection people={people} />
    </>
  );
}

let host: HTMLDivElement;
let root: Root;
const text = () => host.textContent ?? "";
const named = (name: string) =>
  [...host.querySelectorAll("button")].find(
    (b) => b.textContent === name || b.getAttribute("aria-label") === name
  );
const click = (name: string) => {
  const button = named(name);
  expect(button, name).toBeTruthy();
  return act(async () => button!.click());
};
const typeIn = (label: string, value: string) =>
  act(async () => {
    const input = host.querySelector<HTMLInputElement>(
      `input[aria-label="${label}"]`
    )!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const typeEmail = (value: string) => typeIn("Email address", value);
const typeUntil = (value: string) => typeIn("Ends after (optional)", value);
/** `YYYY-MM-DD`, some days from today, in local time as the field gives it. */
const dayFrom = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, "0"))
    .join("-");
};
const mount = async (
  props: { documentId?: string; enabled?: boolean } = {}
) => {
  await act(async () => root.render(<Harness {...props} />));
};
const opened = async () => {
  await mount();
  await click("open");
};
const person = (over: Partial<PagePerson> = {}): PagePerson => ({
  shareId: "s1",
  email: "ana@x.io",
  name: "Ana",
  status: "joined",
  inviteId: null,
  versionId: "v1",
  versionNumber: 1,
  behind: false,
  sharedAt: null,
  expiresAt: null,
  ...over,
});

beforeEach(() => {
  setAmbientCatalogLocale("en");
  Object.assign(h, {
    people: [],
    latest: "v1",
    allowed: true,
    listError: null,
    asked: [],
    calls: [],
    refuse: null,
    person: { status: "invited", emailSent: false, token: "tok/1" },
  });
  said.length = 0;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe("inviting one person", () => {
  it("sends the page's NEWEST version, says no email went, and hands the link over", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    await opened();
    expect(text()).toContain("not the document it was made from");
    // The page was made again since the list was read.
    h.latest = "v2";
    await typeEmail(" ana@x.io ");
    await click("Invite");
    expect(h.calls).toEqual([
      [
        "sharePage",
        {
          documentId: "page-1",
          versionId: "v2",
          email: "ana@x.io",
          expiresAt: null,
        },
      ],
    ]);
    expect(text()).toContain("No email was sent");
    expect(said.at(-1)).toContain("No email was sent");
    await click("Copy invite link");
    expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
  });

  it("the once-shown link stays while the page does, and is never another page's", async () => {
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    await click("open");
    expect(named("Copy invite link")).toBeTruthy();
    await mount({ documentId: "page-2" });
    expect(named("Copy invite link")).toBeUndefined();
  });

  it("already invited: says why there is no link, and how to get one", async () => {
    h.person = { status: "already_invited", emailSent: false };
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(text()).toContain("already has an open invitation");
    expect(named("Copy invite link")).toBeUndefined();
  });

  it("a wrong address is said before anything is asked", async () => {
    await opened();
    await typeEmail("ana");
    await click("Invite");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Enter an email address like");
  });

  it("a page with no saved version is never sent as nothing", async () => {
    h.latest = null;
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(h.calls).toEqual([]);
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "no saved version"
    );
  });

  it("asks for an address alone; the date and Invite come with one", async () => {
    await opened();
    expect(host.querySelectorAll("input")).toHaveLength(1);
    expect(named("Invite")).toBeUndefined();
    await typeEmail("ana@x.io");
    expect(host.querySelectorAll("input")).toHaveLength(2);
    expect(text()).toContain("they keep it until you stop");
  });

  it("an end date is sent as the end of that day; a past one is refused in words", async () => {
    await opened();
    await typeEmail("ana@x.io");
    await typeUntil(dayFrom(-1));
    await click("Invite");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Choose today or a later day.");
    await typeUntil(dayFrom(7));
    expect(text()).not.toContain("Choose today or a later day.");
    await click("Invite");
    const sent = h.calls[0]![1].expiresAt as Date;
    const week = new Date();
    week.setDate(week.getDate() + 7);
    week.setHours(23, 59, 59, 999);
    expect(sent.getTime()).toBe(week.getTime());
  });

  it("inviting somebody again with no date keeps the one they have", async () => {
    const held = new Date(Date.now() + 86_400_000);
    h.people = [person({ expiresAt: held })];
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(h.calls[0]![1].expiresAt).toEqual(held);
  });

  it("a failure keeps the address to try again; a change meanwhile says so", async () => {
    h.refuse = "INTERNAL_SERVER_ERROR";
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(text()).toContain("The invitation wasn’t made");
    expect(host.querySelector("input")!.value).toBe("ana@x.io");
    h.refuse = "CONFLICT";
    await click("Invite");
    expect(text()).toContain("This just changed");
  });
});

describe("the people it is shared with", () => {
  it("one with an older version is sent the new one only when asked", async () => {
    h.people = [
      person({ behind: true }),
      person({ shareId: "s2", name: "Bo" }),
    ];
    h.latest = "v3";
    await opened();
    expect(text()).toContain("Has an older version");
    expect(h.calls).toEqual([]);
    // Only the one who is behind is offered it.
    expect(
      [...host.querySelectorAll("button")].filter(
        (b) => b.textContent === "Send the new version"
      )
    ).toHaveLength(1);
    await click("Send the new version");
    expect(h.calls).toEqual([
      ["updatePage", { shareId: "s1", versionId: "v3" }],
    ]);
  });

  it("each says until when, and one whose date is over says it ended", async () => {
    h.people = [
      person({ expiresAt: new Date(2099, 2, 4, 23, 59) }),
      person({ shareId: "s2", name: "Bo" }),
      person({
        shareId: "s3",
        name: "Cy",
        status: "expired",
        expiresAt: new Date(2020, 0, 1),
      }),
    ];
    await opened();
    const rows = [...host.querySelectorAll("[data-page-person]")].map(
      (r) => r.textContent
    );
    expect(rows[0]).toMatch(/Can open it · until .*2099/);
    expect(rows[1]).not.toContain("until");
    expect(rows[2]).toContain("Access ended");
    expect(rows[2]).not.toContain("until");
  });

  it("Stop asks first, and says before and after that an open copy cannot be taken back", async () => {
    h.people = [person()];
    await opened();
    await click("Stop sharing");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Stop sharing with Ana?");
    expect(text()).toContain(
      "already open in their browser can’t be taken back"
    );
    await click("Keep sharing");
    expect(text()).not.toContain("Stop sharing with Ana?");
    await click("Stop sharing");
    await click("Stop sharing");
    expect(h.calls).toEqual([["unsharePage", { shareId: "s1" }]]);
    expect(host.querySelector("[data-page-stopped]")?.textContent).toContain(
      "can’t be taken back"
    );
    expect(text()).toContain("No one yet.");
  });

  it("stopping one person takes their link away, never another's", async () => {
    h.people = [person({ email: "bo@x.io", name: "Bo", shareId: "s2" })];
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    await click("Stop sharing");
    await click("Stop sharing");
    expect(named("Copy invite link")).toBeTruthy();
    h.people = [person({ shareId: "new", name: null })];
    await click("open");
    await click("Stop sharing");
    await click("Stop sharing");
    expect(named("Copy invite link")).toBeUndefined();
  });

  it("many people: three, then all of them, so each can be stopped", async () => {
    h.people = Array.from({ length: 5 }, (_, i) =>
      person({ shareId: `s${i}`, email: `p${i}@x.io`, name: `P${i}` })
    );
    await opened();
    expect(host.querySelectorAll("[data-page-person]")).toHaveLength(3);
    await click("Show all 5");
    expect(host.querySelectorAll("[data-page-person]")).toHaveLength(5);
  });
});

describe("what the pod will not do here", () => {
  it("asks nothing until Share opens, nor for a document that is not a made page", async () => {
    await mount();
    expect(h.asked).toEqual([]);
    await mount({ enabled: false });
    await click("open");
    expect(h.asked).toEqual([]);
  });

  it("someone who may not share it: who can, and no form", async () => {
    h.listError = "FORBIDDEN";
    await opened();
    expect(text()).toContain("Only the page’s owner or an admin");
    expect(host.querySelector("input")).toBeNull();
  });

  it("a space that shares with nobody outside: no form, and the ones who have it can still be stopped", async () => {
    h.allowed = false;
    h.people = [person({ behind: true })];
    await opened();
    expect(host.querySelector("input")).toBeNull();
    expect(text()).toContain("doesn’t allow sharing");
    expect(named("Send the new version")).toBeUndefined();
    expect(named("Stop sharing")).toBeTruthy();
  });

  it("a failed read is said with Try again, never drawn as no one", async () => {
    h.listError = "INTERNAL_SERVER_ERROR";
    await opened();
    expect(text()).toContain("Couldn’t check who this page is shared with");
    expect(text()).not.toContain("No one yet.");
    h.listError = null;
    await click("Try again");
    expect(text()).toContain("No one yet.");
  });
});
