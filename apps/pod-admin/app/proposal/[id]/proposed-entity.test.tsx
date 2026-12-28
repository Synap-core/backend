/**
 * Wave 7 slice 3: an approved request whose change landed on an ENTITY is
 * that entity (founder, 1 Dec 2026: "after we validate, this page should
 * transform into the entity itself"). Rendered through the real page
 * (`ProposalReview`), the entity drawn by the one entity body its own page
 * uses (`EntityBody`), the decided line on top carrying the one Open, the
 * change folded under it. Pending, rejected and undone stay the request.
 *
 * The body's own reads that are not the point here (its work, rules,
 * surfaces, connections) are stubbed; the entity-detail slot draws its
 * fallback, the real field list, as it does when no renderer is bound.
 */
import { createElement } from "react";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

/* The signed-in reader (`lib/viewer-id`): a request whose `reviewedBy` is
   this id was decided by the reader, and reads "you". */
const VIEWER_ID = "e4180000-0000-4000-8000-00000000a11e";
vi.mock("../../../lib/viewer-id", () => ({
  useViewerId: () => "e4180000-0000-4000-8000-00000000a11e",
}));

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
    subject: { entityId: string; slot: string };
    fallback: unknown;
  }) =>
    createElement(
      "div",
      {
        "data-rendered-object": props.subject.slot,
        "data-rendered-entity": props.subject.entityId,
      },
      props.fallback as never
    ),
}));

const { state, presses, revertCalls, ids } = vi.hoisted(() => ({
  state: {
    proposal: null as unknown,
    /** What `entities.get` answers: the entity as it is now. */
    entity: (() => ({
      data: undefined,
      isLoading: false,
      error: null,
    })) as () => unknown,
  },
  presses: new Map<string, () => void>(),
  revertCalls: [] as unknown[],
  ids: {
    PROPOSAL: "11111111-1111-4111-8111-111111111111",
    TASK: "77777777-7777-4777-8777-777777777777",
    AGENT: "55555555-5555-4555-8555-555555555555",
  },
}));

