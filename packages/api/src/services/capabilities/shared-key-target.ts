/**
 * WHERE A SHARED KEY GOES.
 *
 * A shared (pod-wide) key is lent to every member. It goes only where its
 * owner or a pod admin sent it. "Where" is what the row says today: a tool's
 * address, sign-in, header, key, executor and kind; an MCP server's address,
 * key and header.
 *
 * `target_vouched_by` (0621) on `tools` and `mcp_servers` is a mark,
 * `<who>:<digest>`: who stands behind that, and a digest of what they stood
 * behind. `<who>` is
 *   - `pod`: a pod admin set the whole target, or turned the row on after
 *     seeing it;
 *   - a user id: that person did. It counts for the keys they own;
 *   - `several`: nobody alone, so nobody does until a pod admin turns it on.
 * A mark holds only while the row still says what its digest says, so a change
 * needs no word here. NULL: written before the column. `vouchedByUnmarked`
 * answers, and a start of the pod writes its answer once
 * (`shared-key-marks.ts`).
 *
 * Only this module makes the value; no input schema carries it. Personal keys
 * and vault grants do not pass here.
 */
import { createHash } from "node:crypto";
import {
  and,
  db,
  eq,
  findRedeemableGrant,
  getActingAgentUserId,
  inArray,
  isNull,
  podRoleOf,
  type PodRoleReadConn,
} from "@synap/database";
import {
  links,
  liveLinkWhere,
  secrets,
  tools,
  workspaceMembers,
} from "@synap/database/schema";
import { SPACE_MANAGE_ROLES } from "@synap-core/types/workspaces";
import { TRPCError } from "@trpc/server";
import { isPodAdmin } from "../../utils/workspace-role.js";
import { vaultSecretIdOf } from "@synap-core/types/vault";
import { canonicalJson } from "./capability-drift.js";

export const VOUCHED_BY_POD = "pod";
export const VOUCHED_BY_SEVERAL = "several";

type MarkConn = PodRoleReadConn & Pick<typeof db, "select">;

/** The addresses a tool's config names: its own, and its sign-in's. */
export function addressesOf(config: unknown): {
  baseUrl: string | null;
  signIn: string | null;
} {
  const c = (config ?? {}) as Record<string, any>;
  const text = (v: unknown) => (typeof v === "string" && v ? v : null);
  return { baseUrl: text(c.baseUrl), signIn: text(c.auth?.signIn?.url) };
}

interface ToolTarget {
  credentialRef: string | null;
  config: unknown;
  executor: string;
  kind: string;
}

interface ServerTarget {
  transport: string;
  url: string | null;
  auth: { credentialRef: string; header: string } | null;
}

/** What the rule reads of a `tools` or `mcp_servers` row. */
export type SharedKeyTarget = {
  id?: string;
  /** A way to connect: the tool it belongs to. */
  methodOf?: string | null;
  /** Is it on? A way to connect is when its tool is. */
  approved: boolean;
  workspaceId: string | null;
  /** An `mcp_servers` row keeps no creator. */
  createdBy?: string | null;
  targetVouchedBy: string | null;
} & (ToolTarget | ServerTarget);

/**
 * A digest of where a row sends its key: each address as it is written, and
 * the named fields that decide where the key goes in the call.
 */
function digestOf(row: ToolTarget | ServerTarget): string {
  let says: unknown;
  if ("transport" in row) {
    const { transport, url, auth } = row;
    says = [transport, url, auth?.credentialRef, auth?.header];
  } else {
    const c = (row.config ?? {}) as Record<string, any>;
    const { type, in: where, name, signIn, token, baseUrlFrom } = c.auth ?? {};
    says = [
      [row.credentialRef, c.field, row.executor, row.kind],
      c.baseUrl,
      [type, where, name],
      [signIn?.url, signIn?.method, signIn?.credential],
      [token?.path, token?.header, baseUrlFrom],
    ];
  }
  return createHash("sha256").update(canonicalJson(says)).digest("hex");
}

const markOf = (who: string, row: ToolTarget | ServerTarget) =>
  `${who}:${digestOf(row)}`;

/**
 * The digest of a row with its ways to connect, as a page or a request shows
 * them. A person who turns the row on sends it back (`marksOfTurningOn`).
 */
export function shownDigest(
  rows: readonly ((ToolTarget | ServerTarget) & { id: string })[]
): string {
  const says = rows.map((r) => [r.id, digestOf(r)].join(":")).sort();
  return createHash("sha256").update(says.join()).digest("hex");
}

