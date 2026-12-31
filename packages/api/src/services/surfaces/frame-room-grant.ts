/**
 * A ROOM READ IS BOUNDED BY THE ROOM (finding aaacfde6, plan fb1434ee): what
 * the frame read door asks of a key that is NOT a whole-floor caller (a pod
 * app's key, pinned to spaces) before it answers a read of its room.
 *
 * The fence admits the door on `channel.read` (`FRAME_READ`,
 * `access/grant-door-fence.ts`) because it cannot see the body; `frameRead`
 * therefore refuses such a key every surface but `room` first
 * ({@link frameRoomOnlyRefusal}), and judges each room op here:
 *
 *   1. PERMISSION: every permission `ROOM_SURFACE_GRANT` names for the op
 *      must be held by the key (`grantHoldsAction`, any scope). A key that
 *      lacks one is 403 naming it (`missing`), never an empty list.
 *   2. TIE: the two ops that name an object by id are tied to THIS room, and
 *      the row must pass the grant's own read clause (`grantReadPredicate`):
 *        proposals.get  a request filed from this channel
 *                       (`proposals.thread_id`), or by this room's session
 *                       (`proposals.session_id` = a `focus_sessions` row whose
 *                       `channel_id` is the room);
 *        sessions.ask   a session of this channel (`focus_sessions.
 *                       channel_id`), or one an AGENT-authored, non-ephemeral
 *                       message of this channel asks through a
 *                       `:::synap-ask{sessionId=...}` card (a person's post
 *                       of a card ties nothing).
 *      Any other id is 404, told apart from nothing.
 *
 * The tie runs for EVERY room caller, a person included: a room reads its one
 * conversation (decided default, 21 Dec 2026). The permission check runs only
 * for a key that is not a whole-floor caller (the person's own floor needs no
 * grant). Both are judged BEFORE the read is answered, and a refusal is logged
 * as refused by the door (it folds into `allowed`).
 *
 * The leaf is dependency-light on purpose: it never imports `frame-read.ts`
 * (which imports it), so it returns a verdict and the door throws.
 */
import {
  and,
  db,
  drizzleSql,
  eq,
  focusSessions,
  inArray,
  isNull,
  messages,
  or,
  personalRequestVisibleWhere,
  proposals,
} from "@synap/database";
import type { KeyGrant } from "@synap/database";
import { isUuid } from "@synap-core/types/property-render";
import { ROOM_SURFACE_GRANT } from "@synap-core/types/cell-bridge";
import {
  FRAME_READ_FULL,
  frameReadsWhole,
  grantHoldsAction,
} from "../../access/grant-door-fence.js";
import { grantReadPredicate } from "../../access/grant-read.js";

/** What the room check decided: go on, or the refusal the door throws. */
export type RoomVerdict =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly status: 403 | 404;
      readonly code: "FRAME_ROOM_PERMISSION" | "FRAME_SURFACE_NOT_FOUND";
      readonly message: string;
      readonly missing?: string[];
    };

const OK: RoomVerdict = { ok: true };

/**
 * The refusal of a key that is not a whole-floor caller on any surface but a
 * room (or the pod's command bar, `frame-bar-grant.ts`, which the door checks
 * before asking this), or null when the caller reads the whole floor. The Hub REST door
 * (`rest/frame-read.ts`) judges it FIRST, before `frameRead` loads or logs
 * anything: it is the only door the fence widened to such a key. `frameRead`
 * itself does not (other in-process callers, such as the published page, read
 * a document under an agent's grant). `missing` lists only the permissions
 * the key does not hold at all; a key that holds every one is still refused
 * (a pin never reads the whole floor), with `missing` empty.
 */
export function frameRoomOnlyRefusal(
  grant: KeyGrant | null | undefined
): { message: string; missing: string[] } | null {
  if (frameReadsWhole(grant)) return null;
  return {
    message:
      "This key reads a room (one conversation), or the pod's command bar in a space it reads whole, through this door, never another cell, a page, board or draft: those are read as the person. A key pinned to spaces cannot read them, whatever it holds.",
    missing: FRAME_READ_FULL.filter(
      (subject) => !grantHoldsAction(grant as KeyGrant, subject, "read")
    ).map((subject) => `${subject}.read`),
  };
}

