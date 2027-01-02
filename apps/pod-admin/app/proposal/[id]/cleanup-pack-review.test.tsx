/**
 * A cleanup pack (`pod_hygiene/cleanup_pack`) on its request page, reviewed
 * item by item (pod health W3 lane E): RENDERED (react-dom/server) through
 * the real page, from the wire shape `proposals.get` returns.
 *
 *   waiting   each item: its subject as a door, why, ONE decision menu
 *             (Apply / Leave out / Keep as it is) wired to the pod's per-item
 *             doors; an item only a person's approval applies is marked;
 *   applied   each item wears what the pod recorded; Undo only where the
 *             item was applied and its action has an undo, wired to
 *             `proposals.revertItem`;
 *   failed    a pack whose items cannot be read says so, with Try again, and
 *             draws no item as fine;
 *   update    an update pack (`entity/update_pack`, a batch update's items)
 *             is the same review on its request page: its target is the
 *             batch id, no entity, so it never opens on it (finding
 *             01d02cdc: "This entity couldn't be found");
 *   removal   many records to delete (`entity/delete_pack`): what goes and
 *             what stays, a sample of thousands, what was kept and why.
 *
 * What it does NOT see: the menu opening and the row re-reading after a
 * write (a browser's job) — NEEDS-DOGFOOD.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));

const { state, presses, actions, calls, door } = vi.hoisted(() => {
  /** Every per-item door called: which, and with what. */
  const calls: Array<{ door: string; input: unknown }> = [];
  return {
    state: {
      proposal: null as unknown,
      /** The spaces the reader may open; undefined = not read. */
      spaces: undefined as Array<{ id: string; name: string }> | undefined,
    },
    /** Button presses, by `<data-verb>:<data-item-ref>` or their text. */
    presses: new Map<string, () => void>(),
    /** Each decision menu's `onAction`, by its accessible name. */
    actions: new Map<string, (key: string) => void>(),
    calls,
    /** A mutation door that records its calls (hoisted: `vi.mock` reads it). */
    door: (name: string) => ({
      useMutation: () => ({
        mutate(input: unknown) {
          calls.push({ door: name, input });
        },
        isPending: false,
      }),
    }),
  };
});

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    if (typeof props.onPress === "function") {
      const verb = props["data-verb"];
      const ref = props["data-item-ref"];
      if (typeof verb === "string" && typeof ref === "string") {
        presses.set(`${verb}:${ref}`, props.onPress as () => void);
      } else if (typeof props.children === "string") {
        presses.set(props.children, props.onPress as () => void);
      }
    }
    return createElement(real.Button, props as never);
  };
  // A closed menu draws only its trigger; its `onAction` is captured so a
  // test can choose an item the way the open menu would.
  const Dropdown = ({ children }: { children: ReactNode }) =>
    createElement("span", { "data-dropdown": "" }, children);
  const DropdownTrigger = ({ children }: { children: ReactNode }) =>
    createElement("span", null, children);
  const DropdownMenu = (props: Record<string, unknown>) => {
    if (typeof props.onAction === "function") {
      actions.set(
        String(props["aria-label"]),
        props.onAction as (key: string) => void
      );
    }
    return null;
  };
  const DropdownItem = () => null;
  return {
    ...real,
    Button,
    Dropdown,
    DropdownTrigger,
    DropdownMenu,
    DropdownItem,
  };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({}),
    useQueries: () => [],
    proposals: {
      get: {
        useQuery: () => ({
          data: state.proposal,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      source: { useQuery: () => ({ data: { targets: [] } }) },
      approve: door("approve"),
      reject: door("reject"),
      revise: door("revise"),
      rejectItem: door("rejectItem"),
      restoreItem: door("restoreItem"),
      revertItem: door("revertItem"),
      revert: door("revert"),
      offers: {
        useQuery: () => ({
          data: undefined,
          isLoading: false,
          error: null,
          refetch() {},
        }),
      },
      approvalProgress: {
        useQuery: () => ({
          data: null,
          isError: false,
          isFetching: false,
          refetch() {},
        }),
      },
      repairOptions: {
        useQuery: () => ({
          data: { repairable: false, missingKind: "widget" },
          isError: false,
          isLoading: false,
          refetch() {},
        }),
      },
      repair: door("repair"),
    },
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: { get: { useQuery: () => ({ data: undefined }) } },
    signals: {
      needsYou: {
        useQuery: () => ({
          data: {
            rows: { needs_you: [] },
            context: { timelineItems: 4, sessions: {}, rows: {} },
          },
          isError: false,
          refetch() {},
        }),
      },
      list: {
        useQuery: () => ({ data: undefined, isLoading: true, error: null }),
      },
    },
    workspaces: {
      get: { useQuery: () => ({ data: undefined }) },
      list: { useQuery: () => ({ data: state.spaces }) },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: door("governanceRules.create"),
    },
  },
}));

