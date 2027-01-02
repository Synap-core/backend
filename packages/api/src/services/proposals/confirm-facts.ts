/**
 * CONFIRM FACTS: what the short confirm window says of ONE waiting request
 * and only the pod can read (`ProposalConfirm`, `@synap-core/types`). Read by
 * `proposals.get`, after its own access checks, for the person who may decide.
 *
 *  - Two kinds of request have some: one message or email to send, and the
 *    deletion of one record or document. Any other has none, with no read.
 *  - Every read is the viewer's own: their apps, their accounts, the
 *    conversations and records they may read.
 *  - A part the pod does not know for certain is ABSENT. A failed read is
 *    logged and leaves its part absent too: the window then shows the whole
 *    request, which says what it has.
 */

import {
  db,
  and,
  apps,
  channels,
  ChannelType,
  documents,
  drizzleSql,
  entities,
  eq,
  exists,
  inArray,
  isNull,
  links,
  messages,
  or,
  proposals,
  secrets,
  liveLinkWhere,
  skills,
  tools,
  userVisibleWhere,
} from "@synap/database";
import { createLogger } from "@synap-core/core";
import { LIBRARY_LIMITS } from "@synap-core/types/imports";
import {
  isLikelyUUID,
  readMailRecipients,
  type ProposalConfirm,
  type ProposalConfirmApp,
  type ProposalConfirmRestore,
  type ProposalConfirmSend,
} from "@synap-core/types/proposals";
import { AccessContext, scopedDb } from "../../access/index.js";
import { resolveBroker } from "../../connectors/index.js";
import { readReviewedKeys } from "../../connectors/reviewed-keys.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { unreleasedDocumentWhere } from "../document-delete/purge-deleted-documents.js";
import { deletesItsTarget } from "./deletion-target.js";
import { EXTERNAL_SEND_PROPOSAL_TYPE } from "./outbound.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "./proposal-class.js";

const logger = createLogger({ module: "proposals/confirm-facts" });

/** The stored row's columns read here. */
export interface ConfirmRow {
  id: string;
  status: string;
  proposalType: string;
  targetType: string;
  targetId: string;
  workspaceId: string | null;
  appId: string | null;
  subjectUserId: string | null;
  proposedByUserId: string | null;
  createdBy: string | null;
  data: unknown;
}

/** The window waits this long for the broker, then the account is not known. */
export const ACCOUNT_READ_MAX_MS = 2_000;

/**
 * The tools whose conversations hold one other person and take the text as it
 * is. A mail thread is not one: the pod adds its subject when it sends.
 */
const ONE_TO_ONE_TOOLS: ReadonlySet<string> = new Set([
  "linkedin",
  "whatsapp",
  "instagram",
  "messenger",
  "telegram",
]);

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/** One part's read: a failure is logged and leaves the part unknown. */
async function part<T>(
  name: string,
  proposalId: string,
  read: Promise<T | null>
): Promise<T | null> {
  try {
    return await read;
  } catch (err) {
    logger.warn(
      { err, proposalId, part: name },
      "confirm window: could not read this part; the whole request is shown"
    );
    return null;
  }
}

/** The facts of one waiting send or deletion, or undefined for any other. */
export async function readConfirmFacts(
  row: ConfirmRow,
  userId: string
): Promise<ProposalConfirm | undefined> {
  if (row.status !== "pending") return undefined;
  const sends =
    row.proposalType === EXTERNAL_SEND_PROPOSAL_TYPE ||
    row.proposalType === CAPABILITY_RUN_PROPOSAL_TYPE;
  const deletes =
    row.proposalType === "delete" &&
    (row.targetType === "entity" || row.targetType === "document");
  if ((!sends && !deletes) || !row.appId) return undefined;
  const [app, send, restore] = await Promise.all([
    part("app", row.id, readApp(row.appId, userId)),
    part(
      "send",
      row.id,
      row.proposalType === EXTERNAL_SEND_PROPOSAL_TYPE
        ? readChat(row, userId)
        : row.proposalType === CAPABILITY_RUN_PROPOSAL_TYPE
          ? readEmail(row, userId)
          : Promise.resolve(null)
    ),
    part("restore", row.id, deletes ? readRestore(row) : Promise.resolve(null)),
  ]);
  return {
    ...(app ? { app } : {}),
    ...(send ? { send } : {}),
    ...(restore ? { restore } : {}),
  };
}

