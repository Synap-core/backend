/**
 * A pod app's consent as design A draws it, rendered (react-dom/server;
 * pod-admin's vitest runs in node), one test per state of the design: first
 * connect, re-consent, asks for something you can't give, Allow failed,
 * loading, read failed; and the content of each line's sheet ("It can",
 * "In" with and without projects, "It changes things in"). The sheets are
 * overlays (closed at rest), so their content is rendered on its own.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup as render } from "react-dom/server";
import type { ComponentProps, ReactElement } from "react";
import { Card } from "@heroui/react";

// CreateSpace (no space to give) reads its mutation; nothing is sent here.
vi.mock("../../../lib/trpc", () => ({
  trpc: {
    workspaces: {
      ensureTemplate: {
        useMutation: () => ({ mutate: () => {}, isPending: false }),
      },
    },
  },
}));

import {
  AppConsent,
  ConsentSkeleton,
  OfferUnread,
  type Step,
} from "./ConsentForm";
import { CanChoices, InChoices, WriteChoices } from "./AccessChoices";
import {
  canRows,
  draftBlockedReason,
  firstDraft,
  heldAccessOf,
  offerOf,
  reconsentDraft,
  offerOfContract,
  setReadSpacesMode,
  toggleReadSpace,
  toggleWritePodPlace,
  type ConsentContract,
  type ConsentDraft,
} from "./consent-access";

type App = ComponentProps<typeof AppConsent>["app"];

const BUILDER = {
  workspaceId: "w-builder",
  workspaceName: "Builder",
  templateSlug: null,
};
const CONTENT = {
  workspaceId: "w-content",
  workspaceName: "Content OS",
  templateSlug: "content-os",
};
const ECO = {
  workspaceId: "w-eco",
  workspaceName: "Ecosystem",
  templateSlug: "ecosystem",
};
const FINANCE = {
  workspaceId: "w-finance",
  workspaceName: "Finance",
  templateSlug: null,
};

const KINDS = ["task", "person", "deal"];
const GROUP = { permission: "entity.read", kinds: KINDS };

const base = {
  verified: true,
  actsAs: { kind: "person" as const, note: "It acts as you." },
  homepage: null,
  approved: [],
  podWideKinds: ["person"],
  ignoredScopes: [],
  ask: null,
};

/** synap-chat: kinds read pod-wide in one request, sessions edited, no templates. */
const CHAT = {
  ...base,
  domain: "chat.synap.live",
  permissions: [
    {
      permission: "session.update",
      workspaces: [BUILDER, CONTENT],
      reason: "To answer a run, as you.",
    },
    {
      permission: "track.read",
      workspaces: [BUILDER, CONTENT, FINANCE],
      reason: null,
    },
    {
      permission: "proposal.approve",
      workspaces: [BUILDER, CONTENT],
      reason: null,
    },
  ],
  podWide: [
    ...KINDS.map((k) => ({
      permission: `entity.${k}.read`,
      reason: "To show records.",
      kindGroup: GROUP,
    })),
    { permission: "session.read", reason: null, kindGroup: null },
  ],
  templates: [],
} as unknown as App;

/** Content Studio: template spaces, posts edited. */
const STUDIO = {
  ...base,
  domain: "studio.synap.live",
  permissions: [
    {
      permission: "entity.post.read",
      workspaces: [BUILDER, CONTENT, ECO],
      reason: null,
    },
    {
      permission: "entity.post.create",
      workspaces: [BUILDER, CONTENT, ECO],
      reason: "To draft your posts.",
    },
    {
      permission: "document.read",
      workspaces: [BUILDER, CONTENT, ECO],
      reason: null,
    },
  ],
  podWide: [],
  templates: ["content-os", "ecosystem"],
} as unknown as App;

const html = (el: ReactElement) => render(<Card>{el}</Card>);

function consent(
  app: App,
  draft?: ConsentDraft,
  step: Step = { kind: "idle" }
) {
  const offer = offerOf(app);
  const d = draft ?? reconsentDraft(heldAccessOf(app.approved), offer);
  return html(
    <AppConsent
      app={app}
      appName={
        app.domain === "chat.synap.live" ? "Synap Chat" : "Content Studio"
      }
      registeredAt={new Date("2026-10-01T00:00:00Z")}
      redirectHost={app.domain}
      draft={d}
      onDraft={() => {}}
      onSpaceCreated={() => {}}
      busy={false}
      step={step}
      blockedReason={draftBlockedReason(
        d,
        offer,
        canRows(offer, app.actsAs.kind)
      )}
      onDecide={() => {}}
    />
  );
}

/** The Allow button's markup. */
function allow(out: string): string {
  const at = out.search(/>(Allow|Confirm|Try again)</);
  expect(at).toBeGreaterThan(-1);
  const open = out.lastIndexOf("<button", at);
  return out.slice(open, out.indexOf(">", open) + 1);
}

