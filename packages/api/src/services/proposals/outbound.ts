/**
 * OUTBOUND — where an action on the outside world lands, for its review
 * (`ProposalReviewModel.outbound`, plan 3.7, design §4.2). The joins only the
 * pod can make, for the two types whose destination is not in the payload:
 *
 *   - a message sent outside (`messaging.external.send`): the service (the
 *     conversation's platform), the account it goes out as (its
 *     `messaging_accounts.displayName`, never the provider's account id), and
 *     the recipient (the person the conversation is bound to, else the
 *     conversation's title);
 *   - a tool run (`capability.run`): the service resolved from the verb's
 *     `providerSpec` (its tool, its base URL) and the tool it requires (its
 *     name, its `credentialRef` scheme), and whether it runs through a
 *     connection.
 *
 * FLOOR. Every read is the viewer's: a conversation, a person and a skill
 * only when the viewer may read them (their tables' rules, the skill read
 * rule), an account only when it is the VIEWER's own (`messaging_accounts`
 * rule: the owner) and the conversation is theirs (a message goes out
 * through its owner's account only, `sendOnChannel`). Outside the floor a
 * part is `null`, never a guess.
 *
 * NO SECRET. Labels, names, a service id and a host only: no account
 * metadata, external id, credential reference or token is selected into the
 * answer (`messaging_accounts.metadata` is never read).
 *
 * BOUNDED. Batched per page: one read per table, only for the rows that need
 * it, and none when no row does (`.claude/rules/read-performance.md`). A
 * failed read throws: never "goes nowhere" for "could not read".
 */

import {
  db,
  channels,
  entities,
  messagingAccounts,
  skills,
  links,
  tools,
  and,
  or,
  eq,
  inArray,
  drizzleSql,
  userVisibleWhere,
} from "@synap/database";
import { isLikelyUUID } from "@synap-core/types/proposals";
import { entityVerbRunTarget } from "@synap-core/types/proposals/capability-run";
import type { ProposalOutbound } from "@synap-core/types/proposals/readings";
import {
  resolveServiceIdFor,
  resolveServiceName,
} from "@synap-core/types/service-marks";
import { AccessContext, scopedDb } from "../../access/index.js";
import { visibleSkillsWhere } from "../skills/visibility.js";
import { literalHost } from "./part-reach.js";
import { CAPABILITY_RUN_PROPOSAL_TYPE } from "./proposal-class.js";

/** The proposal type of a message sent outside the pod. */
export const EXTERNAL_SEND_PROPOSAL_TYPE = "messaging.external.send";

/** The rows the review reads (a stored proposal row fits). */
export interface OutboundRow {
  id: string;
  proposalType: string;
  workspaceId: string | null;
  data: unknown;
}

type Bag = Record<string, unknown>;
const bag = (v: unknown): Bag =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Bag) : {};
const str = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;
const lower = (v: string | null) => (v ? v.toLowerCase() : null);

/**
 * Read, for every message sent outside and every tool run among `rows`,
 * where it lands. Rows of any other type get nothing.
 */
export async function readOutbound(
  rows: readonly OutboundRow[],
  userId: string
): Promise<Map<string, ProposalOutbound>> {
  const sends = rows.filter(
    (row) => row.proposalType === EXTERNAL_SEND_PROPOSAL_TYPE
  );
  const runs = rows.filter(
    (row) => row.proposalType === CAPABILITY_RUN_PROPOSAL_TYPE
  );
  const [sent, ran] = await Promise.all([
    readSends(sends, userId),
    readRuns(runs, userId),
  ]);
  return new Map([...sent, ...ran]);
}

// ── A message sent outside ──────────────────────────────────────────────────