/** The viewer's own connected app, by its name. */
async function readApp(
  appId: string,
  userId: string
): Promise<ProposalConfirmApp | null> {
  const [app] = await db
    .select({
      name: apps.name,
      publicId: apps.publicId,
      oauthClientId: apps.oauthClientId,
    })
    .from(apps)
    .where(
      and(
        eq(apps.publicId, appId),
        eq(apps.ownerUserId, userId),
        isNull(apps.revokedAt),
        isNull(apps.removedAt)
      )
    )
    .limit(1);
  const name = str(app?.name);
  return app && name
    ? { name, clientId: app.oauthClientId ?? app.publicId }
    : null;
}

/** The person a request was made for. An account is only ever their own. */
function askedFor(row: ConfirmRow): string | null {
  return row.subjectUserId ?? row.proposedByUserId ?? row.createdBy;
}

// ── A deletion ──────────────────────────────────────────────────────────────

/**
 * A record stays restorable until somebody deletes it for good; a document is
 * removed `deleteUndoDays` after its deletion, unless it has a release; a
 * Library item loses its stored text, page and copies after the same time.
 */
async function readRestore(
  row: ConfirmRow
): Promise<ProposalConfirmRestore | null> {
  if (!deletesItsTarget(row) || !isLikelyUUID(row.targetId)) return null;
  if (row.targetType === "entity") return { days: null };
  const [doc] = await db
    .select({
      ends: drizzleSql<boolean>`(${unreleasedDocumentWhere()} OR coalesce(${documents.metadata} ? 'importItem', false))`,
    })
    .from(documents)
    .where(and(eq(documents.id, row.targetId), isNull(documents.deletedAt)))
    .limit(1);
  if (!doc) return null;
  return { days: doc.ends ? LIBRARY_LIMITS.deleteUndoDays : null };
}

// ── A message in a conversation ─────────────────────────────────────────────

/** `33612345678@s.whatsapp.net` as a phone number. */
function phoneOf(provider: string, participant: string): string | null {
  if (provider !== "whatsapp") return null;
  const digits = /^\+?(\d{6,15})(?:@s\.whatsapp\.net)?$/.exec(participant)?.[1];
  return digits ? `+${digits}` : null;
}

async function readChat(
  row: ConfirmRow,
  userId: string
): Promise<ProposalConfirmSend | null> {
  const data = bag(row.data);
  const channelId = str(data.channelId);
  // The send goes to the row's target; a request naming another is not read.
  if (!channelId || channelId !== row.targetId || !isLikelyUUID(channelId))
    return null;
  const access = scopedDb(AccessContext.operator({ userId }));
  const [channel] = await db
    .select({
      ownerId: channels.userId,
      provider: channels.externalSource,
      contextType: channels.contextObjectType,
      contextId: channels.contextObjectId,
      participant: drizzleSql<
        string | null
      >`${channels.metadata} ->> 'participantExternalId'`,
    })
    .from(channels)
    .where(
      and(
        eq(channels.id, channelId),
        eq(channels.channelType, ChannelType.EXTERNAL),
        eq(channels.status, "active"),
        access.predicate(channels)
      )
    )
    .limit(1);
  const provider = channel?.provider?.toLowerCase() ?? null;
  const participant = str(channel?.participant);
  if (
    !channel ||
    !provider ||
    !ONE_TO_ONE_TOOLS.has(provider) ||
    channel.ownerId !== userId ||
    channel.contextType !== "entity" ||
    !channel.contextId ||
    channel.contextId !== str(data.entityId) ||
    !participant
  )
    return null;
  const known = await sentTo({
    userId,
    participants: [participant.toLowerCase()],
    provider,
  });
  return {
    via: "conversation",
    recipientId: channel.contextId,
    phone: phoneOf(provider, participant),
    first: known.size === 0,
  };
}

