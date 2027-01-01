/**
 * The decision bar of a request, RENDERED (react-dom/server; pod-admin's
 * vitest runs in node):
 *  - in French, the outcome sentence and the repair card read French: no
 *    English sentence is left beside the French menus;
 *  - while any decision is in flight, every verb of the bar holds, the two
 *    rule menus included, so a second click cannot start a second decision.
 */
import { createElement } from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { setAmbientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "admin",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));

const { state, menuProps } = vi.hoisted(() => ({
  state: {
    proposal: null as unknown,
    spaceName: "Sales",
    approving: false,
    rejecting: false,
  },
  menuProps: {
    always: null as null | Record<string, unknown>,
    never: null as null | Record<string, unknown>,
  },
}));

/* The real menus, with their props recorded. */
vi.mock("./AlwaysApproveMenu", async (importOriginal) => {
  const real = await importOriginal<typeof import("./AlwaysApproveMenu")>();
  return {
    ...real,
    AlwaysApproveMenu: (props: Record<string, unknown>) => {
      menuProps.always = props;
      return createElement(real.AlwaysApproveMenu, props as never);
    },
    RejectNeverMenu: (props: Record<string, unknown>) => {
      menuProps.never = props;
      return createElement(real.RejectNeverMenu, props as never);
    },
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
      approve: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: state.approving,
        }),
      },
      reject: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: state.rejecting,
        }),
      },
      revise: {
        useMutation: () => ({
          mutate() {},
          mutateAsync: async () => ({}),
          isPending: false,
        }),
      },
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
      repairOptions: {
        useQuery: () => ({
          data: { repairable: false, missingKind: "widget" },
          isError: false,
          isLoading: false,
          refetch() {},
        }),
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
    profiles: {
      get: { useQuery: () => ({ data: undefined }) },
    },
    entities: { get: { useQuery: () => ({ data: undefined }) } },
    signals: {
      needsYou: {
        // The request story's context read (`useRequestContext`): no row
        // stands for this proposal, so its story has no Before or Next.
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
      list: {
        useQuery: () => ({
          data: [
            {
              id: "99999999-9999-4999-8999-999999999999",
              name: state.spaceName,
            },
          ],
        }),
      },
    },
    governanceRules: {
      actionModes: { useQuery: () => ({ data: undefined }) },
      create: { useMutation: () => ({ mutate() {}, isPending: false }) },
      setActionMode: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { ProposalReview } from "./ProposalReview";
import deletion from "../../../../../packages/api/src/routers/proposals/__fixtures__/deletion-as-filed.json";
import install from "../../../../../packages/api/src/routers/proposals/__fixtures__/install-as-filed.json";
import { alwaysEn, en as pageEn } from "./copy";
import { approveInput } from "./use-proposal-decision";

/** A proposal's one verb, reject (the vocabulary door), and the rule menu's trigger. */
const REFUSE_TRIGGER = new RegExp(
  `${resolveActionLabel("reject", "imperative")}…`
);
const NEVER = new RegExp(alwaysEn["never.trigger"].replace("…", ""));
const ALWAYS = new RegExp(alwaysEn["always.trigger"].replace("…", ""));

const AGENT = "55555555-5555-4555-8555-555555555555";
const ID = "11111111-1111-4111-8111-111111111111";

function request(status: string) {
  const record = {
    id: "22222222-2222-4222-8222-222222222222",
    title: "Ada Lovelace",
    global: false,
    properties: { role: "CTO" },
    profileSlug: "person",
    resolvedWorkspaceId: null,
  };
  return {
    id: ID,
    workspaceId: null,
    targetType: "entity",
    targetId: record.id,
    targetName: "Ada Lovelace",
    proposalType: "create",
    status,
    agentUserId: AGENT,
    governanceReason: null,
    createdAt: new Date(Date.now() - 3_600_000),
    authorName: "Claude-code",
    agentActorName: "Claude-code",
    principal: { kind: "delegated", name: "Grace Hopper" },
    revertable: true,
    data: { data: record, changeType: "create", targetType: "entity" },
    request: {
      targetType: "entity",
      targetId: record.id,
      changeType: "create",
      data: record,
    },
    // What the pod's review says it creates: the page draws it, so the bar
    // stands over a change the reader sees (never over an empty one).
    review: {
      changes: [
        {
          path: "title",
          label: "Title",
          operation: "create",
          after: "Ada Lovelace",
        },
        {
          path: "properties.role",
          label: "Role",
          operation: "create",
          after: "CTO",
        },
      ],
    },
  };
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const render = () =>
  renderToStaticMarkup(
    <ProposalReview proposalId={ID} identity="Grace Hopper" />
  );

beforeEach(() => {
  state.spaceName = "Sales";
  state.approving = false;
  state.rejecting = false;
  menuProps.always = null;
  menuProps.never = null;
});
afterEach(() => setAmbientCatalogLocale("en"));

const ENGLISH_OUTCOMES = [
  "You approved this change",
  "matched an auto-approve rule",
  "You rejected this",
  "was undone after it was applied",
  "This request expired",
  "This request was withdrawn",
  "Nothing was applied",
];

describe("an ended request: one line that names who, and its doors", () => {
  const ended = (status: string, end: Record<string, unknown>, data = {}) => {
    const base = request(status);
    return {
      ...base,
      data: {
        ...base.data,
        ...data,
        ended: { by: "agent", at: "2026-11-18T00:00:00Z", ...end },
      },
    };
  };

  it("an author's withdrawal names its author once, never 'whoever'", () => {
    state.proposal = ended("withdrawn", { reason: "author" });
    const seen = text(render());
    expect(seen).toContain("Taken back by Claude-code");
    expect(seen).toContain("Nothing was applied.");
    expect(seen).not.toContain("whoever");
    expect(seen).not.toContain("This request was withdrawn");
  });

  it("the record that already exists is a door", () => {
    state.proposal = ended("expired", {
      reason: "record_landed",
      landedEntityId: "33333333-3333-4333-8333-333333333333",
    });
    const html = render();
    expect(text(html)).toContain("The record already exists");
    expect(text(html)).toContain("Open the record");
    expect(html).toContain("33333333-3333-4333-8333-333333333333");
  });

  it("a plan that left items in place never says nothing was applied", () => {
    state.proposal = ended(
      "withdrawn",
      { reason: "author" },
      {
        planFailure: {
          compensation: {
            notCompensated: [
              {
                kind: "entity",
                id: "44444444-4444-4444-8444-444444444444",
                reason: "x",
              },
              { kind: "relation", id: "r1", reason: "x" },
            ],
          },
        },
      }
    );
    const html = render();
    expect(text(html)).toContain(
      "Not applied; 2 items could not be rolled back"
    );
    expect(text(html)).not.toContain("Nothing was applied");
    expect(html).toContain("44444444-4444-4444-8444-444444444444");
  });
});

describe("in French", () => {
  it.each([
    "approved",
    "auto_approved",
    "rejected",
    "reverted",
    "expired",
    "withdrawn",
  ])("a %s request says its outcome in French", (status) => {
    setAmbientCatalogLocale("fr");
    state.proposal = request(status);
    const seen = text(render());
    for (const sentence of ENGLISH_OUTCOMES)
      expect(seen).not.toContain(sentence);
    expect(seen).toMatch(
      /Vous avez|règle d’approbation|prévenue|annulé|Rien n’a été appliqué/
    );
  });

  it("the repair card of a failed approval has no English sentence", () => {
    setAmbientCatalogLocale("fr");
    state.proposal = request("approval_failed");
    const seen = text(render());
    expect(seen).toContain("Aucune raison n’a été enregistrée.");
    expect(seen).toContain("Le type « widget » n’existe pas ici");
    for (const english of [
      "Approving this failed",
      "No reason was recorded",
      "does not exist here",
      "Checking what to fix",
    ]) {
      expect(seen).not.toContain(english);
    }
  });

  it("the decision bar names no English verb", () => {
    setAmbientCatalogLocale("fr");
    state.proposal = request("pending");
    const html = render();
    // The rule menu is Approve's chevron, named in French.
    expect(html).toContain('aria-label="Toujours approuver…"');
    expect(text(html)).not.toMatch(/\bApprove\b|\bReject\b|\bRefuse\b/);
    for (const [, name] of html.matchAll(/aria-label="([^"]*)"/g))
      expect(name).not.toMatch(/\bApprove\b|\bReject\b|\bRefuse\b/);
  });
});

describe("one pending state for the whole bar", () => {
  const held = (html: string, label: RegExp) => {
    const button = html
      .split("<button")
      .find((chunk) => label.test(text(chunk.split("</button>")[0] ?? "")));
    expect(button, `a button matching ${label}`).toBeTruthy();
    return /data-disabled="true"|disabled=""/.test(button!.split(">")[0]!);
  };

  it("nothing is held while nothing is deciding", () => {
    state.proposal = request("pending");
    const html = render();
    for (const label of [/Approve$/, REFUSE_TRIGGER, ALWAYS, NEVER]) {
      expect(held(html, label), String(label)).toBe(false);
    }
  });

  it.each([["approving"], ["rejecting"]] as const)(
    "while %s, every verb and both menus hold",
    (which) => {
      state[which] = true;
      state.proposal = request("pending");
      const html = render();
      for (const label of [/Approve/, REFUSE_TRIGGER, ALWAYS, NEVER]) {
        expect(held(html, label), String(label)).toBe(true);
      }
      // An approval that is out has its line for a slow answer.
      expect(html.includes("data-slow-answer")).toBe(which === "approving");
    }
  );

  it("each rule menu reports its decision to the bar, which holds the rest", () => {
    state.proposal = request("pending");
    render();
    expect(menuProps.always?.onRunningChange).toBeTypeOf("function");
    expect(menuProps.never?.onRunningChange).toBeTypeOf("function");
  });
});

describe("a deletion waiting for its yes, as the pod sends it", () => {
  // Pinned to the real door by `deletion-as-filed.pglite.test.ts` (api).
  const waiting = () => ({
    ...request("pending"),
    ...deletion,
    data: {
      changeType: "delete",
      targetType: "entity",
      targetId: deletion.targetId,
      data: { id: deletion.targetId },
    },
    request: {
      targetType: "entity",
      targetId: deletion.targetId,
      changeType: "delete",
      data: { id: deletion.targetId },
    },
    viewerCanReview: true,
    viewerCanReviewReason: "admin",
  });

  it("is drawn, so the person who may decide has Approve and Reject", () => {
    state.proposal = waiting();
    const html = render();
    expect(html).not.toContain("data-empty-change");
    expect(html).toContain("data-decision-verbs");
    expect(text(html)).toContain("Ada Lovelace");
  });

  /** The deletion with other facts than the fixture's. */
  const removing = (over: Record<string, unknown>) => ({
    ...waiting(),
    review: {
      ...deletion.review,
      removal: { ...deletion.review.removal, ...over },
    },
  });
  const card = (html: string) =>
    text(/<div data-removal=""[\s\S]*?<\/div>/.exec(html)?.[0] ?? "(none)")
      .replace(/\s+/g, " ")
      .trim();

  it("says what it is, what goes with it, and that it can be undone", () => {
    state.proposal = waiting();
    const said = card(render());
    expect(said).toContain("Person");
    expect(said).toContain(
      "Goes with it: 1 filled-in field · no links you can see · no document"
    );
    expect(said).toContain("The deletion can be undone afterwards.");
  });

  it("counts, the document, the roles, and that it can't be undone", () => {
    state.proposal = {
      ...removing({
        propertyCount: 12,
        relationCount: 4,
        hasDocument: true,
        roles: ["Client", "Partner"],
        recoverable: false,
      }),
      revertable: false,
    };
    const said = card(render());
    expect(said).toContain(
      "Goes with it: 12 filled-in fields · 4 links you can see · its document · roles: Client, Partner"
    );
    expect(said).toContain("The deletion can’t be undone.");
  });

  it("a count the pod did not measure is not said, never read as none", () => {
    state.proposal = {
      ...waiting(),
      review: {
        changes: [],
        removal: { name: "Pipeline", kind: "view", recoverable: false },
      },
    };
    const html = render();
    expect(html).toContain("data-decision-verbs");
    expect(card(html)).not.toMatch(/Goes with it|no links|no document/);
  });

  it("speaks French", () => {
    setAmbientCatalogLocale("fr");
    state.proposal = waiting();
    const said = card(render());
    expect(said).toContain(
      "Disparaît aussi : 1 champ rempli · aucun lien que vous pouvez voir · aucun document"
    );
    expect(said).toContain("La suppression pourra être annulée ensuite.");
  });

  it.each([
    ["with no name", { name: undefined }],
    ["with a blank name", { name: "  " }],
  ])(
    "%s, nobody can tell what goes: Reject alone, no Approve",
    (_name, over) => {
      state.proposal = removing(over);
      const html = render();
      expect(html).toContain("data-empty-change");
      expect(text(html)).toContain("The details can’t be shown here.");
      expect(html).toContain("data-decision-reject-only");
      expect(html).not.toContain("data-decision-verbs");
      const buttons = html.split("<button").slice(1);
      const said = buttons.map((b) => text(`<b${b.split("</button>")[0]}`));
      expect(said.some((b) => REFUSE_TRIGGER.test(b))).toBe(true);
      expect(said.some((b) => /Approve/.test(b))).toBe(false);
    }
  );

  it("one they may not decide has neither, even Reject", () => {
    state.proposal = {
      ...removing({ name: undefined }),
      viewerCanReview: false,
      viewerCanReviewReason: "session-only",
    };
    const html = render();
    expect(html).toContain("data-cannot-decide");
    expect(html).not.toContain("data-decision-reject-only");
  });
});

describe("a template install waiting for its yes, as the pod sends it", () => {
  // Pinned to the real door by `install-as-filed.pglite.test.ts` (api).
  const waiting = (over: Record<string, unknown> = {}) => {
    const data = { ...install.data, ...over };
    return {
      ...request("pending"),
      ...install,
      data,
      request: { data },
      viewerCanReview: true,
      viewerCanReviewReason: "admin",
    };
  };
  /** The card's rows: "Label value", in order. */
  const rows = (html: string) =>
    html
      .split("data-record-field=")
      .slice(1)
      .map((r) =>
        text(`<b ${r.split("</dd>")[0]}`)
          .replace(/\s+/g, " ")
          .trim()
      );

  it("says what it is and where it applies, never its raw keys", () => {
    state.proposal = waiting();
    const html = render();
    expect(rows(html)).toEqual([
      `Description ${install.data.description}`,
      "What it is Space template",
      "Applies to Your whole company",
    ]);
    expect(html).toContain("data-decision-verbs");
  });

  it("speaks French", () => {
    setAmbientCatalogLocale("fr");
    state.proposal = waiting();
    expect(rows(render()).slice(1)).toEqual([
      "Ce que c’est Modèle d’espace",
      "S’applique à Toute votre entreprise",
    ]);
  });

  it.each([
    ["an add-on, which joins its base", { addsTo: "Sales" }],
    ["a suite, which makes no space", { suite: true }],
  ])("%s, is not called a space template", (_name, over) => {
    state.proposal = waiting(over);
    expect(rows(render())).toEqual([
      `Description ${install.data.description}`,
      "Applies to Your whole company",
    ]);
  });

  it("what it replaces, and a key nobody listed, stay on the card", () => {
    const p = waiting();
    state.proposal = {
      ...p,
      review: {
        changes: [
          {
            path: "replaces",
            label: "Replaces",
            operation: "update",
            after: ['Tool "Invoices"'],
          },
          ...install.review.changes,
          {
            path: "risks",
            label: "Risks",
            operation: "update",
            after: "Runs its own code",
          },
        ],
      },
    };
    const seen = rows(render()).join("\n");
    expect(seen).toContain("Invoices");
    expect(seen).toContain("Runs its own code");
    expect(seen).not.toContain("Slug");
  });
});

describe("a request this person may not decide: why, in place of every button", () => {
  const SALES = "99999999-9999-4999-8999-999999999999";
  const refused = (
    reason: string | null,
    over: Record<string, unknown> = {}
  ) => ({
    ...request("pending"),
    workspaceId: SALES,
    viewerCanReview: false,
    viewerCanReviewReason: reason,
    ...over,
  });
  /** Which of the four verbs a button on the page says. */
  const verbs = (html: string) => {
    const said = html
      .split("<button")
      .slice(1)
      .map((b) => text(`<b${b.split("</button>")[0]}`));
    return [/Approve/, REFUSE_TRIGGER, ALWAYS, NEVER].filter((v) =>
      said.some((b) => v.test(b))
    );
  };
  const sentence = (html: string) =>
    text(
      /<p data-cannot-decide=""[\s\S]*?<\/p>/.exec(html)?.[0] ?? "(none)"
    ).trim();
  const CANNOT = "You can’t decide this request.";
  const IN_JOB =
    "You can’t decide this because you aren’t part of the job it was filed in.";

  it.each([
    [
      "an admin is needed",
      "not-authorized: requires admin",
      {},
      `${CANNOT} An admin of Sales can.`,
    ],
    [
      "an editor is needed",
      "not-authorized: requires editor",
      {},
      `${CANNOT} An editor of Sales can.`,
    ],
    [
      "filed in a session, an admin is not enough: in it too",
      "not-authorized: requires admin",
      { sessionId: "77777777-7777-4777-8777-777777777777" },
      `${CANNOT} An admin of Sales who is in the job it belongs to can.`,
    ],
    [
      "filed in a session, an editor is not enough: in it too",
      "not-authorized: requires editor",
      { sessionId: "77777777-7777-4777-8777-777777777777" },
      `${CANNOT} An editor of Sales who is in the job it belongs to can.`,
    ],
    ["only the people of its session", "session-only", {}, IN_JOB],
    [
      "a record they cannot open: nobody is promised",
      "record-only",
      {},
      `${CANNOT} It is about something you can’t open.`,
    ],
    [
      "a part that is not shown to them",
      "not-shown",
      {},
      "You can’t decide this request here. It holds something that can’t be shown to you here.",
    ],
    ["a reason the page does not know", "something-new", {}, CANNOT],
    [
      "a space this person does not hold is never named",
      "not-authorized: requires admin",
      { workspaceId: "88888888-8888-4888-8888-888888888888" },
      CANNOT,
    ],
    [
      "an install may be a pod admin's alone: no space admin is promised",
      "not-authorized: requires admin",
      // About a package, as every install is: one about a record would be sent
      // on to that record's page.
      {
        proposalType: "capability.install",
        targetType: "capability",
        targetId: "market:template:finance",
      },
      CANNOT,
    ],
  ])("%s", (_name, reason, over, says) => {
    state.proposal = refused(reason, over);
    const html = render();
    expect(sentence(html)).toBe(says);
    expect(verbs(html)).toEqual([]);
    expect(text(html)).not.toContain("If you approve");
  });

  it("the space is linked where the sentence names it, even when its name is a word of the sentence", () => {
    state.spaceName = "this";
    state.proposal = refused("not-authorized: requires admin");
    const p = /<p data-cannot-decide=""[\s\S]*?<\/p>/.exec(render())![0];
    expect(text(p).trim()).toBe(`${CANNOT} An admin of this can.`);
    // The link holds the last "this", the space; the first stays plain text.
    expect(p).toMatch(/An admin of <a [^>]*>this<\/a> can\./);
    expect(p.match(/<a /g)).toHaveLength(1);
  });

  it("CONTROL: one they may decide has its buttons and no such sentence", () => {
    state.proposal = {
      ...refused(null),
      viewerCanReview: true,
      viewerCanReviewReason: "admin",
    };
    const html = render();
    expect(verbs(html)).toHaveLength(4);
    expect(html).not.toContain("data-cannot-decide");
  });

  it("a change the page cannot draw has no bar: the reason is still said", () => {
    state.proposal = refused("not-authorized: requires admin", {
      proposalType: "capability.install",
      targetType: "capability",
      targetId: "market:clients",
      data: { slug: "clients", kind: "capability" },
      request: { data: {} },
      review: { changes: [] },
    });
    const html = render();
    expect(html).toContain("data-empty-change");
    expect(sentence(html)).toBe(CANNOT);
    expect(html.match(/data-cannot-decide/g)).toHaveLength(1);
    expect(verbs(html)).toEqual([]);
  });

  const NON = "Vous ne pouvez pas décider de cette demande.";
  const IN_JOB_FR =
    "Vous ne pouvez pas décider de cela, car vous ne participez pas au travail dans lequel la demande a été déposée.";
  it.each([
    [
      "not-authorized: requires admin",
      `${NON} Un administrateur de Sales le peut.`,
    ],
    ["not-authorized: requires editor", `${NON} Un éditeur de Sales le peut.`],
    ["session-only", IN_JOB_FR],
    [
      "record-only",
      `${NON} Elle porte sur quelque chose que vous ne pouvez pas ouvrir.`,
    ],
    [
      "not-shown",
      "Vous ne pouvez pas décider de cette demande ici. Elle contient quelque chose qui ne peut pas vous être montré ici.",
    ],
    ["something-new", NON],
  ])("speaks French: %s", (reason, says) => {
    setAmbientCatalogLocale("fr");
    state.proposal = refused(reason);
    expect(sentence(render())).toBe(says);
  });

  it.each([
    [
      "admin",
      "Un administrateur de Sales qui participe au travail auquel elle appartient le peut.",
    ],
    [
      "editor",
      "Un éditeur de Sales qui participe au travail auquel elle appartient le peut.",
    ],
  ])("speaks French, filed in a session: %s", (role, who) => {
    setAmbientCatalogLocale("fr");
    state.proposal = refused(`not-authorized: requires ${role}`, {
      sessionId: "77777777-7777-4777-8777-777777777777",
    });
    // The role is what they lack: never "you are not in the job".
    expect(sentence(render())).toBe(`${NON} ${who}`);
  });

  it("already decided: nothing about deciding it", () => {
    state.proposal = { ...refused("session-only"), status: "rejected" };
    expect(render()).not.toContain("data-cannot-decide");
  });
});

describe("allow without review: the person's tick on an AI-made verb's request", () => {
  const TICK = pageEn["decide.allowWithoutReview"].split("“")[0]!.trim();

  it("the pod's offer (proposals.get) draws the tick beside Approve, the action named in words", () => {
    state.proposal = {
      ...request("pending"),
      allowWithoutReview: { verb: "fr_company_lookup" },
    };
    const html = render();
    expect(html).toContain("data-allow-without-review");
    const seen = text(html);
    expect(seen).toContain(TICK);
    expect(seen).not.toContain("fr_company_lookup");
    expect(seen).toContain(
      pageEn["decide.allowWithoutReviewHint"].slice(0, 30)
    );
  });

  it("CONTROL: no offer from the pod, no tick", () => {
    state.proposal = { ...request("pending"), allowWithoutReview: null };
    const html = render();
    expect(html).not.toContain("data-allow-without-review");
    expect(text(html)).not.toContain(TICK);
  });

  it("a ticked approve sends allowWithoutReview; an unticked one does not", () => {
    expect(approveInput(ID, { allowWithoutReview: true }, 0)).toEqual({
      proposalId: ID,
      expectedRevision: 0,
      allowWithoutReview: true,
    });
    expect(approveInput(ID, {}, 0)).toEqual({
      proposalId: ID,
      expectedRevision: 0,
    });
  });
});