import { ProposalReview } from "./ProposalReview";
import {
  PACK_IDS,
  kindItem,
  linkItem,
  mergeItem,
  packData,
  packProposal,
  sessionItem,
  widenItem,
} from "./cleanup-pack-fixture";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { resolveStatusLabel } from "@synap-core/types/vocabulary";

const AT = "2026-12-01T00:00:00.000Z";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={PACK_IDS.PROPOSAL} identity="Grace Hopper" />
  );

/** The pack's own section. */
function packSection(html: string): string {
  const start = html.indexOf("data-cleanup-pack=");
  const failed = html.indexOf("data-pack-read-failed=");
  const marker = start >= 0 ? start : failed;
  if (marker < 0) return "";
  // From the section's opening tag, so its own attributes (role) are in.
  const from = html.lastIndexOf("<section", marker);
  return html.slice(from, html.indexOf("</section>", marker));
}

/** One item's row. */
function row(html: string, ref: string): string {
  // A link's ref holds ">" (relates_to>target); markup writes it escaped.
  const escaped = ref
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  const start = html.indexOf(`data-pack-item="${escaped}"`);
  if (start < 0) return "";
  return html.slice(start, html.indexOf("</li>", start));
}

beforeEach(() => {
  presses.clear();
  actions.clear();
  calls.length = 0;
  state.spaces = undefined;
});

describe("a cleanup pack waiting for its owner", () => {
  const pending = () =>
    packProposal(
      packData(
        [
          mergeItem,
          widenItem,
          kindItem,
          ...[1, 2, 3, 4].map((n) => sessionItem(n)),
        ],
        {
          dispositions: {
            [kindItem.ref]: { status: "reject", reasonCode: "accepted" },
            [sessionItem(1).ref]: { status: "reject" },
          },
        }
      )
    );
  /** Four items: every row drawn (under the cap), one of each decision. */
  const reviewable = () =>
    packProposal(
      packData([mergeItem, widenItem, kindItem, sessionItem(1)], {
        dispositions: {
          [kindItem.ref]: { status: "reject", reasonCode: "accepted" },
          [sessionItem(1).ref]: { status: "reject" },
        },
      })
    );

  it("draws each item with its decision, capped, then Show all", () => {
    state.proposal = pending();
    const html = packSection(render());
    expect(html).not.toBe("");
    expect(html.match(/data-pack-item=/g)).toHaveLength(5);
    expect(presses.has("Show all 7 items")).toBe(true);
    // Each drawn row carries its current decision as its one control.
    expect(row(html, sessionItem(1).ref)).toContain(
      'data-pack-decision="leave_out"'
    );
    expect(row(html, sessionItem(2).ref)).toContain(
      'data-pack-decision="apply"'
    );
    expect(row(html, kindItem.ref)).toContain('data-pack-decision="keep"');
    // The cap follows the pack's action order: the v3 merge is behind Show all.
    expect(row(html, mergeItem.ref)).toBe("");
    // What approving applies, said once.
    expect(text(html)).toContain("Applies 5 of 7");
    expect(text(html)).toContain("1 left out");
    expect(text(html)).toContain("1 kept as it is");
  });

  it("says why, the subject a door; a kind has none", () => {
    state.proposal = reviewable();
    const html = packSection(render());
    const merge = row(html, mergeItem.ref);
    expect(text(merge)).toContain(
      "Duplicate of Acme Corp · Same email and website"
    );
    expect(text(merge)).toContain("Found by an AI analysis");
    expect(merge).toContain(`href="/open/entity/${PACK_IDS.LOSER}"`);
    expect(row(html, kindItem.ref)).not.toContain("href=");
  });

  it("marks the item only a person's approval applies", () => {
    state.proposal = reviewable();
    const html = packSection(render());
    expect(row(html, widenItem.ref)).toContain("data-pack-human-only");
    expect(row(html, mergeItem.ref)).not.toContain("data-pack-human-only");
  });

  it("keeps the measured facts one press away", () => {
    state.proposal = pending();
    const html = packSection(render());
    expect(html).toContain('data-pack-facts-toggle="off"');
    expect(html).not.toContain(`data-pack-facts="${mergeItem.ref}"`);
  });

  it("writes each decision through the pod's per-item door", () => {
    state.proposal = reviewable();
    render();
    const menu = (name: string) => {
      const act = actions.get(`What to do with ${name}`);
      if (!act) throw new Error(`no menu for ${name}`);
      return act;
    };
    menu("Acme Corp (old)")("keep");
    menu("Claude-code")("leave_out");
    menu("Podcast")("apply");
    menu("Acme Corp (old)")("apply"); // its current decision: no call
    expect(calls).toEqual([
      {
        door: "rejectItem",
        input: {
          proposalId: PACK_IDS.PROPOSAL,
          itemRef: mergeItem.ref,
          reasonCode: "accepted",
        },
      },
      {
        door: "rejectItem",
        input: { proposalId: PACK_IDS.PROPOSAL, itemRef: widenItem.ref },
      },
      {
        door: "restoreItem",
        input: { proposalId: PACK_IDS.PROPOSAL, itemRef: kindItem.ref },
      },
    ]);
  });

  it("offers no Undo and no outcome while it waits", () => {
    state.proposal = pending();
    const html = packSection(render());
    expect(html).not.toContain("data-pack-outcome");
    expect([...presses.keys()].some((k) => k.startsWith("undo-item:"))).toBe(
      false
    );
  });
});

