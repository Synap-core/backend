/**
 * Wave 7 slice 2: a PENDING request about an entity draws the ENTITY, its
 * change on it, inside the dashed frame (design fe9803a4 §2.4, §6.3, §6.4).
 * Rendered through the real page (`ProposalReview`) and driven: every
 * button's `onPress` is recorded as it renders, then pressed, and the tRPC
 * input that reaches the pod's per-item doors is asserted.
 *
 * Covered: a create (every value plain), an update (before struck, after
 * underlined, the gutter glyph, the unchanged fields drawn then folded), a
 * field that moved since it was asked (its value now), a status move in the
 * entity's status slot, a delete struck, a capture with Leave out / Put back
 * (`rejectItem` / `restoreItem`), a reader the entity's read refuses (only
 * what the request sets, one line why), and the approved fold still drawing
 * the change.
 */
import { createElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));

vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/dynamic", async () => {
  const { default: MarkdownView } =
    await import("../../_lib/object/content/markdown-view");
  return { default: () => MarkdownView };
});

/* The entity body's sections that read on their own. */
vi.mock("../../_lib/object/views/work-section", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../_lib/object/views/work-section")
  >()),
  WorkSection: () => null,
}));
vi.mock("../../_lib/object/views/rules-around-section", () => ({
  RulesAroundSection: () => null,
}));
vi.mock("../../_lib/object/surfaces-section", () => ({
  SurfacesSection: () => null,
}));
vi.mock("../../_lib/object/connected-objects", () => ({
  ConnectedObjects: () => null,
}));
// The members section reads `relations.members`: not this suite's subject.
vi.mock("../../_lib/object/members-section", () => ({
  MembersSection: () => null,
}));
/* No renderer bound: the entity-detail slot draws its fallback (the fields). */
vi.mock("../../_lib/object/content/rendered-object", () => ({
  RenderedObject: (props: {
    subject: { entityId: string; slot: string; profileSlug?: string };
    fallback: unknown;
    proposed?: unknown;
  }) =>
    createElement(
      "div",
      {
        "data-rendered-object": props.subject.slot,
        "data-rendered-entity": props.subject.entityId,
        "data-rendered-kind": props.subject.profileSlug,
        // What the entity's renderer cell would be handed (contract v9).
        "data-rendered-proposed": props.proposed
          ? JSON.stringify(props.proposed)
          : undefined,
      },
      props.fallback as never
    ),
}));

/* Hoisted with the mocks: `vi.mock` factories run before module scope. */
const { state, presses, itemCalls, itemDoor, ids } = vi.hoisted(() => {
  const itemCalls: Array<{ door: string; input: unknown }> = [];
  return {
    state: {
      proposal: null as unknown,
      /** What `entities.get` answers: the entity as it is now. */
      entity: (() => ({
        data: undefined,
        isLoading: false,
        error: null,
      })) as () => unknown,
      /** A kind's definitions (`profiles.get`). */
      kindDefs: [] as unknown[],
    },
    presses: new Map<string, () => void>(),
    itemCalls,
    itemDoor: (door: string) => ({
      useMutation: () => ({
        mutate: (input: unknown) => itemCalls.push({ door, input }),
        isPending: false,
      }),
    }),
    ids: {
      PROPOSAL: "11111111-1111-4111-8111-111111111111",
      ACME: "77777777-7777-4777-8777-777777777777",
      AGENT: "55555555-5555-4555-8555-555555555555",
    },
  };
});

/* Record each button's press under a stable key: a verb button's
   `data-verb` (with its item's ref), else its text. */
vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const verb = props["data-verb"] as string | undefined;
    const ref = props["data-item-ref"] as string | undefined;
    const key =
      (verb && ref ? `${verb}:${ref}` : verb) ??
      (typeof props.children === "string" ? props.children : undefined);
    if (key && typeof props.onPress === "function") {
      presses.set(key, props.onPress as () => void);
    }
    return createElement(real.Button, props as never);
  };
  return { ...real, Button, addToast: () => "", closeToast() {} };
});

