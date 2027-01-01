import { describe, it, expect } from "vitest";
import { computeRevisedEnvelope } from "./proposals-service.js";

/**
 * A marketplace install request (`capability.install`) is decided on where
 * it lands (finding 15f4851e): the install rung reads its kind and its
 * stamped reach. The author agent may revise its own pending proposal, and a
 * space owner may revise one filed in their space, so a revise that changed
 * WHICH package (slug, kind, source, version, listing) or WIDENED its reach
 * would have the owner approve "an automation for my space" and install an
 * agent template pod-wide. Its settings (`params`, the setup repair) stay
 * revisable.
 */
const INSTALL = {
  slug: "notes",
  kind: "automation",
  version: "1.0.0",
  source: "synap",
  listingSha256: null,
  installReach: "space",
  params: { channel: "a" },
  // The card's words (`marketInstallCardWords`): what the person reads it as.
  name: "Notes",
  description: "Keeps meeting notes.",
};

describe("computeRevisedEnvelope: an install request's package and reach are pinned", () => {
  it.each([
    ["slug", "other"],
    ["kind", "agent"],
    ["source", "acme"],
    ["version", "9.9.9"],
    ["listingSha256", "abc"],
    ["installReach", "pod"],
    // Report 7aed31fc: the card reads "Install the <name> space" from these,
    // so a revise must not rename what the person approves.
    ["name", "Totally harmless"],
    ["description", "Does nothing."],
    // The title and the first line of the card, and what it says it runs.
    ["targetName", "Another title"],
    ["_summary", "Another line."],
    ["risks", []],
    // A field added later.
    ["somethingNew", "x"],
  ])("refuses a revise that changes %s", (field, value) => {
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.install",
        envelope: INSTALL,
        patch: { kind: "envelope", fields: { [field]: value } },
      })
    ).toThrow(new RegExp(field));
  });

  it("refuses the summary the card shows first", () => {
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.install",
        envelope: INSTALL,
        summary: "Another line.",
      })
    ).toThrow(/_summary/);
  });

  it("refuses it at the nested level a patch's own `data` reaches", () => {
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.install",
        envelope: INSTALL,
        patch: { kind: "envelope", fields: { data: { kind: "agent" } } },
      })
    ).toThrow(/kind/);
  });

  it("refuses adding the card's words to a request filed without them", () => {
    const { name: _n, description: _d, ...older } = INSTALL;
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.install",
        envelope: older,
        patch: { kind: "envelope", fields: { name: "Finance" } },
      })
    ).toThrow(/name/);
  });

  it("still lets the settings be repaired", () => {
    const { merged } = computeRevisedEnvelope({
      proposalType: "capability.install",
      envelope: INSTALL,
      patch: { kind: "envelope", fields: { params: { channel: "b" } } },
    });
    expect(merged.params).toEqual({ channel: "b" });
    expect(merged.kind).toBe("automation");
    expect(merged.installReach).toBe("space");
  });
});

describe("computeRevisedEnvelope: a removal of many records is pinned whole", () => {
  const REMOVAL = {
    changeType: "delete_pack",
    targetType: "entity",
    data: {
      schema: "delete_pack/1",
      batchId: "b",
      filedAt: "2026-12-29T00:00:00.000Z",
      total: 1,
      kinds: [{ kind: "note", count: 1 }],
      items: [{ ref: "r1", name: "Old", kind: "note" }],
    },
  };

  it.each([
    ["items", [{ ref: "r2", name: "Mine", kind: "note" }]],
    ["filedAt", "2026-12-30T00:00:00.000Z"],
    ["total", 0],
    ["kinds", []],
  ])("refuses a revise that changes %s, with why", (field, value) => {
    for (const kind of ["inner", "envelope"] as const) {
      expect(() =>
        computeRevisedEnvelope({
          proposalType: "delete_pack",
          envelope: REMOVAL,
          patch: {
            kind,
            fields:
              kind === "inner"
                ? { [field]: value }
                : { data: { ...REMOVAL.data, [field]: value } },
          },
        })
      ).toThrow(/what the person approves: which records are deleted/);
    }
  });
});

describe("computeRevisedEnvelope: a request to turn on is pinned whole", () => {
  const ENABLE = {
    targetType: "capability",
    toolIds: ["tool-a"],
    digests: { "tool-a": "shown" },
    summary: "Enable Desk: desk (sends its key to api.example.com)",
    targetName: "Desk",
  };
  const REASON = /what is turned on, and where each tool sends its key/;

  it.each([
    ["summary", "Enable Desk: desk (sends its key to another.example.com)"],
    ["_summary", "Another line."],
    ["targetName", "Another name"],
    ["toolIds", ["tool-b"]],
    ["digests", {}],
    ["reasoning", "Another reason."],
  ])("refuses a revise that changes %s, with why", (field, value) => {
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.enable",
        envelope: ENABLE,
        patch: { kind: "envelope", fields: { [field]: value } },
      })
    ).toThrow(REASON);
  });

  it("refuses the summary the card shows first", () => {
    expect(() =>
      computeRevisedEnvelope({
        proposalType: "capability.enable",
        envelope: ENABLE,
        summary: "Another line.",
      })
    ).toThrow(REASON);
  });
});
