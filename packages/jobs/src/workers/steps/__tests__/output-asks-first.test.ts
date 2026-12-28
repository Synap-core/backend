import { describe, it, expect, beforeEach, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

/**
 * Chain test, door 1: an `entity_update` write step of a run whose context says
 * the automation asks first (`RunChainContext.asksFirstWrites`, set by the
 * executor from `automationAsksFirst`) hands the governed write door
 * `asksFirstWrites`, and a proposal it answers writes nothing (founder,
 * 27 Dec 2026, session dacc0961). Dropping the flag between the run context
 * and `checkAutomationWriteOrPropose` turns this red; the door's own rule is
 * pinned in `utils/__tests__/automation-governance.asks-first.test.ts`.
 */

const { checkMock } = vi.hoisted(() => ({ checkMock: vi.fn() }));

vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {
    db: {
      select: vi.fn(() => {
        const chain: Record<string, unknown> = {
          from: vi.fn(() => chain),
          where: vi.fn(() => chain),
          limit: vi.fn().mockResolvedValue([{ type: "note" }]),
        };
        return chain;
      }),
    },
    eq: vi.fn(),
    and: vi.fn(),
  })
);
vi.mock("../../../utils/automation-governance.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  checkAutomationWriteOrPropose: checkMock,
}));

const { writeEntityFieldsGoverned } = await import("../output.js");

const write = (automationContext: Record<string, unknown>) =>
  writeEntityFieldsGoverned({
    entityId: "e-1",
    properties: { status: "done" },
    ownerId: "owner-1",
    actingUserId: "owner-1",
    workspaceId: "ws-1",
    automationContext: automationContext as never,
    doing: "updating an entity",
    deniedLabel: "entity_update",
  });

describe("an entity_update step of a run that asks first", () => {
  beforeEach(() => {
    checkMock.mockReset();
    checkMock.mockResolvedValue({ proposed: true, proposalId: "p-1" });
  });

  it("asks the governed door with asksFirstWrites, and a proposal writes nothing", async () => {
    const out = await write({ asksFirstWrites: true, actorAgentUserId: null });
    expect(checkMock.mock.calls[0]![0]).toMatchObject({
      asksFirstWrites: true,
    });
    expect(out).toEqual({ status: "proposed", proposalId: "p-1" });
  });

  it("control: an unstamped run's context does not ask first", async () => {
    await write({ actorAgentUserId: null });
    expect(checkMock.mock.calls[0]![0].asksFirstWrites).toBeUndefined();
  });
});
