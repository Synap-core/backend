/**
 * A CAPTURE THAT FILED PART OF ITSELF, rendered (founder, 3 Dec 2026: "for
 * only the edits that cannot be done, when we can propose a fix … a button
 * … instead of just text").
 *
 * Five items: a note, a source whose kind (Source) is not usable in Content
 * OS, an existing project, a link record, and the edge source → project. The
 * pod applied what it could and recorded the rest (`data.materialized`); its
 * `repairOptions` offers the fixes. The card must show:
 *  - the true count: "3 of 5 items filed · 1 could not be filed · 1 link waits";
 *  - what landed, each a door to its record;
 *  - the item that could not be filed, with its reason AND its fix buttons
 *    ("Make Source usable in Content OS", "File it in Research instead");
 *  - what waits on it.
 * Rendered with react-dom/server (pod-admin's vitest runs in node).
 */
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../(admin)/components/side-nav-role", () => ({
  useConsoleRole: () => "member",
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/proposal",
  useRouter: () => ({ replace() {}, push() {} }),
}));
vi.mock("../../_lib/presence/use-approve", () => ({
  useApproveProposal: () => ({ mutate() {}, isPending: false }),
}));
vi.mock("./use-proposal-decision", () => ({
  useProposalDecision: () => ({ busy: false, reject() {} }),
}));

const CONTENT_OS = "33333333-3333-4333-8333-333333333333";
const RESEARCH = "44444444-4444-4444-8444-444444444444";

vi.mock("../../../lib/trpc", () => ({
  trpc: {
    useUtils: () => ({ proposals: { invalidate() {} } }),
    proposals: {
      repairOptions: {
        useQuery: () => ({
          data: {
            proposalId: "p",
            repairable: false,
            fields: [],
            members: [
              {
                key: "src",
                opIndex: 1,
                title: "Open Source + AI is Creating Millionaires",
                errorClass: "kind_missing",
                reason: "r",
                fixes: [
                  {
                    kind: "share_kind",
                    kindName: "Source",
                    profileSlug: "source",
                    spaceId: CONTENT_OS,
                    spaceName: "Content OS",
                    fromSpaceId: RESEARCH,
                    fromSpaceName: "Research",
                  },
                  {
                    kind: "file_elsewhere",
                    kindName: "Source",
                    profileSlug: "source",
                    spaceId: RESEARCH,
                    spaceName: "Research",
                  },
                ],
                waiting: [{ key: "src->proj:relates_to" }],
              },
            ],
          },
          isError: false,
          isLoading: false,
          refetch() {},
        }),
      },
      repair: { useMutation: () => ({ mutate() {}, isPending: false }) },
    },
  },
}));

import { FailedApproval } from "./FailedApproval";

const KIND_MISSING = {
  profileSlug: "source",
  kindName: "Source",
  workspaceId: CONTENT_OS,
  workspaceName: "Content OS",
  foundIn: [{ workspaceId: RESEARCH, name: "Research" }],
};
const REASON =
  "Couldn't file it — the kind \"Source\" isn't available in Content OS. It exists in Research.";

const DATA = {
  operations: [
    {
      op: "create_entity",
      ref: "note",
      profileSlug: "note",
      title: "How open-source products make money",
    },
    {
      op: "create_entity",
      ref: "src",
      profileSlug: "source",
      title: "Open Source + AI is Creating Millionaires",
    },
    {
      op: "create_entity",
      ref: "proj",
      profileSlug: "project",
      title: "Synap open-source launch",
      existingEntityId: "e-proj",
    },
    {
      op: "create_entity",
      ref: "link",
      profileSlug: "link",
      title: "github.com/synap",
    },
    {
      op: "create_relation",
      sourceRef: "src",
      targetRef: "proj",
      type: "relates_to",
    },
  ],
  failure: { errorClass: "kind_missing", kindMissing: KIND_MISSING },
  materialized: {
    opCount: 5,
    byOp: {
      note: { op: "create_entity", entityId: "e-note", linked: false },
      proj: { op: "create_entity", entityId: "e-proj", linked: true },
      link: { op: "create_entity", entityId: "e-link", linked: false },
    },
    failedOp: {
      key: "src",
      opIndex: 1,
      op: "create_entity",
      title: "Open Source + AI is Creating Millionaires",
      reason: REASON,
      errorClass: "kind_missing",
    },
    failedOps: [
      {
        key: "src",
        opIndex: 1,
        op: "create_entity",
        title: "Open Source + AI is Creating Millionaires",
        reason: REASON,
        errorClass: "kind_missing",
        kindMissing: KIND_MISSING,
      },
    ],
    waiting: [
      {
        key: "src->proj:relates_to",
        opIndex: 4,
        op: "create_relation",
        on: ["src"],
      },
    ],
    notRun: [],
    skipped: [],
  },
};

function render(): string {
  return renderToStaticMarkup(
    createElement(FailedApproval, {
      proposalId: "p",
      expectedRevision: 0,
      reason: REASON,
      onDecided() {},
      data: DATA,
    })
  );
}

/** The markup of the element carrying `attr`, up to its matching close. */
function section(html: string, attr: string): string {
  const at = html.indexOf(attr);
  expect(at, `${attr} is drawn`).toBeGreaterThan(-1);
  return html.slice(at, at + 4000);
}

describe("a capture that filed part of itself", () => {
  it("tells the true count", () => {
    expect(render()).toContain(
      "3 of 5 items filed · 1 could not be filed · 1 link waits"
    );
  });

  it("lists what landed, each a door to its record", () => {
    const landed = section(render(), "data-stopped-landed");
    for (const title of [
      "How open-source products make money",
      "Synap open-source launch",
      "github.com/synap",
    ]) {
      expect(landed).toContain(title);
    }
    expect(landed).toContain("e-note");
  });

  it("gives the item that could not be filed its fix buttons, then what waits on it", () => {
    const html = render();
    const item = section(html, 'data-failed-item="src"');
    expect(item).toContain("Open Source + AI is Creating Millionaires");
    expect(item).toContain(
      "Kind “Source” isn’t available in Content OS. It exists in Research."
    );
    // Buttons, not a sentence: the first one is the primary.
    expect(item).toMatch(
      /<button[^>]*data-member-fix="share_kind:[^"]*"[^>]*>(?:(?!<\/button>)[\s\S])*Make Source usable in Content OS(?:(?!<\/button>)[\s\S])*<\/button>/
    );
    expect(item).toMatch(
      /<button[^>]*data-member-fix="file_elsewhere:[^"]*"[^>]*>(?:(?!<\/button>)[\s\S])*File it in Research instead(?:(?!<\/button>)[\s\S])*<\/button>/
    );
    const waiting = section(item, "data-stopped-waiting");
    expect(waiting).toContain("Waiting for it:");
    expect(waiting).toContain(
      "Open Source + AI is Creating Millionaires → Synap open-source launch"
    );
  });
});
