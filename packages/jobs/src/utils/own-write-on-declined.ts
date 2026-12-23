/**
 * A RULE'S OWN WRITE DOES NOT REOPEN A NO.
 *
 * A clock rule may write on a thing (a status, a mark) and offer it in the same
 * run. The filing check compares a declined thing with its stamp, so the rule's
 * own write would read as a change. Around each such write the stamp is moved
 * on, ONLY when the thing is afterwards exactly what it was plus this write.
 * Anything else (a person changed it meanwhile, a validator rewrote a value)
 * leaves the stamp, and the thing is offered again: once too often, never
 * silently dropped.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createLogger } from "@synap-core/core";
import {
  db,
  and,
  eq,
  drizzleSql,
  proposals,
  ProposalStatus,
  declinedDataSql,
  standsDeclinedSql,
  thingStateSql,
  type ThingWrite,
} from "@synap/database";

const logger = createLogger({ module: "own-write-on-declined" });

/** The current run's rule, and the things it was declined on when it started. */
const declinedOfRun = new AsyncLocalStorage<{
  automationId: string;
  subjectIds: ReadonlySet<string>;
}>();

const declinedCardsOf = (automationId: string) =>
  and(
    eq(proposals.targetType, "playbook"),
    eq(proposals.proposalType, "run"),
    eq(proposals.status, ProposalStatus.REJECTED),
    drizzleSql`${proposals.data}->>'automationId' = ${automationId}`
  );

/** Run one pass of a rule, knowing which things it was declined on. */
export async function withDeclinesOfRule<T>(
  automation: { id: string; triggerType: string; flowDefinition: unknown },
  run: () => Promise<T>
): Promise<T> {
  const nodes = (automation.flowDefinition as { nodes?: unknown } | null)
    ?.nodes;
  const asks =
    automation.triggerType === "cron" &&
    Array.isArray(nodes) &&
    nodes.some(
      (n: { type?: string; data?: { mode?: string } }) =>
        n.type === "playbook_run" && n.data?.mode === "propose"
    );
  if (!asks) return run();
  const rows = await db
    .select({
      subjectId: drizzleSql<
        string | null
      >`${proposals.data}->'data'->>'subjectId'`,
    })
    .from(proposals)
    .where(declinedCardsOf(automation.id));
  const subjectIds = new Set(
    rows.flatMap((r) => (r.subjectId ? [r.subjectId] : []))
  );
  if (subjectIds.size === 0) return run();
  return declinedOfRun.run({ automationId: automation.id, subjectIds }, run);
}

/** Make one write of the running rule on `subjectId`; `change` says what it writes. */
export async function writeKeepingDeclines<T>(
  subjectId: string,
  change: ThingWrite,
  write: () => Promise<T>
): Promise<T> {
  const run = declinedOfRun.getStore();
  if (!run?.subjectIds.has(subjectId)) return write();
  const subject = drizzleSql`${subjectId}::text`;
  const cards = and(
    declinedCardsOf(run.automationId),
    drizzleSql`${proposals.data}->'data'->>'subjectId' = ${subjectId}`
  );
  const attempt = async <R>(read: () => Promise<R>): Promise<R | undefined> => {
    try {
      return await read();
    } catch (err) {
      logger.warn(
        { err, automationId: run.automationId, subjectId },
        "declined card not re-stamped: the thing may be offered again"
      );
      return undefined;
    }
  };
  const standing = await attempt(() =>
    db
      .select({
        id: proposals.id,
        expected: drizzleSql<string>`${thingStateSql(subject, change)}`,
      })
      .from(proposals)
      .where(and(cards, standsDeclinedSql()))
  );
  const out = await write();
  for (const card of standing ?? []) {
    await attempt(() =>
      db
        .update(proposals)
        .set({ data: declinedDataSql() })
        .where(
          and(
            eq(proposals.id, card.id),
            eq(proposals.status, ProposalStatus.REJECTED),
            drizzleSql`${thingStateSql(subject)} = ${card.expected}`
          )
        )
    );
  }
  return out;
}
