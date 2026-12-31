/**
 * Stand-ins for the fact doors @synap/events registers, for the suites that
 * run the real message or Wait writers without it (this package's own, and
 * those that mock @synap/events whole). Without a door those writers refuse.
 */
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  WAIT_EVENT_SUBJECT_TYPE,
  WAIT_EVENT_TYPES,
} from "@synap-core/types/waits";
import type { WaitFactDoor } from "../services/waits/waits-service.js";
import type { MessageFactDoor } from "../utils/emit-message-event.js";

/** Puts a Wait's history row where its delivery would: `events`, in `tx`. */
export const historyWaitFactDoor: WaitFactDoor = {
  owe: (tx, w) =>
    tx.execute(sql`
      insert into events (id, timestamp, type, subject_type, subject_id, user_id, source, workspace_id, data)
      values (${w.id}, ${w.at.toISOString()}, ${WAIT_EVENT_TYPES[w.change]}, ${WAIT_EVENT_SUBJECT_TYPE},
              ${w.waitId}, ${w.userId}, 'system', ${w.workspaceId}, ${JSON.stringify(w.data)}::jsonb)`),
};

/** Takes a message's fact and records nothing. */
export const silentMessageFactDoor: MessageFactDoor = {
  owe: async () => ({ id: randomUUID() }),
  dispatch: async () => undefined,
};