describe("a cleanup pack once applied", () => {
  const applied = () =>
    packProposal(
      packData([mergeItem, widenItem, kindItem, sessionItem(1)], {
        dispositions: { [sessionItem(1).ref]: { status: "reject" } },
        outcomes: {
          [mergeItem.ref]: { outcome: "applied", at: AT },
          [kindItem.ref]: { outcome: "applied", at: AT },
          [widenItem.ref]: {
            outcome: "refused",
            reason: "Only a person's approval can apply this",
            at: AT,
          },
          [sessionItem(1).ref]: { outcome: "skipped_by_reviewer", at: AT },
        },
      }),
      "approved"
    );

  it("each item wears what the pod recorded, a refusal with its reason", () => {
    state.proposal = applied();
    const html = packSection(render());
    expect(row(html, mergeItem.ref)).toContain('data-pack-outcome="applied"');
    expect(row(html, widenItem.ref)).toContain('data-pack-outcome="refused"');
    expect(text(row(html, widenItem.ref))).toContain(
      "Only a person's approval can apply this"
    );
    expect(row(html, sessionItem(1).ref)).toContain(
      'data-pack-outcome="skipped_by_reviewer"'
    );
    // No decision is offered on an applied pack.
    expect(html).not.toContain("data-pack-decision");
  });

  it("offers Undo only on an applied item whose action has an undo, through revertItem", () => {
    state.proposal = applied();
    render();
    const undos = [...presses.keys()].filter((k) => k.startsWith("undo-item:"));
    expect(undos).toEqual([`undo-item:${mergeItem.ref}`]);
    presses.get(`undo-item:${mergeItem.ref}`)!();
    expect(calls).toEqual([
      {
        door: "revertItem",
        input: { proposalId: PACK_IDS.PROPOSAL, ref: mergeItem.ref },
      },
    ]);
  });

  it("an item being undone, then undone, is said honestly, with no second Undo", () => {
    for (const outcome of ["reverting", "reverted"] as const) {
      state.proposal = packProposal(
        packData([mergeItem], {
          outcomes: { [mergeItem.ref]: { outcome, at: AT, appliedAt: AT } },
        }),
        "approved"
      );
      presses.clear();
      const html = packSection(render());
      expect(row(html, mergeItem.ref)).toContain(
        `data-pack-outcome="${outcome}"`
      );
      expect(presses.has(`undo-item:${mergeItem.ref}`)).toBe(false);
    }
  });
});

