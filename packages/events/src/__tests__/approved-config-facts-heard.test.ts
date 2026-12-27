/**
 * An approved change to a kind, a relation type, a project's members or a cell
 * is still heard: a webhook on its type and an automation on its pattern both
 * get their job from the owed delivery.
 *
 * Real: the catalog, the delivery's fan-out and its reactors. Stubbed: the
 * queue, the outbox row's log append, and "is there a subscriber" (yes).
 *
 * NEGATIVE CONTROL: give one of these entries `reach: "log"` and its rows fail.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";

const send = vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
  return vi.fn(async (..._args: unknown[]) => "job");
});
vi.mock("../boss.js", () => ({ getBoss: () => ({ send }) }));
vi.mock("../outbound-webhook-subscribers.js", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../outbound-webhook-subscribers.js")
  >()),
  hasOutboundWebhookSubscriber: async () => true,
}));
vi.mock("@synap/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@synap/database")>()),
  owedEventLogged: async () => true,
}));

import { validateEventPattern } from "@synap-core/types/events";
import type { EventOutboxRow } from "@synap/database";
import { deliveryMismatch, emitOwedEvent } from "../owed-events.js";

const FACTS = [
  ["profile", "create"],
  ["profile", "update"],
  ["profile", "delete"],
  ["relation_def", "create"],
  ["projectMember", "create"],
  ["cell", "create"],
] as const;

beforeEach(() => send.mockClear());

describe("an approved configuration change is heard", () => {
  it.each(FACTS)(
    "%s.%s reaches webhooks and rules",
    async (subject, action) => {
      const type = `${subject}.${action}.completed`;
      expect(deliveryMismatch(type, "full")).toBeNull();
      expect(validateEventPattern(type)).toBe(type);

      const id = randomUUID();
      const result = await emitOwedEvent({
        id,
        type,
        userId: "person",
        workspaceId: randomUUID(),
        eventId: null,
        delivered: [],
        cause: null,
        createdAt: new Date(),
        payload: {
          subjectType: subject,
          subjectId: randomUUID(),
          action,
          data: { slug: "podcast" },
          delivery: "full",
        },
      } as unknown as EventOutboxRow);

      expect(result.complete).toBe(true);
      for (const queue of ["webhook-delivery", "automation-trigger-match"]) {
        const jobs = send.mock.calls.filter((c) => c[0] === queue);
        expect(jobs, queue).toHaveLength(1);
        expect(jobs[0]![1]).toMatchObject({
          eventType: type,
          data: { slug: "podcast" },
        });
      }
    }
  );
});
