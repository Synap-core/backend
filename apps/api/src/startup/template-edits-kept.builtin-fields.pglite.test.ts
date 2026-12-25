/**
 * Which new fields of Synap's own types a start brings to a pod that ran
 * before. `main-*`: as the founder's pod is: 8e082b8db3 brought it `realisedBy`;
 * `today-*`: still on v1.2.13. See `builtInFields` in `template-edits/trial.ts`.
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

import { builtInFields } from "./template-edits/trial.js";

const ANSWER = ["decision.answerMessageId", "decision.answerQuote"];
/** A whole type v1.2.13 did not have. */
const MAIL =
  "body cc direction externalId from fromName provider sentAt threadId title to"
    .split(" ")
    .map((f) => `mail.${f}`);
const AWAY = ["decision.realisedBy"];

builtInFields("main-main", { arrive: [], stayAway: [] });
builtInFields("main-build", { arrive: [], stayAway: [] });
builtInFields(
  "main-build",
  { arrive: [], stayAway: ["decision.answerQuote"] },
  { template: "research-decision", kind: "decision", field: "answerQuote" }
);
builtInFields("today-main", { arrive: [...ANSWER, ...MAIL], stayAway: AWAY });
