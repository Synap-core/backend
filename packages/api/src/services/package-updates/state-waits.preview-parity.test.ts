/**
 * The lookup behind "an update of this space adds this state" and the update
 * page's preview read the SAME engine pass. This pins that they cannot drift:
 * on one space, both ask the engine the same question (same definition, same
 * package, same `accepted` choice, a dry run), and every field the lookup says
 * gains states is a field the page lists under "choices changed". The engine
 * is stubbed with one report; what is compared is what each reader asks and
 * what each makes of the answer.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const h = vi.hoisted(() => ({ reconcile: vi.fn() }));

const DEFINITION = {
  profiles: [
    {
      slug: "lead",
      displayName: "Lead",
      properties: [{ slug: "stage", label: "Stage" }],
    },
    {
      slug: "deal",
      displayName: "Deal",
      properties: [{ slug: "priority", label: "Priority" }],
    },
  ],
};

vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  db: {
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ settings: {}, packageSlug: "crm" }],
        }),
      }),
    }),
  },
  readTemplateState: () => ({ slug: "crm" }),
  reconcileWorkspaceFromDefinition: h.reconcile,
  // The pass leaves out the items that follow a type deleted on the pod: none.
  leaveOutDeletedTypes: async () => ({ types: [] }),
  withoutAutomationsOn: (automations: unknown) => ({ kept: automations }),
  nextWorkspaceCapabilities: () => null,
}));
vi.mock("./standing.js", () => {
  const list = async () => [
    {
      kind: "workspace",
      slug: "crm",
      hasUpdate: true,
      workspaceIds: ["0bbbbbbb-0000-4000-8000-0000000000aa"],
    },
  ];
  return { listSpacePackages: list, listInstalledPackages: list };
});
vi.mock("../template-apply/template-items.js", () => ({
  templateLayersFor: async () => ({
    overlay: false,
    layerOne: DEFINITION,
    layerTwo: {},
  }),
  forAnyReader: (items: unknown) => items,
  readTemplateItems: async () => ({
    names: [],
    left: [],
    reach: [],
    settled: [],
    moves: [],
    removed: [],
    doubles: [],
    unread: null,
  }),
}));
vi.mock("../playbooks/template-playbook-names.js", () => ({
  withSureFormerNames: async (p: unknown[]) => p,
  withLivePlaybookNames: async () => ({ automations: [] }),
  findTemplatePlaybookRow: async () => null,
  findArchivedTemplatePlaybookRow: async () => null,
}));
vi.mock("./layer-two-lines.js", () => ({ layerTwoLines: async () => [] }));
vi.mock("../template-apply/base-defaults.js", () => ({
  BASE_DEFAULTS_SLUG: "synap-defaults",
  readBaseDefaultsChanges: async () => ({}),
}));
vi.mock("../capabilities/resolve-workspace-template.js", () => ({
  resolveWorkspaceTemplate: async () => null,
}));

import { previewSpaceTemplateUpdate } from "./space-update-preview.js";
import { waitingStatesOf } from "./state-waits.js";
import { templateWords } from "./space-update-preview-rows.js";

const report = {
  profiles: { added: [] },
  properties: {
    added: [],
    conflicts: [],
    // One field gains a state; one only changes its categories.
    enumsUpdated: [
      {
        profile: "lead",
        slug: "stage",
        added: [{ key: "booked", label: "Meeting booked" }],
      },
      { profile: "deal", slug: "priority", added: [] },
    ],
    lifecycles: { declared: [] },
  },
  views: { added: [] },
  documents: { added: [] },
  entityLinks: { added: [] },
  alsoChanged: [],
};

beforeEach(() => {
  h.reconcile.mockReset();
  h.reconcile.mockResolvedValue(report);
});

describe("the lookup and the update page read one engine pass", () => {
  it("ask the engine the same question, and the lookup's fields are on the page's list", async () => {
    const ws = "0bbbbbbb-0000-4000-8000-0000000000aa";
    const preview = await previewSpaceTemplateUpdate({
      userId: "u1",
      workspaceId: ws,
      slug: "crm",
      installedVersion: "1",
      targetVersion: "2",
      body: {},
    });
    const waiting = await waitingStatesOf(ws, "u1");

    expect("unread" in preview).toBe(false);
    expect(h.reconcile).toHaveBeenCalledTimes(2);
    const [fromPage, fromLookup] = h.reconcile.mock.calls.map((c) => c[0]);
    expect(fromLookup).toEqual(fromPage);
    expect(fromLookup.accepted).toBe("update");
    expect(fromLookup.dryRun).toBe(true);

    const onPage = (preview as { changes: { choicesChanged: string[] } })
      .changes.choicesChanged;
    expect(onPage).toEqual(["Stage (Lead)", "Priority (Deal)"]);
    expect(waiting?.added).toEqual([
      { slug: "crm", profile: "lead", field: "stage", keys: ["booked"] },
    ]);
    // ...every field the lookup says gains states is one the page lists.
    const words = templateWords(DEFINITION as never);
    for (const a of waiting?.added ?? [])
      expect(onPage).toContain(
        words.field({ profile: a.profile, slug: a.field })
      );
  });
});