describe("a cleanup pack whose items cannot be read", () => {
  it("is a failed read with Try again, never an empty or a fine pack", () => {
    state.proposal = packProposal(
      packData([{ ref: "broken", action: "merge_entities" }])
    );
    const html = render();
    const section = packSection(html);
    expect(section).toContain("data-pack-read-failed");
    expect(section).toContain('role="alert"');
    expect(text(section)).toContain("This pack’s items couldn’t be read");
    expect(presses.has("Try again")).toBe(true);
    expect(html).not.toContain("data-pack-item=");
    expect(text(section)).not.toMatch(/Applies \d/);
  });

  it("an unreadable item beside readable ones is counted, never dropped", () => {
    state.proposal = packProposal(packData([mergeItem, { broken: true }]));
    const html = packSection(render());
    expect(html).toContain("data-pack-unreadable");
    expect(text(html)).toContain("1 item could not be read");
  });
});

describe("an update pack (a batch update's items) on its request page", () => {
  /** The batch id: the pack's targetId, no entity. */
  const BATCH = "88888888-8888-4888-8888-888888888888";
  const itemId = (n: number) =>
    `99999999-9999-4999-8999-${String(n).padStart(12, "0")}`;
  const item = (n: number) => ({
    id: itemId(n),
    ref: itemId(n),
    patch: { properties: { status: "superseded" }, expectedStatus: "open" },
    before: { properties: { status: "open" } },
    subject: { kind: "finding", name: `Twin finding ${n}` },
  });
  /** As `proposals.get` returns it: the items inside the request envelope. */
  const updatePack = (extra: Record<string, unknown> = {}) => {
    const data = {
      data: {
        id: BATCH,
        type: "finding",
        items: [1, 2, 3, 4, 5, 6, 7].map(item),
        schema: 1,
        batchId: BATCH,
      },
      summary: "Update pack",
      targetId: BATCH,
      changeType: "update_pack",
      targetType: "entity",
      ...extra,
    };
    return {
      ...packProposal(data),
      targetType: "entity",
      targetId: BATCH,
      proposalType: "update_pack",
      request: { targetType: "entity", targetId: BATCH, data: data.data },
      review: {
        reasoning: "Findings sweep: supersede twins",
        changes: [
          {
            path: "type",
            label: "Type",
            operation: "update",
            after: "finding",
          },
        ],
      },
    };
  };

  it("draws the pack's items, never opens on its batch id", () => {
    state.proposal = updatePack();
    const html = render();
    // Without the fix the page hopped to `/open/entity/<batch id>`.
    expect(html).not.toContain(`/open/entity/${BATCH}`);
    const section = packSection(html);
    expect(section).not.toBe("");
    expect(section.match(/data-pack-item=/g)).toHaveLength(5);
    expect(presses.has("Show all 7 items")).toBe(true);
    expect(text(section)).toContain("Applies 7 of 7");
    const first = row(section, itemId(1));
    expect(text(first)).toContain("Twin finding 1");
    expect(text(first)).toContain(
      `Status: ${resolveStatusLabel("open")} → ${resolveStatusLabel("superseded")}`
    );
    expect(first).toContain(`href="/open/entity/${itemId(1)}"`);
    expect(first).toContain('data-pack-decision="apply"');
  });

  it("each item is applied or left out through the pod's per-item door", () => {
    state.proposal = updatePack({
      dispositions: { [itemId(2)]: { status: "reject" } },
    });
    const html = packSection(render());
    expect(row(html, itemId(2))).toContain('data-pack-decision="leave_out"');
    expect(text(html)).toContain("Applies 6 of 7");
    expect(text(html)).toContain("1 left out");
    const menu = (name: string) => {
      const act = actions.get(`What to do with ${name}`);
      if (!act) throw new Error(`no menu for ${name}`);
      return act;
    };
    menu("Twin finding 1")("leave_out");
    menu("Twin finding 2")("apply");
    expect(calls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: PACK_IDS.PROPOSAL, itemRef: itemId(1) },
      },
      {
        door: "restoreItem",
        input: { proposalId: PACK_IDS.PROPOSAL, itemRef: itemId(2) },
      },
    ]);
  });
});