/** Which of these participants the pod holds a message from this person to. */
async function sentTo(to: {
  userId: string;
  /** Lower case. */
  participants: readonly string[];
  /** Absent: whichever tool it went through. */
  provider?: string;
}): Promise<Set<string>> {
  const participant = drizzleSql<string>`lower(${channels.metadata} ->> 'participantExternalId')`;
  const rows = await db
    .selectDistinct({ participant })
    .from(channels)
    .where(
      and(
        eq(channels.userId, to.userId),
        eq(channels.channelType, ChannelType.EXTERNAL),
        to.provider
          ? drizzleSql`lower(${channels.externalSource}) = ${to.provider}`
          : undefined,
        inArray(participant, [...to.participants]),
        exists(
          db
            .select({ one: drizzleSql`1` })
            .from(messages)
            .where(
              and(
                eq(messages.channelId, channels.id),
                eq(messages.direction, "outbound")
              )
            )
        )
      )
    );
  return new Set(rows.map((r) => r.participant));
}

// ── An email through a connected tool ───────────────────────────────────────

/**
 * Which parameter carries what, from the verb's own map of the one "send a
 * message" input. Exactly an email address, a subject and a text: a map with
 * anything else is not read.
 */
export function emailFieldsOf(
  inputMap: unknown
): { to: string; subject: string; text: string } | null {
  const map = bag(inputMap);
  if (map.accounts) return null;
  const entries = Object.entries(bag(map.params));
  if (entries.length !== 3) return null;
  const named = (source: string) =>
    entries.find(([, value]) => value === source)?.[0];
  const to = named("$to.email");
  const subject = named("$.subject");
  const text = named("$.text");
  return to && subject && text ? { to, subject, text } : null;
}

async function readEmail(
  row: ConfirmRow,
  userId: string
): Promise<ProposalConfirmSend | null> {
  const data = bag(row.data);
  const skillId = str(data.skillId);
  if (!skillId || !isLikelyUUID(skillId) || askedFor(row) !== userId)
    return null;
  const [skill] = await db
    .select({
      id: skills.id,
      intent: skills.intent,
      inputMap: skills.inputMap,
    })
    .from(skills)
    .where(
      and(
        eq(skills.id, skillId),
        or(
          visibleSkillsWhere(userId, undefined),
          ...(row.workspaceId
            ? [visibleSkillsWhere(userId, row.workspaceId)]
            : [])
        )
      )
    )
    .limit(1);
  if (skill?.intent !== "send_message") return null;
  const fields = emailFieldsOf(skill.inputMap);
  const to = fields
    ? readMailRecipients(bag(data.parameters)[fields.to])
    : null;
  if (!fields || !to) return null;
  const addresses = [...new Set(to.map((r) => r.address.toLowerCase()))];
  const [account, recipientName, known] = await Promise.all([
    readToolAccount(row, skillId, userId),
    addresses.length === 1
      ? readRecipientName(data, addresses[0]!, userId)
      : null,
    emailedBefore({ skillId, field: fields.to, addresses, userId }),
  ]);
  return account
    ? {
        via: "tool",
        fields,
        account,
        recipientName,
        firstTo: addresses.filter((address) => !known.has(address)),
      }
    : null;
}

/** Of these addresses, the ones an approved send or a kept message went to. */
async function emailedBefore(to: {
  skillId: string;
  field: string;
  /** Lower case. */
  addresses: readonly string[];
  userId: string;
}): Promise<Set<string>> {
  // An address line, cut into its bare addresses.
  const line = drizzleSql<
    string[]
  >`regexp_split_to_array(regexp_replace(lower(${proposals.data} -> 'parameters' ->> ${to.field}::text), '\\s', '', 'g'), '[,;<>]')`;
  const wanted = drizzleSql`ARRAY[${drizzleSql.join(
    to.addresses.map((address) => drizzleSql`${address}`),
    drizzleSql`, `
  )}]::text[]`;
  const [approved, held] = await Promise.all([
    db
      .selectDistinct({ line })
      .from(proposals)
      .where(
        and(
          eq(proposals.targetType, "capability"),
          eq(proposals.targetId, to.skillId),
          eq(proposals.proposalType, CAPABILITY_RUN_PROPOSAL_TYPE),
          inArray(proposals.status, ["approved", "auto_approved"]),
          drizzleSql`coalesce(${proposals.subjectUserId}, ${proposals.proposedByUserId}, ${proposals.createdBy}) = ${to.userId}`,
          drizzleSql`${line} && ${wanted}`
        )
      ),
    sentTo({ userId: to.userId, participants: to.addresses }),
  ]);
  return new Set([...held, ...approved.flatMap((row) => row.line)]);
}

