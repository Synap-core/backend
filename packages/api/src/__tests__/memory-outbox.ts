/**
 * An in-memory event outbox, for a unit suite that runs the REAL owe and
 * delivery (@synap/events `owed-events.ts`: `oweEvent`, `dispatchOwed`, the
 * fan-out and its reactors) with no database. Spread it into a partial
 * `@synap/database` mock; every other export stays real:
 *
 *   const outbox = vi.hoisted(() => ({ appended: [] as any[] }));
 *   vi.mock("@synap/database", async (importOriginal) => {
 *     const actual = await importOriginal<Record<string, unknown>>();
 *     const { memoryOutbox } = await import("<…>/__tests__/memory-outbox.js");
 *     return { ...actual, ...memoryOutbox((e) => outbox.appended.push(e)) };
 *   });
 *
 * `db.transaction` hands its callback a stand-in executor (the outbox insert
 * is the only write it sees); each delivery appends its `events` row through
 * `onAppend`, in the shape `eventRepository.append` receives. The reactors
 * enqueue through the global pg-boss (`globalThis.__synap_pg_boss__`): set
 * it to a fake. What a real database adds (the owe in the caller's
 * transaction, its rollback) is the PGlite suites' to prove.
 */

interface MemoryRow extends Record<string, unknown> {
  id: string;
  dedupeKey: string | null;
  createdAt: Date;
  delivered: string[];
  attempts: number;
  emittedAt: Date | null;
  eventId: string | null;
}

export function memoryOutbox(onAppend: (event: Record<string, any>) => void) {
  const rows = new Map<string, MemoryRow>();
  return {
    db: {
      transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn({}),
    },
    insertEventOutbox: async (
      _tx: unknown,
      inserts: ReadonlyArray<Record<string, unknown>>
    ) =>
      inserts.map((r) => {
        const key = (r.dedupeKey as string | null) ?? null;
        const first = key
          ? [...rows.values()].find((x) => x.dedupeKey === key)
          : undefined;
        if (first) {
          return { id: first.id, createdAt: first.createdAt, duplicate: true };
        }
        const row: MemoryRow = {
          ...r,
          id: r.id as string,
          dedupeKey: key,
          createdAt: r.createdAt as Date,
          delivered: [],
          attempts: 0,
          emittedAt: null,
          eventId: null,
        };
        rows.set(row.id, row);
        return { id: row.id, createdAt: row.createdAt, duplicate: false };
      }),
    claimOwedEvent: async (_db: unknown, id: string) => {
      const row = rows.get(id);
      if (!row || row.emittedAt) return null;
      row.attempts++;
      return row;
    },
    settleOwedEvent: async (
      _db: unknown,
      id: string,
      outcome: {
        eventId: string | null;
        delivered: string[];
        complete: boolean;
      }
    ) => {
      const row = rows.get(id)!;
      row.eventId = outcome.eventId;
      row.delivered = outcome.delivered;
      if (outcome.complete) row.emittedAt = new Date();
      return { parked: false, settled: true };
    },
    orderOwedEvents: async (_db: unknown, ids: readonly string[]) => [...ids],
    owedEventLogged: async () => false,
    eventRepository: {
      append: async (event: Record<string, any>) => {
        onAppend(event);
        return { id: event.id };
      },
    },
  };
}