describe("a pack of links", () => {
  const links = (n: number) =>
    packProposal(packData([1, 2, 3].slice(0, n).map((i) => linkItem(i))));

  it("draws each link as source, verb, target, the claim under it", () => {
    state.proposal = links(2);
    const html = packSection(render());
    const first = row(html, linkItem(1).ref);
    expect(first).toContain("data-pack-link=");
    expect(text(first)).toContain("Note 1");
    expect(text(first)).toContain("Relates to");
    expect(text(first)).toContain("Target 1");
    expect(first).toContain(
      'href="/open/entity/99999999-9999-4999-8999-000000000001"'
    );
    expect(text(first)).toContain("Quote 1: the note is about the target");
    // Said once: the cleanup caption must not repeat the verb and target.
    expect(text(first).match(/Target 1/g)).toHaveLength(1);
  });

  it("draws the picture of a small pack, summed in words", () => {
    state.proposal = links(3);
    const html = packSection(render());
    expect(html).toContain("data-link-picture=");
    expect(text(html)).toContain("3 items linked to 3 things");
    // A picture repeats the list: hidden from a screen reader.
    expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  });

  it("draws no picture for a pack with no link", () => {
    state.proposal = packProposal(packData([mergeItem]));
    expect(packSection(render())).not.toContain("data-link-picture=");
  });
});

