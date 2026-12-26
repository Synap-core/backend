/**
 * What the pod's database says about an AI turn's principal, read ONCE for the
 * reads of a turn that arrive together.
 *
 * For one question the AI service sends about eight reads at the same moment,
 * all with the same signed delegation, and each repeated the same seven
 * queries. The first read starts the check; a read that arrives while it runs
 * awaits the same answer. This is not a cache: the entry is removed when the
 * check ends, answered or failed, so the next read checks again.
 *
 * KEY: the whole signed token. Its signature covers everything the check
 * depends on (`sub` the person, `act.sub` the agent, the app's or the outside
 * AI's grant, the turn), and the check reads no header, parameter or path. Two
 * people, agents, grants or turns therefore never share, nor do a token and
 * its refresh. The caller verifies the signature and expiry BEFORE it asks.
 *
 * REMOVED ACCESS: a read that starts its own check sees every removal made
 * before it arrived. A read that joins may be answered from rows read before it
 * arrived, so a removal can be missed for at most the length of the check
 * already running: five short steps, but no statement timeout bounds them, so
 * a stalled database lengthens it. Never longer: the read after that check
 * starts a new one.
 *
 * Nothing of a request comes in here (no context, connection, signal or
 * logger), so an aborted request cannot cancel the others, and each caller
 * gets its own copy of the answer.
 */
import { db, eq, users, type VerifiedIsDelegation } from "@synap/database";
import { isGuestPrincipal } from "../../../access/guest-containment.js";
import { hubRouteClass } from "../../../access/grant-door-fence.js";
import { reportNoPodAccess } from "../../../access/pod-access.js";
import {
  resolveSynapAiCeiling,
  type SynapAiCeiling,
} from "../../../services/synap-ai-ceiling.js";

export type TurnRights =
  | { status: "unknown-operator" }
  | { status: "guest" }
  | { status: "ok"; ceiling: SynapAiCeiling };

type Principal = Pick<VerifiedIsDelegation, "operatorUserId" | "agentUserId">;

/**
 * Is `userId` a guest? A principal with no access to the pod at all is
 * REPORTED beside it (B1, `access/pod-access.ts`), not yet refused. Two
 * independent reads, so they start together (they share one audience probe,
 * memoized on `probeKey`); the guest answer never waits for the report, which
 * says nothing of a guest.
 */
export async function guestOrReported(
  userId: string,
  probeKey: object
): Promise<boolean> {
  const reported = reportNoPodAccess(userId, probeKey, "hub");
  reported.catch(() => undefined);
  if (await isGuestPrincipal(userId, probeKey)) return true;
  await reported;
  return false;
}

async function readTurnRights({
  operatorUserId,
  agentUserId,
}: Principal): Promise<TurnRights> {
  const operator = await db.query.users.findFirst({
    where: eq(users.id, operatorUserId),
    columns: { id: true },
  });
  if (!operator) return { status: "unknown-operator" };
  // The probes' memo key: this check's own object, never a request.
  if (await guestOrReported(operatorUserId, {})) return { status: "guest" };
  return {
    status: "ok",
    ceiling: agentUserId
      ? await resolveSynapAiCeiling(operatorUserId, agentUserId)
      : { status: "not-applicable" },
  };
}

/** The checks running now, by signed token. Never holds a finished one. */
const running = new Map<string, Promise<TurnRights>>();

/**
 * May this request join a running check? Only a GET or HEAD the fence classes
 * as a read. The class alone is not enough: it calls some POSTs reads that
 * write (`POST /chat/turns`, `POST /commands/:id/run`).
 */
function joins(method: string, rel: string): boolean {
  const m = method.toUpperCase();
  return (m === "GET" || m === "HEAD") && hubRouteClass(m, rel) === "read";
}

/**
 * The turn's rights for one request whose `token` is ALREADY verified. A write
 * always does its own check: it neither joins one nor lets a read join its own.
 * A failed check throws for everyone waiting on it.
 */
export async function turnRights(
  token: string,
  principal: Principal,
  method: string,
  rel: string
): Promise<TurnRights> {
  if (!joins(method, rel)) return readTurnRights(principal);
  let check = running.get(token);
  if (!check) {
    check = readTurnRights(principal).finally(() => running.delete(token));
    running.set(token, check);
  }
  return structuredClone(await check);
}