describe("first connect (design A)", () => {
  it("three lines with one door each; the headline is live; the matrix and the pod-wide section are gone", () => {
    const out = consent(CHAT);
    expect(out.match(/data-line="(can|in|write)"/g)).toEqual([
      'data-line="can"',
      'data-line="in"',
      'data-line="write"',
    ]);
    expect(out).toContain('aria-live="polite"');
    expect(out).toContain(">Review<");
    expect(out.match(/aria-haspopup="dialog"/g)).toHaveLength(3);
    expect(out).toContain(
      "Every space and every project, including ones you create later"
    );
    expect(out).toMatch(/See<\/span> records \(3 kinds\)/);
    expect(out).not.toContain("Customize");
    // One set for both counts: what it reaches under "In" (re-check #1).
    // Synap Chat declares no template, so goals have no declared space to
    // stay in under All spaces: still left out, and said with the reason.
    expect(out).toContain(
      "Not included with every space: goals. The app named none of your spaces for them; pick spaces to include them."
    );
    expect(out).toContain("Decide for you: off (it asked)");
    expect(out).not.toContain("Everywhere in your pod</p>");
  });

  it("no template: nothing is picked for its changes, the line asks with a dot, and Allow says why", () => {
    const out = consent(CHAT);
    expect(out).toContain("Pick where");
    expect(out).toContain("Synap Chat declared no space for its changes.");
    expect(out).toContain(">Pick<");
    const button = allow(out);
    expect(button).toContain("disabled");
    expect(button).toMatch(/aria-describedby="[^"]+-blocked"/);
    expect(out).toContain(
      "Pick where it can make changes, or set Jobs to See."
    );
  });

  it("templates: its template spaces are picked; Allow may be pressed", () => {
    const out = consent(STUDIO);
    expect(out).toContain("Content OS and Ecosystem");
    expect(allow(out)).not.toContain("disabled");
    expect(out).toContain(">Allow<");
    expect(out).toContain(">Decline<");
    expect(out).not.toContain("data-reconsent");
  });

  it("the trust facts stay: who it acts as, where it sends you back, when it was first seen; revoking is said once", () => {
    const out = consent(STUDIO);
    expect(out).toContain("It acts as you.");
    expect(out).toContain("Sends you back to");
    expect(out).toContain("First seen");
    expect(out.match(/Revoking there stops it in every browser/g)).toHaveLength(
      1
    );
  });
});

describe("re-consent", () => {
  const current = [
    { permission: "entity.post.read", workspaceId: "w-content" },
    { permission: "document.read", workspaceId: "w-eco" },
  ];
  const app = { ...STUDIO, approved: current } as unknown as App;

  it("says what changes first, each with now / was and one narrowing door; Confirm / Not now; lines marked Changed", () => {
    const out = consent(app);
    expect(out).toContain("data-reconsent");
    expect(out).toMatch(/changes? to confirm/);
    expect(out).toContain("was in Content OS");
    expect(out).toMatch(/>Turn [a-z ]+ off everywhere</);
    expect(out).toContain("Everything else stays as you allowed it.");
    expect(out).toContain(">Confirm<");
    expect(out).toContain(">Not now<");
    expect(out.match(/>Changed</g)?.length).toBeGreaterThanOrEqual(1);
  });

  it("what it newly asks is listed with its reason, and its switch starts off", () => {
    const out = consent(app);
    expect(out).toMatch(/new requests? since you last allowed/);
    expect(out).toContain("Create posts");
    expect(out).toContain("To draft your posts.");
    expect(out).toMatch(/Allow the new ones/);
    expect(out).not.toMatch(/<input[^>]*role="switch"[^>]*checked/);
  });
});

describe("asks for something you can't give", () => {
  it("folds them with a count, each with its reason and a Not given mark, never a disabled toggle", () => {
    const app = {
      ...STUDIO,
      ignoredScopes: ["*"],
      permissions: [
        ...(STUDIO.permissions as unknown[]),
        { permission: "agent.read", workspaces: [], reason: null },
      ],
    } as unknown as App;
    const out = consent(app);
    expect(out).toContain("It also asked for 2 things you can’t give");
  });
});

describe("Allow failed", () => {
  it("a danger alert above the buttons, the choices kept, Allow becomes Try again", () => {
    const out = consent(STUDIO, undefined, {
      kind: "error",
      message: "Pod did not answer",
    });
    expect(out).toContain('role="alert"');
    expect(out).toContain("Couldn’t connect Content Studio");
    expect(out).toContain("Nothing was given. Your choices are kept.");
    expect(out).toContain(">Try again<");
    expect(out).toContain('data-line="in"');
  });
});