async function readSends(
  rows: readonly OutboundRow[],
  userId: string
): Promise<Map<string, ProposalOutbound>> {
  const out = new Map<string, ProposalOutbound>();
  if (rows.length === 0) return out;
  const access = scopedDb(AccessContext.operator({ userId }));
  const payloads = rows.map((row) => ({ row, data: bag(row.data) }));
  const channelIds = [
    ...new Set(
      payloads.flatMap(({ data }) => {
        const id = str(data.channelId);
        return id && isLikelyUUID(id) ? [id] : [];
      })
    ),
  ];
  const entityIds = [
    ...new Set(
      payloads.flatMap(({ data }) => {
        const id = str(data.entityId);
        return id && isLikelyUUID(id) ? [id] : [];
      })
    ),
  ];

  const [channelRows, entityRows] = await Promise.all([
    channelIds.length === 0
      ? Promise.resolve([])
      : db
          .select({
            id: channels.id,
            title: channels.title,
            ownerId: channels.userId,
            externalSource: channels.externalSource,
            // The one metadata key read: the account the conversation goes
            // out through (`channelMeta(channel).accountId`).
            accountId: drizzleSql<
              string | null
            >`${channels.metadata} ->> 'accountId'`,
          })
          .from(channels)
          .where(
            and(inArray(channels.id, channelIds), access.predicate(channels))
          ),
    entityIds.length === 0
      ? Promise.resolve([])
      : db
          .select({ id: entities.id, title: entities.title })
          .from(entities)
          .where(
            and(inArray(entities.id, entityIds), access.predicate(entities))
          ),
  ]);
  const channelById = new Map(channelRows.map((c) => [c.id, c]));
  const entityById = new Map(entityRows.map((e) => [e.id, e]));

  // Per row: which account it goes out through, when the viewer owns it.
  const asked = payloads.map(({ row, data }) => {
    const channelId = str(data.channelId);
    const channel = channelId ? channelById.get(channelId) : undefined;
    const provider =
      str(channel?.externalSource) ?? str(data.provider) ?? str(data.platform);
    // A conversation goes out through its OWNER's account only; one the
    // viewer cannot read (or that is someone else's) names no account. A
    // send with no conversation goes out through the approver's own account.
    const viewerSends = channelId ? channel?.ownerId === userId : true;
    const wanted = str(data.accountId) ?? str(channel?.accountId);
    return { row, data, channel, provider, viewerSends, wanted };
  });
  const wantedIds = [
    ...new Set(
      asked.flatMap((a) => (a.viewerSends && a.wanted ? [a.wanted] : []))
    ),
  ];
  const providers = [
    ...new Set(
      asked.flatMap((a) =>
        a.viewerSends && !a.wanted && a.provider ? [lower(a.provider)!] : []
      )
    ),
  ];
  const accounts =
    wantedIds.length === 0 && providers.length === 0
      ? []
      : await db
          .select({
            externalId: messagingAccounts.externalId,
            provider: messagingAccounts.provider,
            displayName: messagingAccounts.displayName,
            status: messagingAccounts.status,
          })
          .from(messagingAccounts)
          .where(
            and(
              // The viewer's own accounts: the table's read rule is its owner.
              access.predicate(messagingAccounts),
              or(
                ...(wantedIds.length > 0
                  ? [inArray(messagingAccounts.externalId, wantedIds)]
                  : []),
                ...(providers.length > 0
                  ? [
                      inArray(
                        drizzleSql<string>`lower(${messagingAccounts.provider})`,
                        providers
                      ),
                    ]
                  : [])
              )
            )
          );

  for (const { row, data, channel, provider, viewerSends, wanted } of asked) {
    let account: ProposalOutbound["account"] = null;
    if (viewerSends) {
      // The same choice the send makes (`resolveSendAccount`): the named
      // account, else the one connected account on that tool, never a pick
      // between two.
      const match = wanted
        ? accounts.find((a) => a.externalId === wanted)
        : (() => {
            const connected = accounts.filter(
              (a) =>
                a.status === "connected" &&
                lower(a.provider) === lower(provider)
            );
            return connected.length === 1 ? connected[0] : undefined;
          })();
      if (match) account = { label: str(match.displayName) };
    }
    const entityId = str(data.entityId);
    const person = entityId ? entityById.get(entityId) : undefined;
    const recipient: ProposalOutbound["recipient"] = str(person?.title)
      ? {
          // An email names the address it goes to, not only the person.
          name: str(data.toAddress)
            ? `${str(person!.title)!} <${str(data.toAddress)}>`
            : str(person!.title)!,
          ref: { kind: "entity", id: person!.id },
        }
      : str(channel?.title)
        ? {
            name: str(channel!.title)!,
            ref: { kind: "channel", id: channel!.id },
          }
        : null;
    out.set(row.id, {
      serviceId: resolveServiceIdFor({ provider }),
      name: provider ? resolveServiceName(provider) : null,
      host: null,
      account,
      recipient,
    });
  }
  return out;
}

