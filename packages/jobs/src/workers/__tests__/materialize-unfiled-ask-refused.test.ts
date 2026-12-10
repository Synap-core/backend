/**
 * An approved agent proposal whose entity body still holds an unfiled
 * question DEFINITION (`:::synap-ask` + an `ask` props block, filed before the
 * agent doors refused it) is refused by the body door
 * (`ask-definition-guard.ts`). That refusal can never succeed on a retry, so
 * the materializer refuses it ONCE: no throw (a throw makes pg-boss retry it
 * into the dead-letter queue), no entity row, nothing announced as written.
 *
 * And the person is told: the approved proposal is recorded FAILED through
 * the one status door, with the refusal's sentence and a `validation` class
 * (the existing failure record Needs you reads), its payload kept.
 *
 * The playbook step path (`steps/output.ts`, which re-says the same refusal
 * in the step's own words and fails once) is `entity-create-body.test.ts`
 * case (g).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  EntityRepository,
  EventRepository,
  unfiledAskDefinitionMessage,
} from "@synap/database";
import { ProposalStatus } from "@synap/database/schema";
import { handleMaterialize } from "../materializer.js";

const { transitionProposal } = vi.hoisted(() => ({
  transitionProposal: vi.fn(async () => undefined),
}));

const append = vi
  .spyOn(EventRepository.prototype, "append")
  .mockResolvedValue({} as never);
const create = vi
  .spyOn(EntityRepository.prototype, "create")
  .mockResolvedValue({ id: "e-1" } as never);

vi.mock("@synap/database", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@synap/database")>();
  return {
    ...actual,
    getDb: async () => ({}),
    transitionProposal,
    db: {
      ...(actual.db as object),
      query: {
        proposals: {
          findFirst: vi.fn(async () => ({
            id: "p1",
            status: "approved",
            workspaceId: "ws-1",
            agentUserId: "agent-1",
            data: { profileSlug: "note", title: "Plan" },
          })),
        },
        entities: { findFirst: vi.fn(async () => undefined) },
      },
    },
  };
});

const DEFINITION = [
  ":::synap-ask",
  "```json",
  '{"key":"ship","ask":{"mode":"confirm"}}',
  "```",
  "",
  "Ship it?",
  ":::",
].join("\n");

const job = {
  id: "job-ask",
  name: "materialize",
  data: {
    eventId: "33333333-3333-4333-8333-333333333333",
    eventType: "entity.create.validated",
    subjectType: "entity",
    action: "create",
    subjectId: "11111111-1111-4111-8111-111111111111",
    userId: "u-1",
    data: {
      sourceProposalId: "p1",
      profileSlug: "note",
      title: "Plan",
      content: `Plan.\n\n${DEFINITION}\n`,
    },
  },
} as never;

beforeEach(() => {
  append.mockClear();
  create.mockClear();
  transitionProposal.mockClear();
});

describe("handleMaterialize: an agent's body holding an unfiled question", () => {
  it("is refused once (no throw, so no retry loop), writes no entity and announces nothing", async () => {
    await expect(handleMaterialize(job)).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });

  it("records the approved proposal as FAILED, with the sentence and a validation class, payload kept", async () => {
    await handleMaterialize(job);
    expect(transitionProposal).toHaveBeenCalledTimes(1);
    const [, move] = transitionProposal.mock.calls[0] as unknown as [
      unknown,
      {
        to: string;
        from: string[];
        set: { rejectionReason: string; data: Record<string, unknown> };
      },
    ];
    expect(move.to).toBe(ProposalStatus.APPROVAL_FAILED);
    expect(move.from).toEqual([
      ProposalStatus.APPROVED,
      ProposalStatus.AUTO_APPROVED,
    ]);
    expect(move.set.rejectionReason).toBe(
      unfiledAskDefinitionMessage("approval", "body")
    );
    expect(move.set.data).toEqual({
      profileSlug: "note",
      title: "Plan",
      failure: { errorClass: "validation" },
    });
  });
});
