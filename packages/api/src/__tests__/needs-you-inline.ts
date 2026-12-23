/**
 * The needs-you fact, delivered inline, for suites that test a DOOR or the
 * producer rather than the outbox: what a door owes reaches the (real or
 * mocked) `notifySessionNeedsYou` once the door dispatches it. Mock
 * `needs-you-raised.js` with it. The fact itself is proven by
 * `services/focus-sessions/__tests__/needs-you-raised.pglite.test.ts`.
 */
import type { SessionNeedsYouInput } from "../services/focus-sessions/needs-you-raised.js";

export async function needsYouInline() {
  const { notifySessionNeedsYou } =
    await import("../services/focus-sessions/notify-needs-you.js");
  const tell = async (p: SessionNeedsYouInput) => {
    await notifySessionNeedsYou(p);
  };
  return {
    oweSessionNeedsYou: async (_tx: unknown, p: SessionNeedsYouInput) => ({
      p,
    }),
    dispatchNeedsYou: async (owed?: { p: SessionNeedsYouInput } | null) => {
      if (owed) await tell(owed.p);
    },
    raiseSessionNeedsYouAfterCommit: tell,
    registerSessionNeedsYouReactor: () => undefined,
  };
}