// ── A tool run ──────────────────────────────────────────────────────────────

async function readRuns(
  rows: readonly OutboundRow[],
  userId: string
): Promise<Map<string, ProposalOutbound>> {
  const out = new Map<string, ProposalOutbound>();
  const runs = rows.flatMap((row) => {
    const data = bag(row.data);
    const skillId = str(data.skillId);
    // A core entity verb on one entity is not a call to the outside world
    // (`readToolRuns` skips it the same way).
    if (!skillId || entityVerbRunTarget(str(data.verbId), bag(data.parameters)))
      return [];
    return [{ row, skillId }];
  });
  if (runs.length === 0) return out;
  const ids = [...new Set(runs.map((r) => r.skillId))];
  const workspaceIds = [
    ...new Set(
      runs.flatMap(({ row }) => (row.workspaceId ? [row.workspaceId] : []))
    ),
  ];
  // The skill read rule of the call itself (`readToolRuns`): a skill the
  // viewer cannot read lends no destination.
  const [found, required] = await Promise.all([
    db
      .select({ id: skills.id, providerSpec: skills.providerSpec })
      .from(skills)
      .where(
        and(
          inArray(skills.id, ids),
          or(
            visibleSkillsWhere(userId, undefined, { includeExpired: true }),
            ...workspaceIds.map((ws) =>
              visibleSkillsWhere(userId, ws, { includeExpired: true })
            )
          )
        )
      ),
    // The tools each skill requires, under the tool read rule
    // (`readRequiredToolNames`): a name and the credential's SCHEME only.
    db
      .select({
        skillId: links.fromId,
        name: tools.name,
        credentialScheme: drizzleSql<
          string | null
        >`split_part(${tools.credentialRef}, '://', 1)`,
        credentialService: drizzleSql<
          string | null
        >`case when ${tools.credentialRef} like 'nango://%' or ${tools.credentialRef} like 'messaging://%' then split_part(${tools.credentialRef}, '://', 2) end`,
      })
      .from(links)
      // `links.to_id` is text, `tools.id` a uuid.
      .innerJoin(tools, drizzleSql`${tools.id}::text = ${links.toId}`)
      .where(
        and(
          eq(links.fromType, "skill"),
          eq(links.toType, "tool"),
          eq(links.linkType, "requires"),
          inArray(links.fromId, ids),
          userVisibleWhere(tools.workspaceId, userId)
        )
      ),
  ]);
  const specById = new Map(found.map((s) => [s.id, s.providerSpec]));
  const toolsBySkill = new Map<string, typeof required>();
  for (const t of required) {
    toolsBySkill.set(t.skillId, [...(toolsBySkill.get(t.skillId) ?? []), t]);
  }
  for (const { row, skillId } of runs) {
    if (!specById.has(skillId)) continue;
    const spec = bag(specById.get(skillId));
    const tool = (toolsBySkill.get(skillId) ?? [])[0];
    const provider = str(spec.tool) ?? str(tool?.name);
    const host = literalHost(spec.baseUrlOverride);
    const serviceId = resolveServiceIdFor({
      provider,
      credentialRef: tool?.credentialService
        ? `${tool.credentialScheme}://${tool.credentialService}`
        : null,
      host,
    });
    out.set(row.id, {
      serviceId,
      name: provider ? resolveServiceName(provider) : null,
      host,
      // A tool on a connection (`nango://`) acts as a connected account,
      // which carries no name of its own.
      account: tool?.credentialScheme === "nango" ? { label: null } : null,
      recipient: null,
    });
  }
  return out;
}
