/**
 * The same on a pod the software of 21 December saved.
 * Here the person also ticks the new hour of what they paused.
 * That pod had accepted its updates: it is on today's versions.
 * See `template-edits/trial.ts`.
 */
import { vi } from "vitest";

vi.mock("../../../../packages/database/dist/client-pg.js", async () =>
  (await import("./template-edits/pod-database.js")).clientPgModule()
);
vi.mock("../../../../packages/database/src/client-pg.js", async () =>
  (await import("./template-edits/pod-database.js")).clientPgModule()
);
vi.mock("@synap/api", () => import("../../../../packages/api/src/index.js"));
vi.mock("@synap/jobs", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () => ({ send: async () => undefined }),
}));
// The queue itself: every worker's `getBoss` is this one.
vi.mock("../../../../packages/events/dist/boss.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getBoss: () =>
    new Proxy(
      {},
      { get: (_t, k) => (k === "then" ? undefined : async () => null) }
    ),
}));
vi.mock("@synap/events", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  emitSideEffects: async () => undefined,
}));
vi.mock(
  "../../../../packages/api/src/utils/chat-realtime-broadcast.js",
  () => ({
    emitChatEvent: () => undefined,
  })
);

import { ROWS_HOURS } from "./template-edits/edits.js";
import { trial } from "./template-edits/trial.js";

trial(
  ROWS_HOURS,
  {},
  { laterHours: true, boxes: "schedules", oldPod: "today-hours" }
);