describe("loading and read failed", () => {
  it("loading draws the shape of the real lines, busy, with a status for screen readers", () => {
    const out = html(<ConsentSkeleton />);
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain("Loading what this app asks for");
  });

  it("read failed: the retry inside the failure, saying nothing was given", () => {
    const out = html(
      <OfferUnread
        onRetry={() => {}}
        retrying={false}
        onDecline={() => {}}
        busy={false}
      />
    );
    expect(out).toContain('role="alert"');
    expect(out).toContain("Couldn’t read what this app asks for");
    expect(out).toContain("Nothing was given.");
    expect(out).toContain(">Try again<");
    expect(out).toContain("Decline and go back");
  });
});

describe("the sheets' choices", () => {
  it("It can: the kinds as ONE row with its count and level; each other row its level; reasons, and no raw permission string", () => {
    const offer = offerOf(CHAT);
    const rows = canRows(offer, "person");
    const out = html(
      <CanChoices
        rows={rows}
        draft={firstDraft(offer)}
        actsAs="person"
        appName="Synap Chat"
        podWideKinds={["person"]}
        onChange={() => {}}
      />
    );
    expect(out).toContain('data-object="records"');
    expect(out).toContain("3 kinds");
    expect(out).toContain("All 3 kinds it asked for");
    expect(out).toContain("Records: access");
    expect(out).toContain("To answer a run, as you.");
    // What the person reads is words: no permission token of the grant
    // ("session.update", "entity.post.read") is on the screen.
    const read = out.replace(/<[^>]+>/g, " ");
    for (const p of CHAT.permissions) {
      expect(read).not.toContain(p.permission);
    }
    expect(read).not.toMatch(/\b(entity|session|track|proposal)\.[a-z_]+/);
    expect(out).toContain("Turn off anything you don’t want.");
    // The decision row is its own, Off.
    expect(out).toContain("Let it decide for you");
  });

  it("In: All spaces with its hint, and every project included under All", () => {
    const offer = offerOf({
      ...CHAT,
      permissions: (
        CHAT.permissions as unknown as Array<Record<string, unknown>>
      ).map((p) => ({
        ...p,
        projects: [
          {
            projectId: "p-launch",
            projectName: "Launch v1",
            workspaceId: "w-builder",
          },
        ],
      })),
    } as unknown as App);
    const rows = canRows(offer, "person");
    const all = html(
      <InChoices
        draft={firstDraft(offer)}
        offer={offer}
        rows={rows}
        onChange={() => {}}
      />
    );
    expect(all).toContain("All spaces");
    expect(all).toContain("Includes spaces you create later.");
    expect(all).toContain("Only the spaces I pick");
    expect(all).toContain("Every project is included");
    // A read with no pod-wide form is named, never dropped silently.
    expect(all).toContain("With all spaces it still cannot see goals");

    const picked = toggleReadSpace(
      setReadSpacesMode(firstDraft(offer), offer, "pick"),
      "w-builder"
    );
    const pick = html(
      <InChoices draft={picked} offer={offer} rows={rows} onChange={() => {}} />
    );
    expect(pick).toContain("Builder");
    expect(pick).toContain("Finance");
    expect(pick).toContain("All projects");
    expect(pick).toContain("Only the projects I pick");
    expect(pick).toContain("No projects");
  });

  it("In, All spaces: a read with no pod-wide form stays in the app's declared space, and the sheet says where", () => {
    // Content OS is made from the app's template (the contract's
    // `places.read.declaredSpaceIds`).
    const offer = { ...offerOf(CHAT), declaredReadSpaces: ["w-content"] };
    const rows = canRows(offer, "person");
    const all = html(
      <InChoices
        draft={firstDraft(offer)}
        offer={offer}
        rows={rows}
        onChange={() => {}}
      />
    );
    expect(all).toContain("Across all your spaces: ");
    expect(all).toContain("Only in Content OS: goals.");
    expect(all).not.toContain("With all spaces it still cannot see goals");
  });

  it("In, person has no projects: All (none yet, includes later) and No projects; never a disabled pick", () => {
    const offer = offerOf({
      ...STUDIO,
      permissions: (
        STUDIO.permissions as unknown as Array<Record<string, unknown>>
      ).map((p) => ({ ...p, projects: [] })),
    } as unknown as App);
    const out = html(
      <InChoices
        draft={firstDraft(offer)}
        offer={offer}
        rows={canRows(offer, "person")}
        onChange={() => {}}
      />
    );
    expect(out).toContain(
      "You have no projects yet. This includes the ones you create later."
    );
    expect(out).toContain("No projects");
    expect(out).not.toContain("Only the projects I pick");
  });

  it("In, before the server offers projects: the Projects choice is omitted, not guessed", () => {
    const offer = offerOf(STUDIO);
    const out = html(
      <InChoices
        draft={firstDraft(offer)}
        offer={offer}
        rows={canRows(offer, "person")}
        onChange={() => {}}
      />
    );
    expect(out).not.toContain("All projects");
  });

  it("It changes things in: only places it may change; view-only spaces named once; no everywhere", () => {
    const offer = offerOf(CHAT);
    const out = html(
      <WriteChoices
        draft={firstDraft(offer)}
        offer={offer}
        onChange={() => {}}
      />
    );
    expect(out).toContain("Builder");
    expect(out).toContain("Content OS");
    expect(out).toContain("Finance isn’t listed: you can only view it.");
    expect(out).toContain("There is no “everywhere” for changes.");
    // An app that declared no pod place shows no such row.
    expect(out).not.toContain("outside any space");
  });

  it("It changes things in: the pod place row comes first, unticked, with the app's reason; a short ask never lists it", () => {
    const named = { id: "w-a", name: "A", templateSlug: null };
    const contract = {
      asked: {
        permissions: [
          {
            permission: "entity.post.create",
            tier: "write",
            reason: "To keep your pod board.",
            kindGroup: null,
            allSpaces: false,
            offerable: true,
            podPlace: true,
          },
        ],
        templates: [],
      },
      places: {
        read: {
          allSpaces: false,
          spaces: [],
          projects: [],
          declaredSpaceIds: [],
        },
        write: {
          spaces: [named],
          projects: [],
          suggestedSpaceIds: [],
          podPlace: ["entity.post.create"],
        },
      },
    } as unknown as ConsentContract;
    const offer = offerOfContract(contract);
    const draft = firstDraft(offer);
    const out = html(
      <WriteChoices draft={draft} offer={offer} onChange={() => {}} />
    );
    expect(out).toContain("Your pod (outside any space)");
    expect(out).toContain("To keep your pod board.");
    expect(out.indexOf("Your pod (outside any space)")).toBeLessThan(
      out.indexOf(">A<")
    );
    expect(out).not.toMatch(/<input[^>]*checked/);
    const ticked = html(
      <WriteChoices
        draft={toggleWritePodPlace(draft)}
        offer={offer}
        onChange={() => {}}
      />
    );
    expect(ticked).toMatch(/<input[^>]*checked/);
    const short = html(
      <WriteChoices
        draft={draft}
        offer={offer}
        onChange={() => {}}
        within={{ spaces: "all", projects: "all" }}
      />
    );
    expect(short).not.toContain("outside any space");
  });
});