describe("many records to delete with one approval", () => {
  const REMOVAL_ID = "77777777-7777-4777-8777-777777777777";
  const recordId = (n: number) =>
    `88888888-8888-4888-8888-${String(n).padStart(12, "0")}`;
  const removal = (
    count: number,
    extra: Record<string, unknown> = {},
    more: Record<string, unknown> = {}
  ) => {
    const pack = {
      id: REMOVAL_ID,
      schema: "delete_pack/1",
      batchId: REMOVAL_ID,
      filedAt: "2026-12-29T00:00:00.000Z",
      total: count,
      kinds: [
        { kind: "note", count: count - 1 },
        { kind: "task", count: 1 },
      ],
      items: Array.from({ length: count }, (_, i) => ({
        ref: recordId(i),
        name: `Old record ${i}`,
        kind: i === 0 ? "task" : "note",
      })),
      ...more,
    };
    const data = {
      data: pack,
      targetId: REMOVAL_ID,
      changeType: "delete_pack",
      targetType: "entity",
      ...extra,
    };
    return {
      ...packProposal(data),
      targetType: "entity",
      targetId: REMOVAL_ID,
      proposalType: "delete_pack",
      request: { targetType: "entity", targetId: REMOVAL_ID, data: pack },
      review: { reasoning: "The list was taken out of its source" },
    };
  };

  it("says how many of which kind go, why, and what stays; draws a sample, never all", () => {
    state.proposal = removal(6400);
    const html = render();
    expect(html).not.toContain(`/open/entity/${REMOVAL_ID}`);
    expect(text(html)).toContain("The list was taken out of its source");
    const section = packSection(html);
    expect(text(section)).toContain("6,399 notes · 1 task");
    expect(text(section)).toContain("Everything else stays.");
    expect(section.match(/data-pack-item=/g)).toHaveLength(5);
    expect(presses.has("Show 100 more (5 of 6,400 shown)")).toBe(true);
    const first = row(section, recordId(0));
    expect(first).toContain(`href="/open/entity/${recordId(0)}"`);
    expect(text(first)).toContain("Delete");
    actions.get("What to do with Old record 0")!("leave_out");
    expect(calls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: PACK_IDS.PROPOSAL, itemRef: recordId(0) },
      },
    ]);
  });

  it("applied: what went, what stayed and why, in words", () => {
    const at = "2026-12-29T00:01:00.000Z";
    state.proposal = {
      ...removal(3, {
        outcomes: {
          [recordId(0)]: { outcome: "applied", at },
          [recordId(1)]: { outcome: "refused", reason: "changed", at },
          [recordId(2)]: { outcome: "refused", reason: "gone", at },
        },
      }),
      status: "approved",
    };
    const said = text(packSection(render()));
    expect(said).toContain("1 deleted");
    expect(said).toContain(
      "1 not deleted: a person changed it after this was asked"
    );
    expect(said).toContain("1 not deleted: it was already gone");
  });

  it.each(["approval_failed", "rejected", "withdrawn", "expired"])(
    "%s with records gone: it offers its own Undo; none gone, none offered",
    (status) => {
      const at = "2026-12-29T00:01:00.000Z";
      const outcomes = { [recordId(0)]: { outcome: "applied", at } };
      state.proposal = { ...removal(3, { outcomes }), status };
      expect(text(render())).toContain("1 deleted");
      presses.get(`undo-removal:${PACK_IDS.PROPOSAL}`)!();
      expect(calls).toEqual([
        { door: "revert", input: { proposalId: PACK_IDS.PROPOSAL } },
      ]);
      presses.clear();
      state.proposal = { ...removal(3), status };
      render();
      expect(presses.has(`undo-removal:${PACK_IDS.PROPOSAL}`)).toBe(false);
    }
  );

  const SPANNING = {
    spaces: [
      { id: "s-studio", count: 4 },
      { id: "s-closed", count: 2 },
      { id: null, count: 1 },
    ],
  };

  it("names the spaces it spans, and only the ones the reader may open", () => {
    state.proposal = removal(7, {}, SPANNING);
    state.spaces = [{ id: "s-studio", name: "Studio" }];
    expect(text(packSection(render()))).toContain(
      "In 2 spaces: Studio (4) · 1 you can’t open (2) · in no space (1)"
    );
    // Not read yet, or not readable: how many, never "you can't open".
    state.spaces = undefined;
    const unread = text(packSection(render()));
    expect(unread).toContain("In 2 spaces");
    expect(unread).not.toContain("open (");
    // One place: nothing to tell apart.
    state.proposal = removal(7);
    expect(packSection(render())).not.toContain("data-removal-spaces");
  });

  it("says what the next sync does with records a connected source brought", () => {
    state.proposal = removal(
      7,
      {},
      { synced: { count: 5, providers: ["github"] } }
    );
    expect(text(packSection(render()))).toContain(
      "5 records came from a connected source (GitHub). Its next sync will not bring them back; Undo does."
    );
    state.proposal = removal(7);
    expect(text(packSection(render()))).not.toContain("connected source");
  });

  it("still warns, naming no source, when the person may see none of the links", () => {
    state.proposal = removal(7, {}, { synced: { count: 2, providers: [] } });
    const said = text(packSection(render()));
    expect(said).toContain(
      "2 records came from a connection. Its next sync will not bring them back; Undo does."
    );
    expect(said).not.toContain("()");
  });

  it.each(["en", "fr"] as const)(
    "songs are never called goals, though their kind shares a goal's token (%s)",
    (locale) => {
      setAmbientCatalogLocale(locale);
      try {
        state.proposal = removal(
          3,
          {},
          {
            kinds: [{ kind: "track", count: 3 }],
            items: [0, 1, 2].map((i) => ({
              ref: recordId(i),
              name: null,
              kind: "track",
            })),
          }
        );
        const said = text(packSection(render()));
        expect(said).toContain("3 tracks");
        expect(said).not.toMatch(/goal|objectif/i);
      } finally {
        setAmbientCatalogLocale("en");
      }
    }
  );

  it("in French", () => {
    setAmbientCatalogLocale("fr");
    try {
      state.proposal = removal(
        7,
        {},
        { ...SPANNING, synced: { count: 5, providers: ["github"] } }
      );
      state.spaces = [{ id: "s-studio", name: "Studio" }];
      const said = text(packSection(render()));
      expect(said).toContain("Tout le reste est conservé.");
      expect(said).toContain(
        "Dans 2 espaces : Studio (4) · 1 que vous ne pouvez pas ouvrir (2) · dans aucun espace (1)"
      );
      expect(said).toContain(
        "5 fiches viennent d’une source connectée (GitHub). Sa prochaine synchronisation ne les ramènera pas ; Annuler le fait."
      );
    } finally {
      setAmbientCatalogLocale("en");
    }
  });
});