/** Who a row's mark names, while the row says what they stood behind. */
function whoStandsBehind(row: SharedKeyTarget): string | null {
  const mark = row.targetVouchedBy ?? "";
  const at = mark.lastIndexOf(":");
  const who = mark.slice(0, at);
  return at > 0 &&
    who !== VOUCHED_BY_SEVERAL &&
    mark.slice(at + 1) === digestOf(row)
    ? who
    : null;
}

/** Who writes a target. Read BEFORE a transaction, then passed in. */
export interface TargetWriter {
  id: string;
  podAdmin: boolean;
}

/**
 * The writer of a target: the acting agent when there is one (an agent never
 * stands in for a pod admin), else the person. `agentUserId`: one the server
 * knows, or one this person may name (`namedAgentRefusal`), never plain input.
 */
export async function targetWriter(
  userId: string,
  agentUserId?: string | null
): Promise<TargetWriter> {
  const agent = getActingAgentUserId() ?? agentUserId;
  if (agent) return { id: agent, podAdmin: false };
  return { id: userId, podAdmin: await isPodAdmin(userId) };
}

/** The mark of a row whose whole target `by` just set. */
export function vouchedByWriter(
  by: TargetWriter,
  row: ToolTarget | ServerTarget
): string {
  return markOf(by.podAdmin ? VOUCHED_BY_POD : by.id, row);
}

/**
 * The mark of a row as it stands. Whoever changes a row's target, creator or
 * space writes it with their change, so an empty mark is never read from what
 * they left (`conn`: their transaction). `next`: the target they write; when
 * it is the same, an empty mark stays empty.
 */
export async function standingMark(
  conn: MarkConn,
  row: SharedKeyTarget,
  next?: ToolTarget
): Promise<string | null> {
  if (row.targetVouchedBy) return row.targetVouchedBy;
  if (next && digestOf(next) === digestOf(row)) return null;
  return markOf(await vouchedByUnmarked(conn, row), row);
}

/**
 * The mark after a template was applied again. `written`: the row, locked, as
 * the write left it. Whoever applied it stands behind it only when it says
 * exactly what the template brings, and nothing kept from before; a person's
 * word never replaces one that still holds.
 */
export function markAfterTemplate(
  by: TargetWriter,
  written: SharedKeyTarget & ToolTarget,
  template: ToolTarget
): string | null {
  const { baseUrl, signIn } = addressesOf(template.config);
  return (baseUrl ?? signIn) &&
    digestOf(template) === digestOf(written) &&
    (by.podAdmin || !whoStandsBehind(written))
    ? vouchedByWriter(by, written)
    : written.targetVouchedBy;
}

/**
 * What a person turning a row on stands behind: a pod admin every row given,
 * anybody else the rows that hold a key of their own. `rows` is the row and,
 * for a tool with several ways to connect, its ways, read and locked in `conn`
 * (`conn`: the transaction that writes the marks). `shown`: the digest of what
 * they were shown; when the rows say something else, nothing is turned on.
 * Returns id → mark.
 */
export async function marksOfTurningOn(
  conn: MarkConn,
  userId: string,
  rows: readonly (SharedKeyTarget & {
    id: string;
    credentialRef: string | null;
  })[],
  shown?: string
): Promise<Map<string, string>> {
  if (shown !== undefined && shown !== shownDigest(rows))
    throw new TRPCError({
      code: "CONFLICT",
      message: "Its address changed since you opened this. Look at it again.",
    });
  if ((await podRoleOf(userId, conn)) !== null)
    return new Map(rows.map((r) => [r.id, markOf(VOUCHED_BY_POD, r)]));
  const keyed = rows.flatMap((row) => {
    const secretId =
      whoStandsBehind(row) === VOUCHED_BY_POD
        ? null
        : vaultSecretIdOf(row.credentialRef);
    return secretId ? [{ row, secretId }] : [];
  });
  if (keyed.length === 0) return new Map();
  const own = await conn
    .select({ id: secrets.id })
    .from(secrets)
    .where(
      and(
        inArray(
          secrets.id,
          keyed.map((k) => k.secretId)
        ),
        eq(secrets.userId, userId),
        isNull(secrets.deletedAt)
      )
    );
  const mine = new Set(own.map((s) => s.id));
  return new Map(
    keyed
      .filter((k) => mine.has(k.secretId))
      .map(({ row }) => [row.id, markOf(userId, row)])
  );
}

/**
 * Who stands behind the target of a row written before the column, in the
 * mark's own words, read from everybody who could have set it: its creator
 * and, in a space, its owners and admins. `pod` when they are all pod admins;
 * one person when they are the only one who is not; else `several`. A tool
 * or a server that is off has nobody behind its address.
 */