vi.mock("@heroui/react", async (importOriginal) => {
  const real = await importOriginal<typeof import("@heroui/react")>();
  const Button = (props: Record<string, unknown>) => {
    const key =
      (props["data-verb"] as string | undefined) ??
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
      proposals: { invalidate() {} },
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
      revert: {
        useMutation: () => ({
          mutateAsync: async (input: unknown) => {
            revertCalls.push(input);
            return { success: true };
          },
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
    profiles: { get: { useQuery: () => ({ data: undefined }) } },
    entities: {
      get: {
        useQuery: () => ({ refetch() {}, ...(state.entity() as object) }),
      },
    },
    // The entity's next move rides the work read: nothing to do here.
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
import { landedEntityOf } from "./proposal-review-model";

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

const headingOf = (html: string) =>
  text(html.slice(html.indexOf("<h1"), html.indexOf("</h1>"))).trim();
/** The fold's opening tag. */
const foldTag = (html: string) =>
  html.match(/<details\b[^>]*data-what-changed[^>]*>/)?.[0] ?? "";
const foldOf = (html: string) => html.slice(html.indexOf("data-what-changed"));
/** The live object: from its mark to the fold (or the end). */
const liveOf = (html: string) => {
  const at = html.indexOf("data-live-object");
  const fold = html.indexOf("data-what-changed");
  return html.slice(at, fold > at ? fold : undefined);
};
const count = (html: string, needle: string) => html.split(needle).length - 1;

/** The task's kind: a status with its declared options, and a note. */
const TASK_DEFS = [
  {
    slug: "status",
    valueType: "string",
    constraints: { enum: ["ready", "merged"] },
  },
  { slug: "owner", valueType: "string" },
];

/** The entity as `entities.get({ includeProfile })` answers it now. */
function liveTask(properties: Record<string, unknown>) {
  return () => ({
    data: {
      entity: {
        id: ids.TASK,
        title: "Ship the onboarding",
        profileSlug: "task",
        workspaceId: null,
        documentId: null,
        properties,
        updatedAt: new Date(),
      },
      profile: { slug: "task", displayName: "Task" },
      effectiveProperties: TASK_DEFS,
    },
    isLoading: false,
    error: null,
  });
}

const landedTask = (role: "created" | "updated") => [
  {
    id: ids.TASK,
    kind: "entity",
    name: "Ship the onboarding",
    role,
    profileSlug: "task",
    next: null,
  },
];

/** An agent's update of a task's owner. */
function ownerUpdate(status: string, extra: Record<string, unknown> = {}) {
  const payload = { properties: { owner: "OWNER-AS-ASKED" } };
  return {
    id: ids.PROPOSAL,
    workspaceId: null,
    targetType: "entity",
    targetId: ids.TASK,
    targetName: "Ship the onboarding",
    proposalType: "update",
    status,
    agentUserId: ids.AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3 * 3_600_000),
    reviewedAt: new Date(Date.now() - 1_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    approverName: "Grace Hopper",
    reviewedBy: VIEWER_ID,
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: { data: payload, changeType: "update", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: ids.TASK,
      changeType: "update",
      data: payload,
    },
    review: {
      changes: [
        {
          path: "properties.owner",
          label: "Owner",
          operation: "update",
          before: "OWNER-BEFORE",
          after: "OWNER-AS-ASKED",
        },
      ],
    },
    ...extra,
  };
}

/** An agent's move of the task: Ready → Merged. */
function statusMove(status: string, extra: Record<string, unknown> = {}) {
  const payload = {
    entityId: ids.TASK,
    property: "status",
    expectedFrom: "ready",
    to: "merged",
  };
  return {
    ...ownerUpdate(status),
    proposalType: "transition",
    data: { data: payload, changeType: "transition", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: ids.TASK,
      changeType: "transition",
      data: payload,
    },
    review: {
      changes: [{ path: "to", label: "To", operation: "set", after: "merged" }],
    },
    statusMove: {
      property: "status",
      from: { key: "ready", label: "Ready", category: "active" },
      to: { key: "merged", label: "Merged", category: "done" },
      subjectKind: "task",
      subjectName: "Ship the onboarding",
    },
    ...extra,
  };
}

beforeEach(() => {
  presses.clear();
  revertCalls.length = 0;
  state.entity = liveTask({ status: "merged", owner: "OWNER-NOW" });
});

describe("a request about one existing entity opens on the entity", () => {
  it("without ?details=1 the card is not drawn: the reader is sent to the entity's page", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    const html = renderToStaticMarkup(
      <ProposalReview proposalId={ids.PROPOSAL} identity="Grace Hopper" />
    );
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-decided-line");
  });

  it("with ?details=1 the full card is drawn", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    expect(render()).toContain("data-decided-line");
  });
});

describe("an approved entity update: the entity itself, live", () => {
  it("draws the entity through its own page's body, the decided line on top, the change folded", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    const html = render();
    // The entity, drawn by its own page's body.
    const live = liveOf(html);
    expect(live.startsWith('data-live-object="entity"')).toBe(true);
    expect(live).toContain('data-rendered-object="entity-detail"');
    expect(live).toContain(`data-rendered-entity="${ids.TASK}"`);
    // As it is NOW, not as it was asked.
    expect(text(live)).toContain("As it is now");
    expect(text(live)).toContain("OWNER-NOW");
    expect(text(live)).not.toContain("OWNER-AS-ASKED");
    // The header names the entity, never the request's verb.
    expect(headingOf(html)).toBe("Ship the onboarding");
    // The decided line leads, with who and Undo.
    const lineAt = html.indexOf("data-decided-line");
    expect(lineAt).toBeGreaterThan(-1);
    expect(lineAt).toBeLessThan(html.indexOf("data-live-object"));
    expect(text(html.slice(lineAt, html.indexOf("data-live-object")))).toMatch(
      /Approved by you .* Undo .* Open/
    );
    // What changed: closed, holding the record's change as it was asked.
    expect(foldTag(html)).not.toBe("");
    expect(foldTag(html)).not.toMatch(/\sopen/);
    const fold = foldOf(html);
    expect(text(fold)).toContain("What changed");
    expect(text(fold)).toContain("OWNER-AS-ASKED");
    // The footer's outcome is gone: the decided line is the one place.
    expect(text(html)).not.toContain("You approved this change");
  });

  it("has exactly ONE Open door to the entity: the decided line's", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    const html = render();
    expect(count(html, "data-outcome-open=")).toBe(1);
    expect(html).toContain(`data-outcome-open="${ids.TASK}"`);
    const door = html.slice(html.indexOf("data-outcome-open"));
    expect(door).toContain(`href="/open/entity/${ids.TASK}"`);
    // No "What it made" row and no update door repeating it.
    expect(html).not.toContain("data-made-object");
    expect(html).not.toContain("data-updated-object");
  });

  it("an approved create is the record it made, live", () => {
    state.proposal = {
      ...ownerUpdate("approved", { landed: landedTask("created") }),
      proposalType: "create",
      targetId: null,
    };
    const html = render();
    expect(liveOf(html).startsWith('data-live-object="entity"')).toBe(true);
    expect(html).toContain(`data-outcome-open="${ids.TASK}"`);
    expect(html).not.toContain("data-made-object");
  });
});

describe("an approved status move: the entity with its new status", () => {
  it("draws the live entity at Merged, the move's pills folded under it", () => {
    state.proposal = statusMove("approved", { landed: landedTask("updated") });
    const html = render();
    const live = liveOf(html);
    expect(live.startsWith('data-live-object="entity"')).toBe(true);
    expect(text(live)).toContain("Merged");
    expect(live).not.toContain("data-status-move");
    const fold = foldOf(html);
    expect(fold).toContain("data-status-move");
    expect(fold).toContain('data-status-key="ready"');
    expect(fold).toContain('data-status-key="merged"');
    expect(html.indexOf("data-decided-line")).toBeLessThan(
      html.indexOf("data-live-object")
    );
    expect(count(html, "data-outcome-open=")).toBe(1);
    expect(html).not.toContain("data-made=");
  });
});

describe("not approved: the request as it was asked", () => {
  it("pending: no live entity, no fold, no decided line; the move stands as asked", () => {
    state.proposal = statusMove("pending", { landed: [] });
    const html = render();
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-what-changed");
    expect(html).not.toContain("data-decided-line");
    expect(html).toContain("data-status-move");
    expect(headingOf(html)).toContain('Move "Ship the onboarding" to Merged');
  });

  it("rejected: unchanged, the outcome says so, nothing live", () => {
    state.proposal = ownerUpdate("rejected", { landed: [] });
    const html = render();
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-what-changed");
    expect(html).not.toContain("data-decided-line");
    expect(text(html)).toContain("OWNER-AS-ASKED");
  });

  it("undone: Undo takes it back, and the re-read request is the request again", async () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    render();
    const undo = presses.get("undo");
    expect(undo).toBeDefined();
    undo!();
    await new Promise((r) => setTimeout(r, 0));
    expect(revertCalls).toEqual([{ proposalId: ids.PROPOSAL, reopen: true }]);
    // The pod answered: read again, it is reverted and landed nothing.
    state.proposal = ownerUpdate("reverted", { landed: [] });
    const html = render();
    expect(html).not.toContain("data-live-object");
    expect(html).not.toContain("data-decided-line");
    expect(text(html)).toContain("OWNER-AS-ASKED");
  });
});

describe("the live entity's own states", () => {
  it("a viewer who cannot read it: one sentence named by its kind, the change still folded", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    state.entity = () => ({
      data: undefined,
      isLoading: false,
      error: { data: { code: "FORBIDDEN" } },
    });
    const html = render();
    expect(html).toContain("data-decided-line");
    const live = liveOf(html);
    expect(live.startsWith('data-live-object="hidden"')).toBe(true);
    expect(text(live)).toContain(
      "You can’t open this task, so it isn’t shown here."
    );
    expect(live).not.toContain("data-rendered-object");
    expect(text(foldOf(html))).toContain("OWNER-AS-ASKED");
  });

  it("a failed read says so, with Try again, never as an empty entity", () => {
    state.proposal = ownerUpdate("approved", { landed: landedTask("updated") });
    state.entity = () => ({
      data: undefined,
      isLoading: false,
      error: new Error("boom"),
    });
    const html = render();
    const live = liveOf(html);
    expect(live.startsWith('data-live-object="error"')).toBe(true);
    expect(text(live)).toContain("It couldn’t be loaded.");
    expect(presses.has("Try again")).toBe(true);
    expect(html).not.toContain("boom");
    expect(live).not.toContain("data-rendered-object");
  });
});

describe("landedEntityOf: the one entity an approval landed on", () => {
  const row = (kind: string, id = ids.TASK) => ({
    id,
    kind,
    name: "Ship the onboarding",
    role: "updated" as const,
    profileSlug: "task",
  });
  it("is the one landed entity, once applied", () => {
    expect(landedEntityOf("approved", [row("entity")])).toEqual({
      id: ids.TASK,
      profileSlug: "task",
      name: "Ship the onboarding",
    });
    expect(landedEntityOf("auto_approved", [row("entity")])?.id).toBe(ids.TASK);
  });
  it("is nothing before it applies, or once it was undone", () => {
    for (const status of ["pending", "rejected", "reverted", "expired"]) {
      expect(landedEntityOf(status, [row("entity")])).toBeNull();
    }
  });
  it("is nothing when it landed nothing (a removal), several objects, or another kind", () => {
    expect(landedEntityOf("approved", [])).toBeNull();
    expect(landedEntityOf("approved", undefined)).toBeNull();
    expect(
      landedEntityOf("approved", [row("entity"), row("entity", ids.AGENT)])
    ).toBeNull();
    expect(landedEntityOf("approved", [row("document")])).toBeNull();
  });
});