/** The record the app named, when the viewer reads it and it has the address. */
async function readRecipientName(
  data: Bag,
  address: string,
  userId: string
): Promise<string | null> {
  const id = str(bag(bag(data.intentRequest).recipient).id);
  if (!id || !isLikelyUUID(id)) return null;
  const access = scopedDb(AccessContext.operator({ userId }));
  const [person] = await db
    .select({
      title: entities.title,
      email: drizzleSql<string | null>`${entities.properties} ->> 'email'`,
    })
    .from(entities)
    .where(
      and(
        eq(entities.id, id),
        isNull(entities.deletedAt),
        access.predicate(entities)
      )
    )
    .limit(1);
  return str(person?.email)?.toLowerCase() === address
    ? str(person?.title)
    : null;
}

/**
 * The name of the account the run would act as: the connection the request
 * names, else the person's ONLY live connection to that service. With several
 * and none named, or a connection whose name was never read, it is not known.
 */
async function readToolAccount(
  row: ConfirmRow,
  skillId: string,
  userId: string
): Promise<string | null> {
  const provider = await readBrokerProvider(row, skillId, userId);
  if (!provider) return null;
  const selector = bag(bag(row.data).connectionSelector);
  if (str(selector.contextObjectId)) return null;
  const named = str(selector.connectionId);
  if (named && !isLikelyUUID(named)) return null;
  const live = await liveConnections(userId, provider);
  if (!live || (!named && live.length !== 1)) return null;
  const rows = await db
    .select({
      hint: secrets.accountHint,
      label: secrets.accountLabel,
    })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        isNull(secrets.deletedAt),
        named ? eq(secrets.id, named) : eq(secrets.accountHint, live[0]!)
      )
    );
  const labels = new Set(
    rows.map((r) => (r.hint && live.includes(r.hint) ? str(r.label) : null))
  );
  return labels.size === 1 ? ([...labels][0] ?? null) : null;
}

/** The ids of the person's live connections to this service, or null. */
async function liveConnections(
  userId: string,
  provider: string
): Promise<string[] | null> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ACCOUNT_READ_MAX_MS);
  });
  const read = (async () => {
    const broker = await resolveBroker("nango");
    if (!broker.ok) return null;
    const listed = await broker.broker.listConnectionsResult(userId);
    return listed.ok
      ? listed.connections
          .filter((c) => c.provider === provider)
          .map((c) => c.connectionId)
      : null;
  })();
  try {
    return await Promise.race([read, late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The service the verb's ONE tool signs in to through the broker: the tool's
 * own sign-in, or the way to connect the request was reviewed with.
 */
async function readBrokerProvider(
  row: ConfirmRow,
  skillId: string,
  userId: string
): Promise<string | null> {
  const columns = {
    id: tools.id,
    credentialRef: tools.credentialRef,
    authBinding: tools.authBinding,
    authMethod: tools.authMethod,
    methodOf: tools.methodOf,
    config: tools.config,
  };
  const required = await db
    .select(columns)
    .from(links)
    // `links.to_id` is text, `tools.id` a uuid.
    .innerJoin(tools, drizzleSql`${tools.id}::text = ${links.toId}`)
    .where(
      and(
        eq(links.fromType, "skill"),
        eq(links.fromId, skillId),
        eq(links.toType, "tool"),
        eq(links.linkType, "requires"),
        liveLinkWhere(),
        userVisibleWhere(tools.workspaceId, userId)
      )
    )
    .limit(2);
  const tool = required.length === 1 ? required[0]! : null;
  if (!tool || tool.methodOf) return null;
  let signsIn = tool;
  if (!tool.credentialRef) {
    const reviewed = readReviewedKeys(row.data)?.[tool.id];
    if (!reviewed?.way || reviewed.key) return null;
    const ways = await db
      .select(columns)
      .from(tools)
      .where(
        and(eq(tools.methodOf, tool.id), eq(tools.authMethod, reviewed.way))
      )
      .limit(2);
    if (ways.length !== 1) return null;
    signsIn = ways[0]!;
  }
  // One the request was reviewed with a key for does not sign in here.
  if (readReviewedKeys(row.data)?.[tool.id]?.key) return null;
  if (!["static", "per_user"].includes(signsIn.authBinding ?? "static"))
    return null;
  const ref = /^nango:\/\/([^/?#]+)$/.exec(signsIn.credentialRef ?? "")?.[1];
  return ref ? (str(bag(signsIn.config).providerConfigKey) ?? ref) : null;
}