const roomOps = ROOM_SURFACE_GRANT as Readonly<
  Record<string, readonly string[] | undefined>
>;

function notTied(what: string): RoomVerdict {
  return {
    ok: false,
    status: 404,
    code: "FRAME_SURFACE_NOT_FOUND",
    message: `Nothing to read for: this ${what} is not part of this room.`,
  };
}

/** The permissions of `op` the key does not hold (empty: it holds them all). */
function missingFor(op: string, grant: KeyGrant): string[] {
  return (roomOps[op] ?? []).filter((permission) => {
    const dot = permission.indexOf(".");
    return !grantHoldsAction(
      grant,
      permission.slice(0, dot),
      permission.slice(dot + 1)
    );
  });
}

/** Is this request filed from this channel, and does the grant read it? */
async function proposalTiedToRoom(
  proposalId: string,
  channelId: string,
  userId: string
): Promise<boolean> {
  const [row] = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(
      and(
        eq(proposals.id, proposalId),
        or(
          eq(proposals.threadId, channelId),
          inArray(
            proposals.sessionId,
            db
              .select({ id: focusSessions.id })
              .from(focusSessions)
              .where(eq(focusSessions.channelId, channelId))
          )
        ),
        personalRequestVisibleWhere(userId),
        grantReadPredicate(proposals)
      )
    )
    .limit(1);
  return row !== undefined;
}

/**
 * Is this session the room's own, or one the room asks through a
 * `:::synap-ask` card, and does the grant read it? The id is a validated uuid
 * (no pattern character), so it is safe in the card's pattern. The pattern READS
 * a card (a regex), it writes none: `[:]{3}` keeps it from reading as a directive
 * writer to the one-writer tripwire.
 */
async function sessionTiedToRoom(
  sessionId: string,
  channelId: string
): Promise<boolean> {
  const [own] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        eq(focusSessions.channelId, channelId),
        grantReadPredicate(focusSessions)
      )
    )
    .limit(1);
  if (own) return true;
  const [asked] = await db
    .select({ id: focusSessions.id })
    .from(focusSessions)
    .where(
      and(
        eq(focusSessions.id, sessionId),
        grantReadPredicate(focusSessions),
        drizzleSql`EXISTS (
          SELECT 1 FROM ${messages}
          WHERE ${messages.channelId} = ${channelId}
            AND ${isNull(messages.deletedAt)}
            AND ${messages.authorType} = 'ai_agent'
            AND ${messages.ephemeral} = false
            AND ${messages.content} ~ ${`[:]{3}synap-ask\\{[^}]*sessionId=["']?${sessionId}`}
        )`
      )
    )
    .limit(1);
  return asked !== undefined;
}

/**
 * Judge one read of an app's room: the key's permissions for the op, then the
 * tie of the object it names to the room. Only called on a declared room op.
 */
export async function judgeRoomRead(args: {
  op: string;
  params: Record<string, unknown>;
  channelId: string;
  /** The person the frame reads as. */
  userId: string;
  grant: KeyGrant | null | undefined;
}): Promise<RoomVerdict> {
  const { op, params, channelId, grant } = args;
  if (!frameReadsWhole(grant)) {
    const missing = missingFor(op, grant as KeyGrant);
    if (missing.length > 0) {
      return {
        ok: false,
        status: 403,
        code: "FRAME_ROOM_PERMISSION",
        message: `This key's grant does not let it read this in a room: it needs ${missing.map((p) => `'${p}'`).join(" and ")}. Nothing was read: this is a refusal, not an empty answer. The person can widen this access in pod admin.`,
        missing,
      };
    }
  }
  const id = params.id;
  if (op === "proposals.get") {
    if (typeof id !== "string" || !isUuid(id)) return notTied("request");
    return (await proposalTiedToRoom(id, channelId, args.userId))
      ? OK
      : notTied("request");
  }
  if (op === "sessions.ask") {
    if (typeof id !== "string" || !isUuid(id)) return notTied("question");
    return (await sessionTiedToRoom(id, channelId)) ? OK : notTied("question");
  }
  return OK;
}