vi.mock("../../../lib/trpc", async () => ({
  trpc: {
    presence: (
      await import("../../_lib/presence/__tests__/trpc-double")
    ).presenceTrpcDouble(),
    useUtils: () => ({
      proposals: { invalidate() {}, get: { getData: () => undefined } },
      signals: { invalidate() {} },
    }),
    surfaces: { context: { useQuery: () => ({ data: { brand: null } }) } },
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
      source: {
        useQuery: () => ({
          data: {
            targets: [{ kind: "agent", id: ids.AGENT, label: "Claude-code" }],
          },
        }),
      },
      approve: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      reject: { useMutation: () => ({ mutate() {}, isPending: false }) },
      rejectItem: itemDoor("rejectItem"),
      restoreItem: itemDoor("restoreItem"),
      revert: {
        useMutation: () => ({
          mutateAsync: async () => ({ success: true }),
          isPending: false,
        }),
      },
      reopen: {
        useMutation: () => ({
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
      revise: { useMutation: () => ({ mutate() {}, isPending: false }) },
      // What work can start once it applied: none here.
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
    },
    profiles: {
      get: {
        useQuery: (_input: unknown, opts: { enabled?: boolean }) => ({
          data: opts?.enabled
            ? { effectiveProperties: state.kindDefs }
            : undefined,
        }),
      },
    },
    entities: {
      get: {
        useQuery: () => ({ refetch() {}, ...(state.entity() as object) }),
      },
    },
    lifecycle: {
      statusOf: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
    documents: {
      get: {
        useQuery: () => ({ data: undefined, isLoading: false, error: null }),
      },
    },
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
        useQuery: () => ({
          data: { signals: [] },
          isLoading: false,
          error: null,
        }),
      },
    },
    workspaces: { get: { useQuery: () => ({ data: undefined }) } },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" details />
  );

const press = (key: string) => {
  const fn = presses.get(key);
  expect(fn, `a button "${key}" was rendered`).toBeTypeOf("function");
  fn!();
};

/** The proposed frame and what it holds (to the end of its section). */
const frameOf = (html: string) => {
  const at = html.indexOf("data-proposed-frame");
  expect(at, "a proposed frame is drawn").toBeGreaterThan(-1);
  return html.slice(at);
};
/** One field's row, from its mark to the next row (or the end of the list). */
const rowOf = (html: string, key: string) => {
  const at = html.indexOf(`data-record-field="${key}"`);
  expect(at, `the row ${key} is drawn`).toBeGreaterThan(-1);
  const next = html.indexOf("data-record-field=", at + 20);
  const end = html.indexOf("</dl>", at);
  return html.slice(at, next > -1 && next < end ? next : end);
};
const count = (html: string, needle: string) => html.split(needle).length - 1;

/** A company: a status with options, then its facts by declared order. */
const COMPANY_DEFS = [
  { slug: "owner", valueType: "string", displayOrder: 1 },
  { slug: "website", valueType: "string", displayOrder: 2 },
  { slug: "size", valueType: "string", displayOrder: 3 },
  { slug: "fax", valueType: "string", displayOrder: 4 },
  { slug: "industry", valueType: "string", displayOrder: 5 },
  { slug: "city", valueType: "string", displayOrder: 6 },
  { slug: "country", valueType: "string", displayOrder: 7 },
  { slug: "founded", valueType: "string", displayOrder: 8 },
  {
    slug: "status",
    valueType: "string",
    displayOrder: 9,
    constraints: { enum: ["prospect", "client"] },
  },
];

/** The company as `entities.get({ includeProfile })` answers it now. */
function liveAcme(extra: Record<string, unknown> = {}) {
  return () => ({
    data: {
      entity: {
        id: ids.ACME,
        title: "Acme Corp",
        profileSlug: "company",
        workspaceId: null,
        documentId: null,
        properties: {
          status: "prospect",
          owner: "OWNER-LEA",
          website: "WEBSITE-OLD",
          fax: "FAX-OLD",
          industry: "INDUSTRY-ROBOTS",
          city: "CITY-LYON",
          country: "COUNTRY-FR",
          founded: "FOUNDED-1999",
          ...extra,
        },
        updatedAt: new Date(),
      },
      profile: { slug: "company", displayName: "Company" },
      effectiveProperties: COMPANY_DEFS,
    },
    isLoading: false,
    error: null,
  });
}

function base(
  status: string,
  proposalType: string,
  payload: unknown,
  review: unknown,
  extra: Record<string, unknown> = {}
) {
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "entity",
    targetId: ids.ACME,
    targetName: "Acme Corp",
    proposalType,
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    reviewedAt: new Date(Date.now() - 1_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    approverName: "Grace Hopper",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: { data: payload, changeType: proposalType, targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: ids.ACME,
      changeType: proposalType,
      data: payload,
    },
    review,
    ...extra,
  };
}

/** An agent's update of the company: website rewritten, size added, fax removed. */
function acmeUpdate(
  status = "pending",
  drift: "unchanged" | "changed_since" = "unchanged",
  extra: Record<string, unknown> = {}
) {
  return base(
    status,
    "update",
    { properties: { website: "WEBSITE-NEW", size: "SIZE-NEW", fax: null } },
    {
      changes: [
        {
          path: "properties.website",
          label: "Website",
          operation: "update",
          before: "WEBSITE-ASKED-FROM",
          after: "WEBSITE-NEW",
          drift,
        },
        {
          path: "properties.size",
          label: "Size",
          operation: "create",
          after: "SIZE-NEW",
        },
        {
          path: "properties.fax",
          label: "Fax",
          operation: "delete",
          before: "FAX-OLD",
        },
      ],
    },
    extra
  );
}

beforeEach(() => {
  presses.clear();
  itemCalls.length = 0;
  state.kindDefs = COMPANY_DEFS;
  state.entity = liveAcme();
});

describe("a pending update: the entity, its change on it", () => {
  it("draws it in the dashed frame, each change marked in place", () => {
    state.proposal = acmeUpdate();
    const html = render();
    const frame = frameOf(html);
    expect(frame.startsWith('data-proposed-frame="proposed"')).toBe(true);
    expect(text(frame)).toContain("Proposed · 3 changes");

    // The rewrite: the before struck, the after underlined, the glyph.
    const website = rowOf(html, "properties.website");
    expect(website).toContain('data-layer-mark="change"');
    expect(website).toContain('data-change-gutter="change"');
    expect(website).toMatch(/<del[^>]*line-through[^>]*>.*WEBSITE-ASKED-FROM/);
    expect(website).toMatch(/<ins[^>]*\bunderline\b[^>]*>.*WEBSITE-NEW/);
    // An added field: underlined, its own glyph; nothing struck.
    const size = rowOf(html, "properties.size");
    expect(size).toContain('data-change-gutter="add"');
    expect(size).toMatch(/<ins[^>]*>.*SIZE-NEW/);
    expect(size).not.toContain("<del");
    // A removed field: struck, with the word.
    const fax = rowOf(html, "properties.fax");
    expect(fax).toContain('data-change-gutter="del"');
    expect(fax).toMatch(/<del[^>]*>.*FAX-OLD/);
    expect(text(fax)).toContain("removed");
  });

  it("draws the fields it leaves alone as the entity's page plans them, the rest folded", () => {
    state.proposal = acmeUpdate();
    const html = render();
    // Status first (the plan's hero), plain.
    const firstRow = html.indexOf("data-record-field=");
    expect(html.slice(firstRow)).toMatch(
      /^data-record-field="properties\.status" data-layer-mark="same"/
    );
    expect(rowOf(html, "properties.owner")).toContain('data-layer-mark="same"');
    expect(text(html)).toContain("OWNER-LEA");
    // The live value of a changed field is not drawn beside its change.
    expect(text(html)).not.toContain("WEBSITE-OLD");
    // Four unchanged in view, the rest behind the fold, every change shown.
    expect(count(html, 'data-layer-mark="same"')).toBe(4);
    expect(text(html)).not.toContain("FOUNDED-1999");
    expect(presses.has("Show all 9 fields")).toBe(true);
  });

  it("a field that moved since it was asked says so, with its value now", () => {
    state.proposal = acmeUpdate("pending", "changed_since");
    state.entity = liveAcme({ website: "WEBSITE-NOW" });
    const html = render();
    const website = rowOf(html, "properties.website");
    expect(website).toContain("data-layer-drift");
    expect(text(website)).toMatch(/Changed since asked · Now WEBSITE-NOW/);
  });

  it("a reader who cannot open the entity sees only what the request sets, and why", () => {
    state.proposal = acmeUpdate("pending", "changed_since");
    state.entity = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "FORBIDDEN" } },
    });
    const html = render();
    const frame = frameOf(html);
    // Its kind came from the read it refused: said without one.
    expect(text(frame)).toContain(
      "You can’t open what this changes, so only what this request would set is shown."
    );
    expect(text(frame)).toContain("WEBSITE-NEW");
    expect(text(frame)).toContain("SIZE-NEW");
    // No before, no value now, no field it leaves alone.
    expect(html).not.toContain("WEBSITE-ASKED-FROM");
    expect(html).not.toContain("FAX-OLD");
    expect(html).not.toContain("data-layer-drift");
    expect(html).not.toContain('data-layer-mark="same"');
    expect(html).not.toContain("<del");
  });

  it("a failed read of the entity is said with Try again, never drawn as no fields", () => {
    state.proposal = acmeUpdate();
    state.entity = () => ({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    const html = render();
    expect(html).toContain("data-layer-unread");
    expect(presses.has("Try again")).toBe(true);
    expect(html).not.toContain("boom");
    expect(text(html)).toContain("WEBSITE-NEW");
  });
});

describe("a pending status move: in the entity's own status slot", () => {
  it("draws the pair where the status sits, the entity's other fields around it", () => {
    const payload = {
      entityId: ids.ACME,
      property: "status",
      expectedFrom: "prospect",
      to: "client",
    };
    state.proposal = base(
      "pending",
      "transition",
      payload,
      {
        changes: [
          { path: "to", label: "To", operation: "set", after: "client" },
        ],
      },
      {
        statusMove: {
          property: "status",
          from: { key: "prospect", label: "Prospect", category: "active" },
          to: { key: "client", label: "Client", category: "done" },
          subjectKind: "company",
          subjectName: "Acme Corp",
        },
      }
    );
    const html = render();
    const frame = frameOf(html);
    expect(text(frame)).toContain("Proposed · Status");
    const slot = frame.slice(frame.indexOf("data-status-slot"));
    expect(frame.indexOf("data-status-slot")).toBeGreaterThan(-1);
    expect(slot).toContain('data-status-key="prospect"');
    expect(slot).toContain('data-status-key="client"');
    // The status row it stands in for is not drawn again.
    expect(html).not.toContain('data-record-field="properties.status"');
    // The entity around it.
    expect(rowOf(html, "properties.owner")).toContain('data-layer-mark="same"');
    expect(html.indexOf("data-status-slot")).toBeLessThan(
      html.indexOf('data-record-field="properties.owner"')
    );
  });
});

describe("a pending delete: the entity struck", () => {
  it("strikes each value, says it will be removed once, on the frame", () => {
    state.proposal = base(
      "pending",
      "delete",
      { id: ids.ACME },
      {
        changes: [
          {
            path: "properties.city",
            label: "City",
            operation: "delete",
            before: "CITY-LYON",
          },
          {
            path: "properties.owner",
            label: "Owner",
            operation: "delete",
            before: "OWNER-LEA",
          },
        ],
      }
    );
    const html = render();
    const frame = frameOf(html);
    expect(text(frame)).toContain("Proposed · Will be removed");
    expect(frame).toContain('data-proposed-op="delete"');
    expect(rowOf(html, "properties.city")).toMatch(/<del[^>]*>.*CITY-LYON/);
    expect(rowOf(html, "properties.owner")).toMatch(/<del[^>]*>.*OWNER-LEA/);
    // The frame says it once; no "removed" per row, no gutter per row.
    for (const key of ["properties.city", "properties.owner"]) {
      expect(text(rowOf(html, key))).not.toMatch(/\bremoved\b/);
    }
    expect(frame).not.toContain("data-change-gutter");
  });
});

describe("a pending create: the entity as it will be", () => {
  it("draws every value plain, the frame saying New", () => {
    state.proposal = base(
      "pending",
      "create",
      {
        title: "Acme Corp",
        profileSlug: "company",
        properties: { city: "CITY-PARIS", owner: "OWNER-NEW" },
      },
      {
        changes: [
          {
            path: "title",
            label: "Title",
            operation: "create",
            after: "Acme Corp",
          },
          {
            path: "profileSlug",
            label: "Kind",
            operation: "create",
            after: "company",
          },
          {
            path: "properties.city",
            label: "City",
            operation: "create",
            after: "CITY-PARIS",
          },
          {
            path: "properties.owner",
            label: "Owner",
            operation: "create",
            after: "OWNER-NEW",
          },
        ],
      },
      { targetId: null }
    );
    const html = render();
    const frame = frameOf(html);
    expect(text(frame)).toContain("Proposed · New");
    expect(count(frame, 'data-layer-mark="new"')).toBe(2);
    expect(frame).not.toContain("<ins");
    expect(frame).not.toContain("<del");
    expect(frame).not.toContain("data-change-gutter");
    // In the page's order: the owner (declared first) before the city.
    expect(frame.indexOf("OWNER-NEW")).toBeLessThan(
      frame.indexOf("CITY-PARIS")
    );
  });
});

describe("a capture of several items: one frame each, each may be left out", () => {
  const capture = (dispositions?: Record<string, unknown>) => {
    const data = {
      operations: [
        {
          op: "create_entity",
          ref: "e0",
          profileSlug: "company",
          title: "ITEM-ACME",
        },
        {
          op: "create_entity",
          ref: "e1",
          profileSlug: "company",
          title: "ITEM-GLOBEX",
        },
        {
          op: "create_entity",
          ref: "e2",
          profileSlug: "company",
          title: "ITEM-INITECH",
        },
      ],
      ...(dispositions ? { dispositions } : {}),
    };
    return {
      ...base("pending", "create", data, { changes: [] }),
      targetId: null,
      data,
      request: { targetType: "entity", changeType: "create", data },
    };
  };

  it("frames each item, and Leave out calls the pod's item door with its ref", () => {
    state.proposal = capture();
    const html = render();
    expect(count(html, 'data-proposed-frame="proposed"')).toBe(3);
    for (const ref of ["e0", "e1", "e2"]) {
      expect(presses.has(`leave-out:${ref}`)).toBe(true);
    }
    press("leave-out:e1");
    expect(itemCalls).toEqual([
      {
        door: "rejectItem",
        input: { proposalId: ids.PROPOSAL, itemRef: "e1" },
      },
    ]);
  });

  it("an item left out reads struck in a muted frame, and Put back restores it", () => {
    state.proposal = capture({ e1: { status: "reject" } });
    const html = render();
    const item = html.slice(
      html.lastIndexOf(
        "data-proposed-frame",
        html.indexOf('data-proposed-record="e1"')
      ),
      html.indexOf('data-proposed-record="e2"')
    );
    expect(item.startsWith('data-proposed-frame="set-aside"')).toBe(true);
    expect(text(item)).toContain("Left out");
    expect(item).toContain("data-left-out");
    expect(item).toMatch(/<h2[^>]*line-through[^>]*>ITEM-GLOBEX/);
    expect(presses.has("leave-out:e1")).toBe(false);
    press("put-back:e1");
    expect(itemCalls).toEqual([
      {
        door: "restoreItem",
        input: { proposalId: ids.PROPOSAL, itemRef: "e1" },
      },
    ]);
    // The others still to decide, in their own frames.
    expect(count(html, 'data-proposed-frame="proposed"')).toBe(2);
  });

  it("a decided capture offers no Leave out", () => {
    state.proposal = { ...capture(), status: "rejected" };
    render();
    expect([...presses.keys()].some((k) => k.startsWith("leave-out"))).toBe(
      false
    );
  });
});

describe("approved: the change still drawn, folded under the live entity", () => {
  it("the fold holds the change with its marks, no live fields in it", () => {
    state.proposal = acmeUpdate("approved", "unchanged", {
      landed: [
        {
          id: ids.ACME,
          kind: "entity",
          name: "Acme Corp",
          role: "updated",
          profileSlug: "company",
          next: null,
        },
      ],
    });
    const html = render();
    const fold = html.slice(html.indexOf("data-what-changed"));
    expect(html.indexOf("data-what-changed")).toBeGreaterThan(-1);
    expect(fold).toContain('data-proposed-frame="applied"');
    expect(fold).toMatch(/<del[^>]*>.*WEBSITE-ASKED-FROM/);
    expect(fold).toMatch(/<ins[^>]*>.*WEBSITE-NEW/);
    // As it was asked: the entity's other fields are the live object's.
    expect(fold).not.toContain('data-layer-mark="same"');
    expect(text(fold)).not.toContain("Leave out");
  });
});

describe("the entity's own renderer draws the change, when its cell declared it (contract v9)", () => {
  /** What the page hands the entity's renderer, read back from the stand-in. */
  const handed = (html: string): unknown => {
    const m = html.match(/data-rendered-proposed="([^"]*)"/);
    if (!m) return null;
    return JSON.parse(
      m[1]!
        .replace(/&quot;/g, '"')
        .replace(/&#x27;/g, "'")
        .replace(/&amp;/g, "&")
    );
  };

  it("a pending update the reader can read: the renderer gets exactly the request's fields, the field list under it", () => {
    state.proposal = acmeUpdate();
    const html = render();
    const frame = frameOf(html);
    expect(frame).toContain('data-rendered-object="entity-detail"');
    expect(frame).toContain(`data-rendered-entity="${ids.ACME}"`);
    expect(frame).toContain('data-rendered-kind="company"');
    expect(handed(html)).toEqual({
      op: "update",
      fields: [
        {
          path: "properties.website",
          op: "change",
          before: "WEBSITE-ASKED-FROM",
          after: "WEBSITE-NEW",
          drift: "unchanged",
        },
        {
          path: "properties.size",
          op: "add",
          after: "SIZE-NEW",
          drift: "unknown",
        },
        {
          path: "properties.fax",
          op: "remove",
          before: "FAX-OLD",
          drift: "unknown",
        },
      ],
    });
    // The page's own drawing is what shows until (and unless) a cell draws.
    expect(rowOf(html, "properties.website")).toContain(
      'data-layer-mark="change"'
    );
  });

  it("a reader who cannot read the entity: no renderer, only what the request sets", () => {
    state.proposal = acmeUpdate();
    state.entity = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "FORBIDDEN" } },
    });
    const html = render();
    expect(html).not.toContain("data-rendered-object");
    expect(handed(html)).toBeNull();
  });

  it("a decided request hands the renderer nothing", () => {
    state.proposal = acmeUpdate("rejected");
    expect(handed(render())).toBeNull();
  });
});
