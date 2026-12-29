/**
 * A PERMISSION QUESTION ALWAYS COMES WITH A REAL REQUEST. A yes/no card on a
 * missing permission grants nothing when the person says yes: only Allow on an
 * access request widens a key. So an agent's write that would hand the person
 * such a card with no request behind it is refused, and told what to send.
 *
 * Refused: a slot handed to the person on `permission` whose ask is yes/no (no
 * ask, a confirm, a choice of two or fewer) and that joins no access request,
 * neither one it names (`blockerKey`) nor one a refusal filed. A deed outside
 * the pod (`act`, `form`, `provide`) and a real choice stay the agent's to ask.
 * A card already open is left alone, and a person's own write never comes here.
 * Neither does the replay of a write a person approved: it passed this check
 * when it was held, and no key rides the replay to file anything with.
 */

import { getAskingApiKeyId, getHeldWritesApprovedBy } from "@synap/database";
import type { ExpectedOutput } from "@synap/playbooks";
import { readOpenAccessRequestFor } from "./file-ask-context.js";
import { storedTwins } from "./slot-keys.js";

const isPermissionQuestion = (slot: ExpectedOutput): boolean =>
  slot.owner === "human" &&
  slot.blockedReason === "permission" &&
  !slot.retiredAt &&
  slot.status !== "done";

/** Would the person only be saying yes or no? Pure. */
export function isBarePermissionAsk(slot: ExpectedOutput): boolean {
  if (!isPermissionQuestion(slot)) return false;
  const ask = slot.ask as
    { mode?: string; options?: readonly unknown[] } | null | undefined;
  if (!ask || ask.mode === "confirm") return true;
  return ask.mode === "choose" && (ask.options?.length ?? 0) <= 2;
}

export function barePermissionAskMessage(
  labels: readonly string[],
  /** Is there a key whose access a request could widen? */
  hasKey: boolean
): string {
  const names = labels.map((l) => `"${l}"`).join(", ");
  const why = `Not asked, nothing was changed: ${names} is a yes/no question about a permission, and a yes would grant nothing.`;
  if (!hasKey)
    return `${why} This turn has no key a request could widen. If you need the person to choose how to go on, ask it as a decision (blockedReason "decision"); if it is something they do outside the pod, use an ask with mode "act".`;
  return `${why} Send the permission itself in that outcome's \`blockerKey\` (for example "health.read"), which files your access request so the person gets a real Allow; or call synap_request_access, and then do not also ask. If your key already holds it, just try the call again. If this is something the person does outside the pod, use an ask with mode "act".`;
}

/**
 * The refusal for what a write would newly hand the person, or the access
 * request its permission questions join (filed here when they name it).
 */
export async function barePermissionAskRefusal(input: {
  /** The session, when it exists already. */
  sessionId: string | null;
  /** The stored slots. */
  before: readonly ExpectedOutput[];
  /** The slots as this write would leave them. */
  after: readonly ExpectedOutput[];
  /** A request the door already found for this write. */
  knownRequestId?: string;
}): Promise<{
  refusal?: string;
  requestId?: string;
  /** Labels of this write that keep their own card beside the request. */
  keepOwnCard?: ReadonlySet<string>;
}> {
  if (getHeldWritesApprovedBy()) return {};
  const { twinOf } = storedTwins(input.before);
  const posed = input.after.filter((slot) => {
    if (!isPermissionQuestion(slot)) return false;
    const was = twinOf(slot);
    if (!was || !isPermissionQuestion(was)) return true;
    return isBarePermissionAsk(slot) && !isBarePermissionAsk(was);
  });
  if (posed.length === 0) return {};
  const requestId =
    input.knownRequestId ??
    (await readOpenAccessRequestFor(input.sessionId, posed));
  if (requestId) return { requestId };
  const bare = posed.filter(isBarePermissionAsk);
  if (bare.length === 0) return {};
  // Another question of this write (a deed, a real choice) may be why nothing
  // was joined: the yes/no ones are judged on their own.
  const others = posed.filter((s) => !isBarePermissionAsk(s));
  if (others.length > 0) {
    const own = await readOpenAccessRequestFor(input.sessionId, bare);
    if (own)
      return {
        requestId: own,
        keepOwnCard: new Set(others.map((s) => s.label)),
      };
  }
  return {
    refusal: barePermissionAskMessage(
      bare.map((s) => s.label),
      !!getAskingApiKeyId()
    ),
  };
}
