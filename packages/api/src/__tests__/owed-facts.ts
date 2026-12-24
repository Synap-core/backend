/**
 * What a door OWES, for a test that reads its event.
 *
 * Since the switch to FULL delivery (durable-events plan E2), a session fact
 * (`focus_session.closed`, `slot_answered`, `stage_changed`) is neither
 * emitted (`emitSideEffects`) nor logged (`logEvent`) by its door: the door
 * OWES it (`oweEvent`, in its transaction) and the outbox delivers it, the
 * one `events` row first, then every reactor. A test that captured the older
 * emit or log row wraps the REAL door with this instead: every owed fact is
 * handed to `onFact` in the shape the fan-out gives the reactors (`eventId`
 * = the fact's id, `durable: true`), and the row is still owed for real.
 *
 *   vi.mock("@synap/events", async (importOriginal) => {
 *     const actual = await importOriginal<Record<string, unknown>>();
 *     const { captureOwedFacts } = await import("<…>/__tests__/owed-facts.js");
 *     return { ...actual, ...captureOwedFacts(actual, (f) => h.effects.push(f)) };
 *   });
 */

/** One owed fact, as its delivery fans it out (plus its catalog type). */
export interface OwedFactCapture extends Record<string, unknown> {
  /** `<subjectType>.<action>.completed` (or the fact's explicit `type`): the events row's type. */
  type: string;
  subjectType: string;
  action: string;
  subjectId: string;
  userId: string;
  workspaceId: string | null;
  sessionId: string | null;
  data: Record<string, unknown>;
  /** The fact's id: its `events` row's id and the fan-out's `eventId`. */
  eventId: string;
  durable: true;
}

type OweEvent = (
  tx: unknown,
  fact: Record<string, unknown>
) => Promise<{ id: string; type: string }>;

type OweAndDispatch = (
  fact: Record<string, unknown>
) => Promise<{ id: string; type: string } | null>;

/** The fact as its fan-out gives it, plus its id and type. */
function captured(
  f: Record<string, unknown>,
  owed: { id: string; type: string }
): OwedFactCapture {
  return {
    type: owed.type,
    subjectType: f.subjectType as string,
    action: f.action as string,
    subjectId: f.subjectId as string,
    userId: f.userId as string,
    workspaceId: (f.workspaceId as string | null | undefined) ?? null,
    sessionId: (f.sessionId as string | null | undefined) ?? null,
    data: (f.data as Record<string, unknown>) ?? {},
    eventId: owed.id,
    durable: true,
  };
}

/**
 * The real `oweEvent` and `oweAndDispatch` (a door whose write already
 * committed), each fact also handed to `onFact`.
 */
export function captureOwedFacts(
  actual: Record<string, unknown>,
  onFact: (fact: OwedFactCapture) => void,
  opts: {
    /**
     * The catalog type whose owe FAILS (throws) now, or null: a test that
     * proves a door owes IN its write's transaction makes the owe fail and
     * reads the write rolled back with it.
     */
    failType?: () => string | null;
  } = {}
): { oweEvent: OweEvent; oweAndDispatch: OweAndDispatch } {
  const refuse = (f: Record<string, unknown>) => {
    // An explicit `type` (a catalogued type that predates the naming
    // grammar: `message.sent`) is the fact's type.
    const type =
      typeof f.type === "string"
        ? f.type
        : `${String(f.subjectType)}.${String(f.action)}.completed`;
    if (opts.failType?.() === type) {
      throw new Error(`owe failed (test): ${type}`);
    }
  };
  // `@synap/events` exports the one-fact doors; every session door owes
  // through one of them.
  const owe = actual.oweEvent as OweEvent;
  const oweAfter = actual.oweAndDispatch as OweAndDispatch;
  if (typeof owe !== "function" || typeof oweAfter !== "function") {
    throw new Error(
      "captureOwedFacts: @synap/events exports no oweEvent / oweAndDispatch"
    );
  }
  return {
    oweEvent: async (tx, f) => {
      refuse(f);
      const owed = await owe(tx, f);
      onFact(captured(f, owed));
      return owed;
    },
    oweAndDispatch: async (f) => {
      refuse(f);
      const owed = await oweAfter(f);
      if (owed) onFact(captured(f, owed));
      return owed;
    },
  };
}

/**
 * For a suite that is NOT about events and stubs `@synap/events`: the owe and
 * the delivery as no-ops (an entity door owes its fact in its transaction,
 * durable events E-gamma; the fact itself is not under test there). The
 * owed fact keeps its grammar's type; nothing is written.
 */
export function stubOwedFacts(): {
  oweEvent: (
    tx: unknown,
    fact: Record<string, unknown>
  ) => Promise<{ id: string; at: Date; type: string; duplicate: false }>;
  dispatchOwed: () => Promise<number>;
} {
  return {
    oweEvent: async (_tx, f) => ({
      id: globalThis.crypto.randomUUID(),
      at: new Date(),
      type:
        typeof f.type === "string"
          ? f.type
          : `${String(f.subjectType)}.${String(f.action)}.completed`,
      duplicate: false,
    }),
    dispatchOwed: async () => 0,
  };
}
