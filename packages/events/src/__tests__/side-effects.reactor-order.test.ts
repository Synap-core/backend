/**
 * R0 (reactions plan): the automation matcher's reactor lives in its own file
 * (`automation-trigger-match-reactor.ts`) but is REGISTERED by
 * `side-effects.ts` in its old place: 5th of the first-party reactors, after
 * cross-thread notify and before the hydration summary. The fan-out runs the
 * reactors in registration order, so the move must not change it.
 *
 * NEGATIVE CONTROL (`negctl/` branch): register the matcher anywhere else, or
 * register a copy of it in `side-effects.ts`, and this goes red.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../boss.js", () => ({ getBoss: () => ({ send: vi.fn() }) }));
// The real core (no wholesale mock: scripts/ci/database-mock-wholesale
// tripwire). It validates its config at import, which needs a database URL;
// nothing here connects. side-effects.ts reads two names: the logger and
// `config.server.vectorSearchEnabled`.
vi.hoisted(() => {
  process.env.DATABASE_URL ??= "postgresql://u:p@127.0.0.1:1/none";
});
vi.mock("@synap-core/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@synap-core/core")>();
  return {
    ...real,
    createLogger: () => ({
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
    }),
    config: {
      ...real.config,
      server: { ...real.config.server, vectorSearchEnabled: true },
    },
  };
});

const { getReactors } = await import("../side-effects.js");
const { automationTriggerMatchReactor } =
  await import("../automation-trigger-match-reactor.js");

/** The first-party reactors `side-effects.ts` registers, in their order. */
const FIRST_PARTY = [
  "search-index",
  "entity-embedding",
  "webhook-delivery",
  "cross-thread-notify",
  "automation-trigger-match",
  "hydration-summary",
  "session-recap-trigger",
  "connection-sync-approval",
  "document-passages",
  "interaction-note",
];

describe("the automation matcher's reactor keeps its place in the fan-out", () => {
  it("is registered once, 5th of the first-party reactors", () => {
    const ids = getReactors()
      .map((r) => r.id)
      .filter((id) => FIRST_PARTY.includes(id));
    expect(ids).toEqual(FIRST_PARTY);
  });

  it("the registered reactor IS the one its own file exports", () => {
    const registered = getReactors().filter(
      (r) => r.id === "automation-trigger-match"
    );
    expect(registered).toHaveLength(1);
    expect(registered[0]).toBe(automationTriggerMatchReactor);
  });
});
