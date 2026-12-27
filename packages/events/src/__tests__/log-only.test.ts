/**
 * The door of a record nobody reacts to (`recordLogOnly`): one `events` row on
 * the handle it is given, and a type somebody hears is REFUSED before anything
 * is written, so its rules and webhooks can never be silenced through here.
 *
 * Negative control: make `logOnlyRefusal` return null and the refusal case goes
 * red; insert on another handle than `on` and the transaction case goes red.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { databaseMock } from "@synap/database/testing";

vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});
vi.mock("@synap/database", (importOriginal) =>
  databaseMock(importOriginal, {})
);

import { OperationalEventTypes } from "../event-types.js";
import { recordLogOnly, type LogOnlyRecord } from "../log-only.js";

const written: Array<Record<string, unknown>> = [];
const on = {
  insert: () => ({
    values: async (row: Record<string, unknown>) => void written.push(row),
  }),
} as unknown as Parameters<typeof recordLogOnly>[0];
const record = (type: string) =>
  ({
    type,
    subjectType: "file",
    subjectId: "a-slug",
    userId: "person-1",
    data: { name: "x" },
  }) as LogOnlyRecord;

beforeEach(() => {
  written.length = 0;
});

describe("recordLogOnly", () => {
  it("writes the one row on the handle it is given", async () => {
    const row = await recordLogOnly(on, {
      ...record("file.sent"),
      agentUserId: "agent-1",
      source: "system",
    });
    expect(written).toEqual([
      expect.objectContaining({
        id: row.id,
        timestamp: row.at,
        type: "file.sent",
        subjectId: "a-slug",
        source: "system",
        agentUserId: "agent-1",
        isAgent: true,
      }),
    ]);
  });

  it("takes a proposal's request line", async () => {
    await recordLogOnly(on, record("entity.create.requested"));
    expect(written).toHaveLength(1);
  });

  it("refuses every type somebody hears, and an uncatalogued one", async () => {
    const heard = Object.values(
      OperationalEventTypes as Record<string, { type: string; reach: string }>
    ).filter((e) => e.reach === "fan-out");
    expect(heard.length).toBeGreaterThan(50);
    // A family's members too: a webhook may list `linkedin.send.completed`.
    for (const type of [
      ...heard.map((e) => e.type),
      "linkedin.send.completed",
      "nango.action.completed",
    ])
      await expect(recordLogOnly(on, record(type)), type).rejects.toThrow(
        /recordLogOnly refused: .* is heard/
      );
    await expect(
      recordLogOnly(on, record("nobody.knows.completed"))
    ).rejects.toThrow(/not in the fact catalog/);
    expect(written).toEqual([]);
  });

  it("throws when the row cannot be written", async () => {
    const broken = {
      insert: () => ({
        values: async () => {
          throw new Error("events is down");
        },
      }),
    } as unknown as Parameters<typeof recordLogOnly>[0];
    await expect(recordLogOnly(broken, record("file.sent"))).rejects.toThrow(
      "events is down"
    );
  });
});
