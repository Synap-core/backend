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
  /** `<subjectType>.<action>.completed`: the events row's type. */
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

type OweEvents = (
  tx: unknown,
  facts: ReadonlyArray<Record<string, unknown>>
) => Promise<Array<{ id: string; type: string }>>;

/** The real `oweEvent` / `oweEvents`, each fact also handed to `onFact`. */
export function captureOwedFacts(
  actual: Record<string, unknown>,
  onFact: (fact: OwedFactCapture) => void
): {
  oweEvents: OweEvents;
  oweEvent: (
    tx: unknown,
    fact: Record<string, unknown>
  ) => Promise<{ id: string; type: string }>;
} {
  const owe = actual.oweEvents as OweEvents;
  const oweEvents: OweEvents = async (tx, facts) => {
    const owed = await owe(tx, facts);
    facts.forEach((f, i) =>
      onFact({
        type: owed[i]!.type,
        subjectType: f.subjectType as string,
        action: f.action as string,
        subjectId: f.subjectId as string,
        userId: f.userId as string,
        workspaceId: (f.workspaceId as string | null | undefined) ?? null,
        sessionId: (f.sessionId as string | null | undefined) ?? null,
        data: (f.data as Record<string, unknown>) ?? {},
        eventId: owed[i]!.id,
        durable: true,
      })
    );
    return owed;
  };
  return {
    oweEvents,
    oweEvent: async (tx, fact) => (await oweEvents(tx, [fact]))[0]!,
  };
}
