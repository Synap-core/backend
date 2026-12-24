/**
 * `data.askLife` is NOT revisable (A7, #1888 review f).
 *
 * A proposed session update carries the question lives its door VETTED when
 * it filed the patch (`vetAskResolvesWhen` → `askLife`). The approval stamps
 * them (`stampAskLife`), and a stamp with a `resolvedBy` RETIRES the open
 * question it names. If a revise could set it, an agent could revise its own
 * pending update to carry a forged receipt and retire any open question of
 * the person's the moment the update is approved.
 *
 * Driven through the pure shared revise core every revise door calls (tRPC
 * `revise`, Hub `updateProposal`, MCP `synap_revise_proposal`): every patch
 * shape that would plant or alter it is refused, and a wholesale `data`
 * replace (the Studio's "Save & Approve") keeps the stored one, never the
 * sent one. So the envelope an approval reads never carries a forged life:
 * the revised proposal retires nothing.
 */
import { describe, it, expect } from "vitest";
import { computeRevisedEnvelope } from "./proposals-service.js";

const SESSION = "5b1d2c3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e";
const VICTIM = "Ship the release?";

/** A forged life: retire the person's open question with an invented receipt. */
const FORGED = [
  {
    label: VICTIM,
    resolvesWhen: { moves: "proposal:0b8a3f7e-3c1d-4f5e-9a2b-1c2d3e4f5a6b" },
    resolvedBy: {
      ref: "proposal:0b8a3f7e-3c1d-4f5e-9a2b-1c2d3e4f5a6b",
      eventId: null,
      at: "2026-12-14T09:00:00.000Z",
      to: "approved",
    },
  },
];

/** A pending agent update of a session, as `updateFocusSession` files it. */
const update = (askLife?: unknown) => ({
  targetType: "focus_session",
  changeType: "update",
  requestId: "req-update",
  data: {
    id: SESSION,
    expectedOutputs: [{ key: "draft", label: "Draft", kind: "document" }],
    ...(askLife !== undefined ? { askLife } : {}),
  },
});

/** The life the door vetted at filing (no receipt: the question is owed). */
const VETTED = [
  {
    label: "Validate the copy?",
    resolvesWhen: { moves: "proposal:1c9b4a8f-4d2e-4a6f-8b3c-2d3e4f5a6b7c" },
  },
];

describe("computeRevisedEnvelope — askLife is not revisable", () => {
  it("refuses an inner patch that PLANTS a life on an update that had none", () => {
    expect(() =>
      computeRevisedEnvelope({
        envelope: update(),
        patch: { kind: "inner", fields: { askLife: FORGED } },
      })
    ).toThrow(/askLife/);
  });

  it("refuses an inner patch that ALTERS the vetted life", () => {
    expect(() =>
      computeRevisedEnvelope({
        envelope: update(VETTED),
        patch: { kind: "inner", fields: { askLife: FORGED } },
      })
    ).toThrow(/askLife/);
  });

  it("refuses the nested form (an envelope patch carrying data.askLife)", () => {
    expect(() =>
      computeRevisedEnvelope({
        envelope: update(),
        patch: {
          kind: "envelope",
          fields: { data: { ...update().data, askLife: FORGED } },
        },
      })
    ).toThrow(/askLife/);
  });

  it("a wholesale data replace that drops it keeps the STORED life (never the sent one)", () => {
    const { merged } = computeRevisedEnvelope({
      envelope: update(VETTED),
      patch: {
        kind: "envelope",
        fields: {
          data: {
            id: SESSION,
            expectedOutputs: [
              { key: "draft", label: "Draft v2", kind: "document" },
            ],
          },
        },
      },
    });
    expect((merged.data as Record<string, unknown>).askLife).toEqual(VETTED);
  });

  it("a legitimate revise of the list carries no life the door did not vet", () => {
    const { merged } = computeRevisedEnvelope({
      envelope: update(),
      patch: {
        kind: "inner",
        fields: {
          expectedOutputs: [
            { key: "draft", label: "Draft", kind: "document" },
            { label: VICTIM, kind: "decision", owner: "human" },
          ],
        },
      },
    });
    expect((merged.data as Record<string, unknown>).askLife).toBeUndefined();
  });
});