async function vouchedByUnmarked(
  conn: MarkConn,
  row: SharedKeyTarget
): Promise<string> {
  const [tool] = row.methodOf
    ? await conn
        .select({ approved: tools.approved })
        .from(tools)
        .where(eq(tools.id, row.methodOf))
    : [row];
  if (!tool?.approved) return VOUCHED_BY_SEVERAL;
  const people = new Set<string>();
  if (row.createdBy) people.add(row.createdBy);
  if (row.workspaceId) {
    const managers = await conn
      .select({ userId: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(
        and(
          eq(workspaceMembers.workspaceId, row.workspaceId),
          inArray(workspaceMembers.role, [...SPACE_MANAGE_ROLES])
        )
      );
    for (const m of managers) people.add(m.userId);
    if (people.size === 0) return VOUCHED_BY_SEVERAL;
  }
  let one: string | null = null;
  for (const person of people) {
    if ((await podRoleOf(person, conn)) !== null) continue;
    if (one) return VOUCHED_BY_SEVERAL;
    one = person;
  }
  return one ?? VOUCHED_BY_POD;
}

/** May a shared key owned by `keyOwnerId` go where this row sends it? */
export async function sharedKeyMayGoTo(
  row: SharedKeyTarget,
  keyOwnerId: string
): Promise<boolean> {
  const by = row.targetVouchedBy
    ? whoStandsBehind(row)
    : await vouchedByUnmarked(db, row);
  return by === VOUCHED_BY_POD || by === keyOwnerId;
}

/**
 * Of these tools, the ones in no capability: a tool is turned on from its
 * capability's page, so these have no switch.
 */
export async function toolsInNoCapability(
  toolIds: readonly string[]
): Promise<Set<string>> {
  if (toolIds.length === 0) return new Set();
  const members = await db
    .select({ id: links.fromId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        inArray(links.fromId, [...toolIds]),
        eq(links.toType, "capability"),
        eq(links.linkType, "member_of"),
        liveLinkWhere()
      )
    );
  const held = new Set(members.map((m) => m.id));
  return new Set(toolIds.filter((id) => !held.has(id)));
}

export async function sharedKeyRefusal(
  target: SharedKeyTarget
): Promise<string> {
  const toolId = target.methodOf ?? target.id;
  const next =
    "transport" in target
      ? "Ask a pod admin to check the server's address and turn it on again."
      : toolId && (await toolsInNoCapability([toolId])).has(toolId)
        ? "This tool isn't part of a capability, so it has no switch of its own. In the desktop app, add it to a capability; then a pod admin checks its address and turns it on from that capability's page."
        : "Ask a pod admin to check the address in pod admin and turn the tool on there.";
  return `This uses a shared key, and a shared key goes only to an address its owner or a pod admin set. Nothing was sent. ${next}`;
}

export function sharedKeyNeedsAddress(): string {
  return "This uses a shared key, and a shared key goes only to the address set on its tool. This tool has none, so nothing was sent. Ask a pod admin to set its address (config.baseUrl).";
}

/**
 * Which of `refs` may `by` put on a tool: their own keys, a key they hold a
 * grant for, or any when they are a pod admin. Throws FORBIDDEN, saying who
 * can (`refusal`: the words of the door that asks). A ref to a key that is not
 * there is left to the call, which says so.
 */
export async function assertMayPutKeysOnTool(args: {
  userId: string;
  by: TargetWriter;
  refs: readonly (string | null | undefined)[];
  workspaceId: string | null;
  refusal?: string;
}): Promise<void> {
  if (args.by.podAdmin) return;
  const ids = [
    ...new Set(
      args.refs.flatMap((ref) => (ref ? (vaultSecretIdOf(ref) ?? []) : []))
    ),
  ];
  if (ids.length === 0) return;
  const keys = await db
    .select({
      id: secrets.id,
      userId: secrets.userId,
      isPodWide: secrets.isPodWide,
    })
    .from(secrets)
    .where(and(inArray(secrets.id, ids), isNull(secrets.deletedAt)));
  for (const key of keys) {
    if (key.userId === args.userId) continue;
    if (key.isPodWide) {
      // An agent of a pod admin asks for its person: the call itself waits
      // until a pod admin turns the tool on.
      if (args.by.id !== args.userId && (await isPodAdmin(args.userId)))
        continue;
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          args.refusal ??
          "This is a shared key. Only its owner or a pod admin can put it on a tool. Ask one of them to add the tool, or use a key of your own.",
      });
    }
    const grant = await findRedeemableGrant("secret", key.id, {
      agentUserId: args.by.id,
      workspaceId: args.workspaceId,
    });
    if (!grant.ok) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message:
          args.refusal ??
          "This key belongs to somebody else. Only its owner or a pod admin can put it on a tool. Ask its owner to share it with you, or use a key of your own.",
      });
    }
  }
}
