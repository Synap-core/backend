/**
 * An approved agent proposal whose entity body still holds an unfiled
 * question DEFINITION (`:::synap-ask` + an `ask` props block, filed before the
 * agent doors refused it) is refused by the body door
 * (`ask-definition-guard.ts`). That refusal can never succeed on a retry, so
 * the materializer refuses it ONCE: no throw (a throw makes pg-boss retry it
 * into the dead-letter queue), no entity row, nothing announced as written.
 *
 * The playbook step path (`steps/output.ts`, which turns the same refusal into
 * a non-retryable policy block) is `entity-create-body.test.ts` case (g).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { EntityRepository, EventRepository } from "@synap/database";
import { handleMaterialize } from "../materializer.js";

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
    db: {
      ...(actual.db as object),
      query: {
        proposals: {
          findFirst: vi.fn(async () => ({
            id: "p1",
            status: "approved",
            workspaceId: "ws-1",
            agentUserId: "agent-1",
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
});

describe("handleMaterialize: an agent's body holding an unfiled question", () => {
  it("is refused once (no throw, so no retry loop), writes no entity and announces nothing", async () => {
    await expect(handleMaterialize(job)).resolves.toBeUndefined();
    expect(create).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
  });
});