describe("the one preset row (founder, 19 Dec 2026: the same presets for every AI)", () => {
  /** Content Studio, asking to delete posts too. */
  const DELETER = {
    ...STUDIO,
    permissions: [
      ...(STUDIO as unknown as { permissions: unknown[] }).permissions,
      {
        permission: "entity.post.delete",
        workspaces: [BUILDER, CONTENT, ECO],
        reason: "To clear old drafts.",
      },
    ],
  } as unknown as App;

  function first(app: App, draft?: ConsentDraft) {
    const offer = offerOf(app);
    const asked = firstDraft(offer, { verified: true });
    const d = draft ?? asked;
    return html(
      <AppConsent
        app={app}
        appName="Content Studio"
        registeredAt={new Date("2026-10-01T00:00:00Z")}
        redirectHost={app.domain}
        draft={d}
        asked={asked}
        onDraft={() => {}}
        onSpaceCreated={() => {}}
        busy={false}
        step={{ kind: "idle" }}
        blockedReason={draftBlockedReason(
          d,
          offer,
          canRows(offer, app.actsAs.kind)
        )}
        onDecide={() => {}}
      />
    );
  }

  it("leads with What it asks for, pre-selected; never Read & suggest for an app; the three lines stay below as its Customise", () => {
    const out = first(DELETER);
    expect(out).toContain('data-testid="consent-presets"');
    const t = out
      .replace(/<[^>]+>/g, " ")
      .replace(/&amp;/g, "&")
      .replace(/\s+/g, " ");
    expect(t).toContain("What it asks for");
    expect(t).not.toContain("Read & suggest");
    expect(t).not.toContain("Full access");
    expect(out).toMatch(/value="asks"[^>]*checked|checked[^>]*value="asks"/);
    expect(out.match(/data-line="(can|in|write)"/g)).toHaveLength(3);
  });

  it("a line narrowed under Customise leaves the preset off", () => {
    const asked = firstDraft(offerOf(DELETER), { verified: true });
    const narrowed = {
      ...asked,
      permissions: new Set(
        [...asked.permissions].filter((p) => p !== "entity.post.delete")
      ),
    };
    const out = first(DELETER, narrowed);
    expect(out).toContain('data-testid="consent-presets"');
    expect(out).not.toMatch(
      /value="asks"[^>]*checked|checked[^>]*value="asks"/
    );
  });

  it("no row on a re-consent", () => {
    expect(consent(CHAT)).not.toContain('data-testid="consent-presets"');
  });
});
