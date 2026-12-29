// @vitest-environment jsdom
/**
 * Share › a made page › with a person, mounted for real (jsdom): the REAL
 * hook and section against a fake tRPC that behaves as the real one: a list
 * read is kept until it is read again, and a failed re-read keeps the last
 * answer beside its error; the acts answer and change the list as
 * `services/sharing/page-share.ts` does. HeroUI's controls are drawn plain; a
 * row's menu is a double, so its opening is not checked here.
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
  /** What was read last, per page (the query cache). */
  cache: new Map<string, { data: unknown; error: unknown }>(),
  calls: [] as [string, Record<string, unknown>][],
  /** What the next act is refused with. */
  refuse: null as string | null,
  /** The words it is refused with; `refuse: "lost"` = no answer came back. */
  refuseWords: "",
  /** Holds the next act until it is let go. */
  held: null as Promise<void> | null,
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
        await h.held;
        if (h.refuse === "lost") throw new Error("Failed to fetch");
        if (h.refuse)
          throw { message: h.refuseWords, data: { code: h.refuse } };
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
          useQuery: (
            input: { documentId: string },
            { enabled }: { enabled: boolean }
          ) => {
            const [, redraw] = react.useState(0);
            const { documentId } = input;
            const refetch = async () => {
              h.asked.push(input);
              const next = h.listError
                ? {
                    data: h.cache.get(documentId)?.data,
                    error: { data: { code: h.listError } },
                  }
                : { data: answer(), error: null };
              h.cache.set(documentId, next);
              redraw((n) => n + 1);
              return next;
            };
            react.useEffect(() => {
              if (enabled && !h.cache.has(documentId)) void refetch();
            }, [enabled, documentId]);
            const last = h.cache.get(documentId);
            return { data: last?.data, error: last?.error ?? null, refetch };
          },
        },
        sharePage: {
          useMutation: mutation("sharePage", (input) => {
            const people = h.people as PagePerson[];
            const expiresAt = input.expiresAt as Date | null;
            const joined = h.person.status === "joined";
            h.people = people.some((p) => p.email === input.email)
              ? people.map((p) =>
                  p.email === input.email ? { ...p, expiresAt } : p
                )
              : [
                  {
                    shareId: `new-${input.email}`,
                    email: input.email,
                    name: null,
                    status: joined ? "joined" : "invited",
                    behind: false,
                    expiresAt,
                  },
                  ...people,
                ];
            return {
              status: "created",
              shareId: `new-${input.email}`,
              email: input.email,
              expiresAt,
              person: h.person,
            };
          }),
        },
        updatePage: {
          // Who joined reads it at once; an open invitation stays as it is; a
          // dead one is replaced, its token given this once.
          useMutation: mutation("updatePage", ({ shareId }) => {
            const people = h.people as PagePerson[];
            const p = people.find((x) => x.shareId === shareId)!;
            const fresh = p.status === "invite_expired";
            h.people = people.map((x) =>
              x === p
                ? { ...x, behind: false, status: fresh ? "invited" : x.status }
                : x
            );
            return {
              status: "updated",
              shareId,
              email: p.email,
              expiresAt: p.expiresAt,
              person: {
                status: fresh
                  ? "invited"
                  : p.status === "joined"
                    ? "joined"
                    : "already_invited",
                emailSent: false,
                expiresAt: new Date(2099, 0, 8),
                ...(fresh ? { token: "fresh" } : {}),
              },
            };
          }),
        },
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
      data-person-more={p["data-person-more"] as string}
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
        type={(p.type as string) ?? "text"}
        readOnly={p.isReadOnly as boolean}
        aria-label={(p["aria-label"] ?? p.label) as string}
        value={p.value as string}
        onChange={(e) =>
          (p.onValueChange as (v: string) => void)(e.target.value)
        }
      />
      <span>{(p.errorMessage ?? p.description) as string}</span>
    </>
  );
  const Checkbox = (p: P) => (
    <label>
      <input
        type="checkbox"
        aria-label="No end date"
        checked={p.isSelected as boolean}
        onChange={(e) =>
          (p.onValueChange as (v: boolean) => void)(e.target.checked)
        }
      />
      {p.children}
    </label>
  );
  return {
    ...real,
    Button,
    Checkbox,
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
/** The row of one person, as text. */
const row = (email: string) =>
  [...host.querySelectorAll("li")].find((li) =>
    li.querySelector(`[title="${email}"]`)
  )?.textContent ?? "";
const noClipboard = () =>
  vi.stubGlobal("navigator", {
    clipboard: {
      writeText: async () => {
        throw new Error("refused");
      },
    },
  });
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
    refuseWords: "",
    held: null,
    cache: new Map(),
    person: {
      status: "invited",
      emailSent: false,
      token: "tok/1",
      expiresAt: new Date(2099, 0, 8),
    },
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
  it.each([
    [
      "no_mailer",
      "Email can’t be sent from here",
      /No email was sent|may still/,
    ],
    ["no_answer", "The email may still arrive", /No email was sent|can’t send/],
    ["not_sent", "No email was sent", /can’t send|may still/],
  ])(
    "%s: says what is known of the email, with the link and no other door",
    async (emailIssue, words, never) => {
      h.person = { ...(h.person as object), emailIssue };
      await opened();
      await typeEmail("ana@x.io");
      await click("Invite");
      expect(text()).toContain(words);
      expect(text()).not.toMatch(never);
      expect(said.at(-1)).toContain(words);
      expect(named("Copy invite link")).toBeTruthy();
      expect(host.querySelectorAll("a")).toHaveLength(0);
    }
  );

  it("an email that went is said, and its link waits in the person's menu", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    h.person = {
      status: "invited",
      emailSent: true,
      emailIssue: null,
      token: "tok/1",
    };
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(text()).toContain("Invitation sent to ana@x.io.");
    expect(named("Copy invite link")).toBeUndefined();
    // Nobody is told they still have to copy it.
    expect(row("ana@x.io")).not.toContain("Link not copied yet");
    await click("Copy their invite link");
    expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
  });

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

  it("the link says until when it works: their end date, when that is sooner", async () => {
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    expect(text()).toMatch(/It works until .*2099/);
    await typeEmail("bo@x.io");
    await typeUntil(dayFrom(400));
    await click("Invite");
    const year = String(Number(dayFrom(400).slice(0, 4)));
    expect(host.querySelector("[data-page-invite] p")?.textContent).toContain(
      year
    );
  });

  it("a second invitation never costs the first its link: it stays in that person's menu", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    h.person = { ...h.person, token: "tok2" };
    await typeEmail("bo@x.io");
    await click("Invite");
    expect(row("ana@x.io")).toContain("Link not copied yet");
    const ana = [...host.querySelectorAll("li")].find((li) =>
      li.querySelector('[title="ana@x.io"]')
    )!;
    await act(async () =>
      [...ana.querySelectorAll("button")]
        .find((b) => b.textContent === "Copy their invite link")!
        .click()
    );
    expect(copied).toEqual([`${window.location.origin}/invite/tok%2F1`]);
    expect(row("ana@x.io")).not.toContain("Link not copied yet");
    expect(row("bo@x.io")).toContain("Link not copied yet");
  });

  it("the clipboard refuses: said in view, with the link there to select", async () => {
    noClipboard();
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    await click("Copy invite link");
    expect(host.querySelector("[role=alert]")?.textContent).toContain(
      "Couldn’t copy the invite link"
    );
    const field = host.querySelector<HTMLInputElement>(
      'input[aria-label="Invite link for ana@x.io"]'
    );
    expect(field?.value).toBe(`${window.location.origin}/invite/tok%2F1`);
    expect(said.at(-1)).toContain("Couldn’t copy the invite link");
    expect(row("ana@x.io")).toContain("Link not copied yet");
  });

  it("the link given once stays in view when the list cannot be read after", async () => {
    await opened();
    await typeEmail("ana@x.io");
    let letGo = () => {};
    h.held = new Promise((done) => (letGo = done));
    await click("Invite");
    h.listError = "INTERNAL_SERVER_ERROR";
    await act(async () => letGo());
    expect(text()).toContain("Couldn’t check who this page is shared with");
    expect(named("Copy invite link")).toBeTruthy();
  });

  it("two presses in one frame invite once", async () => {
    await opened();
    await typeEmail("ana@x.io");
    const invite = named("Invite")!;
    await act(async () => {
      invite.click();
      invite.click();
    });
    expect(h.calls).toHaveLength(1);
  });

  it("the version cannot be read: nothing is sent from the last one seen", async () => {
    await opened();
    await typeEmail("ana@x.io");
    h.listError = "INTERNAL_SERVER_ERROR";
    await click("Invite");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("so nothing was sent");
  });

  it("another page starts with an empty form, and an act still running does not touch it", async () => {
    await opened();
    await typeEmail("ana@x.io");
    let letGo = () => {};
    h.held = new Promise((done) => (letGo = done));
    await click("Invite");
    await mount({ documentId: "page-2" });
    expect(host.querySelector("input")!.value).toBe("");
    await typeEmail("cy@x.io");
    await act(async () => letGo());
    expect(host.querySelector("input")!.value).toBe("cy@x.io");
    await typeEmail("");
    expect(host.querySelector("[data-page-invite]")).toBeNull();
    // Its link is kept, with its own page.
    await mount({ documentId: "page-1" });
    expect(row("ana@x.io")).toContain("Link not copied yet");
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

  it("inviting somebody again with no date keeps the one they have, and says so", async () => {
    const held = new Date(2099, 5, 1);
    h.people = [person({ expiresAt: held })];
    await opened();
    await typeEmail("ana@x.io");
    expect(text()).toMatch(/They keep the end date they have, .*2099/);
    expect(text()).not.toContain("they keep it until you stop");
    await click("Invite");
    expect(h.calls[0]![1].expiresAt).toEqual(held);
  });

  it("their end date can be taken off, only when asked", async () => {
    h.people = [person({ expiresAt: new Date(2099, 5, 1) })];
    await opened();
    await typeEmail("bo@x.io");
    expect(host.querySelector("input[type=checkbox]")).toBeNull();
    await typeEmail("ana@x.io");
    await act(async () =>
      host.querySelector<HTMLInputElement>("input[type=checkbox]")!.click()
    );
    expect(text()).toContain("they keep it until you stop");
    await click("Invite");
    expect(h.calls[0]![1].expiresAt).toBeNull();
  });

  it("a half-typed date is asked for, never read as no end date", async () => {
    await opened();
    await typeEmail("ana@x.io");
    // What a browser reports: an empty value, and bad input.
    Object.defineProperty(host.querySelector("input[type=date]")!, "validity", {
      value: { badInput: true },
    });
    await click("Invite");
    expect(h.calls).toEqual([]);
    expect(text()).toContain("Finish the date, or clear it.");
  });

  it("a refusal says why; no answer never says nothing happened", async () => {
    await opened();
    await typeEmail("ana@x.io");
    const alert = () => host.querySelector("[role=alert]")?.textContent;
    h.refuse = "lost";
    await click("Invite");
    expect(alert()).toContain("No confirmation came back");
    // The address is kept to try again.
    expect(host.querySelector("input")!.value).toBe("ana@x.io");
    h.refuse = "CONFLICT";
    await click("Invite");
    expect(alert()).toContain("This just changed");
    h.refuse = "FORBIDDEN";
    h.refuseWords = "Only the page's owner can share it.";
    await click("Invite");
    expect(alert()).toContain("Only the page’s owner or an admin");
    h.refuse = "BAD_REQUEST";
    h.refuseWords = "This version has nothing to show. Send another one.";
    await click("Invite");
    expect(alert()).toContain("can’t be opened");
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
    expect(text()).toContain("ana@x.io can open the new version now.");
    expect(text()).not.toContain("Has an older version");
  });

  it("sent to somebody who has not joined: never said to be open to them", async () => {
    h.people = [person({ status: "invited", behind: true })];
    await opened();
    await click("Send the new version");
    expect(text()).toContain("hasn’t joined yet");
    expect(text()).not.toContain("can open the new version now");
    expect(said.at(-1)).toContain("hasn’t joined yet");
  });

  it("sent after the invitation ran out: the new link is handed over", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", {
      clipboard: { writeText: async (s: string) => void copied.push(s) },
    });
    h.people = [person({ status: "invite_expired", behind: true })];
    await opened();
    await click("Send the new version");
    expect(text()).toContain("their invitation had expired");
    expect(text()).not.toContain("can open the new version now");
    await click("Copy invite link");
    expect(copied).toEqual([`${window.location.origin}/invite/fresh`]);
  });

  it("an older version is said beside where the person stands, never instead", async () => {
    h.people = [
      person({ status: "invited", behind: true }),
      person({
        shareId: "s2",
        email: "bo@x.io",
        status: "invite_expired",
        behind: true,
      }),
    ];
    await opened();
    expect(row("ana@x.io")).toMatch(/Invited · Has an older version/);
    expect(row("bo@x.io")).toMatch(/Invitation expired · Has an older version/);
  });

  it("opened again: the list is read again", async () => {
    await opened();
    expect(text()).toContain("No one yet.");
    h.people = [person()];
    await click("open");
    expect(row("ana@x.io")).toContain("Can open it");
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
    await click("Show all 3");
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
    // The button pressed is gone: back to Ana's own menu.
    expect(document.activeElement?.getAttribute("data-person-more")).toBe("s1");
    (document.activeElement as HTMLElement).blur();
    await click("Stop sharing");
    await click("Stop sharing");
    expect(h.calls).toEqual([["unsharePage", { shareId: "s1" }]]);
    expect(host.querySelector("[data-page-stopped]")?.textContent).toContain(
      "can’t be taken back"
    );
    expect(document.activeElement?.hasAttribute("data-page-stopped")).toBe(
      true
    );
    expect(text()).toContain("No one yet.");
  });

  it("stopping one person takes their link away, never another's", async () => {
    await opened();
    await typeEmail("ana@x.io");
    await click("Invite");
    h.person = { ...h.person, token: "tok2" };
    await typeEmail("bo@x.io");
    await click("Invite");
    // Bo, the newest, is first.
    await click("Stop sharing");
    await click("Stop sharing");
    expect(h.calls.at(-1)).toEqual(["unsharePage", { shareId: "new-bo@x.io" }]);
    expect(named("Copy invite link")).toBeUndefined();
    expect(named("Copy their invite link")).toBeTruthy();
  });

  it("many people: two, then all of them, so each can be stopped", async () => {
    h.people = Array.from({ length: 5 }, (_, i) =>
      person({ shareId: `s${i}`, email: `p${i}@x.io`, name: `P${i}` })
    );
    await opened();
    expect(host.querySelectorAll("[data-page-person]")).toHaveLength(2);
    await click("Show all 5");
    expect(host.querySelectorAll("[data-page-person]")).toHaveLength(5);
    // Inviting: only what that address already has.
    await typeEmail("p3@x.io");
    expect(host.querySelectorAll("[data-page-person]")).toHaveLength(1);
    expect(row("p3@x.io")).toContain("Can open it");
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
    // The pod refuses their every open: the row never says they can.
    expect(row("ana@x.io")).toContain("Can’t open it");
    expect(row("ana@x.io")).not.toContain("Can open it");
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
