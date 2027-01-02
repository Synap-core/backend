/**
 * `connectors.setupOffers`: after a person connects a tool, what could be set
 * up FOR them with it: the automations and playbooks that use it.
 *
 *   in_pod_off   already on the pod, not on: an automation or playbook that
 *                calls one of the tool's verbs (or a playbook that requires the
 *                tool's capability key), whose status is draft, paused or off.
 *                One that is already `on` is never offered (`alreadyOn` names it).
 *   installable  from the catalog, not on the pod: a package whose definition
 *                declares a `{kind: capability, relation: require}` dependency
 *                on the tool's capability slug.
 *
 * The subject can also be a SOURCE rather than a tool (`sourceConfigId`: a
 * followed feed or JSON API; `webhookSourceId`: an incoming webhook). Then the
 * offers are what its ARRIVALS trigger, through the same two levels:
 *
 *   in_pod_off   an automation of the caller's whose trigger is an arrival from
 *                this source (a webhook trigger bound to it) or from this kind
 *                of source (an event trigger on the feed family, not excluding
 *                it): `findArrivalUsers`, the sibling of `findProcessUsers`.
 *   installable  a catalog automation that DECLARES its arrival in its tags:
 *                `arrives:feed`, or `arrives:webhook` plus `source:<name>` (a
 *                package can only name a webhook source, never carry its id).
 *                The list rows carry tags, not a body, so the tags are the
 *                whole declaration.
 *
 * Rules held here:
 *   - The in-pod level is ONE derivation with the capability update
 *     (`findProcessUsers`), narrowed to what the caller OWNS (their own rows,
 *     and the rows their agents authored for them), never a teammate's: a
 *     person offers to switch on their own things.
 *   - Only an ACTIVE tool offers anything.
 *   - "Reads only" is the capability gate's own rule (`provableReadVerbs`),
 *     never the catalog's name-based `kind` guess.
 *   - Each level is read on its own: a failed catalog read is `{ ok: false,
 *     reason }`, never an empty list, and never hides the in-pod level.
 *   - Catalog list rows carry no definition (automations and workspace
 *     templates arrive without their body): they cannot be matched, and are
 *     COUNTED in `unmatchable` so "nothing declared" is not read as "nothing
 *     to see".
 */

import { z } from "zod";
import {
  db,
  and,
  eq,
  inArray,
  isNull,
  ne,
  liveLinkWhere,
  drizzleSql,
  skills,
  actorsOfSamePerson,
  isCpRelayCredentialRow,
  userVisibleWhere,
} from "@synap/database";
import {
  automations,
  capabilities,
  links,
  playbooks,
  sourceConfigs,
  sourceSubscriptions,
  tools,
  webhookSubscriptions,
} from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  normalizeServiceId,
  resolveServiceIdFor,
} from "@synap-core/types/service-marks";
import { AccessContext, scopedDb } from "../../access/index.js";
import type { Context } from "../../types/context.js";
import { queryCatalogCache } from "./catalog-cache-query.js";
import {
  findArrivalUsers,
  findProcessUsers,
  type ArrivalSource,
  type ProcessUser,
  type ProcessUserVia,
} from "./process-users.js";
import { READ_ONLY_BUILTIN_VERBS } from "./builtin-verbs.js";
import { readCallSendsBody } from "./capability-drift.js";
import { verbDeclaresReadOnly } from "./execute-capability.js";
import {
  readDeclinedSetupOffers,
  setupOfferKey,
} from "./declined-setup-offers.js";
import { answeringSkillOrder, answeringSkillsWhere } from "./verb-skill.js";
import { sourceNameFor } from "../sources/source-address.js";

const logger = createLogger({ module: "setup-offers" });

const SUBJECT_MESSAGE =
  "Give exactly one of toolId, provider, capabilityId, sourceConfigId or webhookSourceId";

/** The fields that name a subject; typed apart from the schema, whose refine calls countSubjects. */
interface SubjectFields {
  toolId?: string;
  provider?: string;
  capabilityId?: string;
  sourceConfigId?: string;
  webhookSourceId?: string;
}

/** How many subjects an input names; the doors accept exactly one. */
export function countSubjects(v: SubjectFields): number {
  return [
    v.toolId,
    v.provider,
    v.capabilityId,
    v.sourceConfigId,
    v.webhookSourceId,
  ].filter(Boolean).length;
}

/** The subject of a request, as the read takes it (the apply door's input carries more). */
export function subjectOf(v: SetupOffersInput): SetupOffersInput {
  return v.toolId
    ? { toolId: v.toolId }
    : v.capabilityId
      ? { capabilityId: v.capabilityId }
      : v.sourceConfigId
        ? { sourceConfigId: v.sourceConfigId }
        : v.webhookSourceId
          ? { webhookSourceId: v.webhookSourceId }
          : { provider: v.provider! };
}

export const SetupOffersInputSchema = z
  .object({
    toolId: z.string().uuid().optional(),
    provider: z.string().min(1).max(100).optional(),
    /**
     * A package's capability id (what a key package is saved against): its
     * tools are the ones linked `member_of` that capability.
     */
    capabilityId: z.string().uuid().optional(),
    /** A followed feed or JSON API (its `source_configs` row): what its arrivals trigger. */
    sourceConfigId: z.string().uuid().optional(),
    /** An incoming webhook source (its `webhook_subscriptions` row): what its deliveries trigger. */
    webhookSourceId: z.string().uuid().optional(),
  })
  .refine((v) => countSubjects(v) === 1, { message: SUBJECT_MESSAGE });
export type SetupOffersInput = z.infer<typeof SetupOffersInputSchema>;

export type SetupOfferState = "off" | "draft" | "paused";

export interface SetupOffer {
  kind: "automation" | "playbook" | "package";
  /** The row id of an in-pod offer. */
  id?: string;
  /** The catalog slug of an installable offer. */
  slug?: string;
  name: string;
  description: string | null;
  level: "in_pod_off" | "installable";
  /** In-pod offers only: why it is not running. */
  state?: SetupOfferState;
  /** The catalog kind of an installable offer (what the install door takes). */
  catalogKind?: string;
  /**
   * TRUE only when every verb it is known to call is PROVABLY a read by the
   * capability gate's own rule (a builtin in `READ_ONLY_BUILTIN_VERBS`, or a
   * verb whose authored declaration is a read that sends no body of its own),
   * and nothing in it is unclassifiable. False for an unknown verb, a step this
   * reader cannot classify, and every playbook (an agent run: its pod writes
   * are not bounded by its tools list); false for every catalog package (its
   * body is not read here). Never a guess: false is the safe answer.
   */
  readOnly: boolean;
  /** What links it to the tool: a verb it calls, a key it requires, a dependency it declares. */
  why: { type: ProcessUserVia["type"] | "dependency" | "tag"; value: string };
}

/** True only when it calls at least one verb and every one is a provable read. */
export function callsOnlyReads(
  calls: { verbs: string[]; opaque: boolean },
  readVerbs: ReadonlySet<string>
): boolean {
  return (
    !calls.opaque &&
    calls.verbs.length > 0 &&
    calls.verbs.every((v) => readVerbs.has(v))
  );
}

export type SetupOffersLevel<T> =
  { ok: true; offers: T[] } | { ok: false; reason: string };

export interface SetupOffersResult {
  /** Empty for a source: its offers come from its arrivals, not from verbs. */
  tool: { verbs: string[]; capabilityKeys: string[] };
  /** Set when the subject is a source: what kind, and the space it lives in. */
  source?: {
    kind: "feed" | "webhook";
    name: string;
    workspaceId: string | null;
  };
  inPod: SetupOffersLevel<SetupOffer> & {
    alreadyOn?: Array<{
      kind: "automation" | "playbook";
      id: string;
      name: string;
    }>;
  };
  catalog: SetupOffersLevel<SetupOffer> & { unmatchable?: number };
}

const NOT_ON_STATE: Record<string, SetupOfferState> = {
  draft: "draft",
  paused: "paused",
};

interface ToolFacts {
  verbs: string[];
  capabilityKeys: string[];
}

/** What was asked about: a tool, or a source whose arrivals trigger things. */
type Subject =
  | { type: "tool"; tool: ToolFacts }
  | {
      type: "source";
      arrival: ArrivalSource;
      name: string;
      workspaceId: string | null;
    };

/**
 * The source asked for, as the caller sees it: a feed through the access layer
 * (the Sources list's own door), an incoming webhook only when it is the
 * caller's own in a space they can still see. Missing and not visible look alike.
 */
async function resolveSource(
  ctx: Context,
  input: SetupOffersInput
): Promise<Extract<Subject, { type: "source" }> | "not_found"> {
  const access = AccessContext.from(ctx);
  if (input.sourceConfigId) {
    const [row] = await db
      .select({
        id: sourceConfigs.id,
        userId: sourceConfigs.userId,
        name: sourceConfigs.name,
        providerType: sourceConfigs.providerType,
        workspaceId: sourceConfigs.workspaceId,
      })
      .from(sourceConfigs)
      .where(
        and(
          eq(sourceConfigs.id, input.sourceConfigId),
          scopedDb(access).predicate(sourceConfigs)
        )
      )
      .limit(1);
    // The relay credential is not a source (the Sources list leaves it out).
    if (!row || isCpRelayCredentialRow(row)) return "not_found";
    const subs = await db
      .select({
        id: sourceSubscriptions.id,
        feedId: sourceSubscriptions.feedId,
      })
      .from(sourceSubscriptions)
      .where(
        and(
          eq(sourceSubscriptions.sourceConfigId, row.id),
          eq(sourceSubscriptions.userId, access.userId)
        )
      );
    return {
      type: "source",
      arrival: { kind: "feed", subscriptions: subs },
      name: sourceNameFor(row.name, row.userId === access.userId),
      workspaceId: row.workspaceId,
    };
  }
  const [hook] = await db
    .select({
      id: webhookSubscriptions.id,
      name: webhookSubscriptions.name,
      workspaceId: webhookSubscriptions.workspaceId,
    })
    .from(webhookSubscriptions)
    .where(
      and(
        eq(webhookSubscriptions.id, input.webhookSourceId!),
        eq(webhookSubscriptions.direction, "inbound"),
        eq(webhookSubscriptions.userId, access.userId),
        userVisibleWhere(webhookSubscriptions.workspaceId, access.userId)
      )
    )
    .limit(1);
  if (!hook) return "not_found";
  return {
    type: "source",
    arrival: { kind: "webhook", webhookSourceId: hook.id },
    name: hook.name,
    workspaceId: hook.workspaceId,
  };
}

/** The verbs and capability keys of the tool(s) asked for, as the caller sees them. */
async function resolveTool(
  ctx: Context,
  input: SetupOffersInput
): Promise<ToolFacts | "not_found"> {
  const visible = scopedDb(AccessContext.from(ctx)).predicate(tools);
  // A capability's tools: the live `member_of` links that point at it.
  const memberToolIds = input.capabilityId
    ? (
        await db
          .select({ id: links.fromId })
          .from(links)
          .where(
            and(
              eq(links.fromType, "tool"),
              eq(links.toType, "capability"),
              eq(links.linkType, "member_of"),
              liveLinkWhere(),
              eq(links.toId, input.capabilityId)
            )
          )
      ).map((l) => l.id)
    : null;
  const byRow = memberToolIds
    ? memberToolIds.length > 0
      ? and(visible, inArray(tools.id, memberToolIds))
      : null
    : null;
  if (memberToolIds && !byRow) return "not_found";
  const rows = await db
    .select({
      id: tools.id,
      name: tools.name,
      credentialRef: tools.credentialRef,
      verbs: tools.capabilities,
      service: tools.metadata,
      status: tools.status,
    })
    .from(tools)
    .where(
      byRow ??
        (input.toolId ? and(visible, eq(tools.id, input.toolId)) : visible)
    );

  const wanted = normalizeServiceId(input.provider);
  const matched =
    input.toolId || input.capabilityId
      ? rows
      : rows.filter((t) => {
          const service = (t.service as { service?: unknown } | null)?.service;
          const id =
            normalizeServiceId(typeof service === "string" ? service : null) ??
            resolveServiceIdFor({
              provider: t.name,
              credentialRef: t.credentialRef ?? null,
            });
          return wanted
            ? id === wanted
            : t.name.toLowerCase() === input.provider!.toLowerCase();
        });
  if ((input.toolId || input.capabilityId) && matched.length === 0)
    return "not_found";

  // Only an active tool switches anything on: an inactive or errored one
  // offers nothing (and is not "not found": the caller can see it).
  const live = matched.filter((t) => t.status === "active");
  if (live.length === 0) return { verbs: [], capabilityKeys: [] };
  const verbs = live.flatMap((t) =>
    (t.verbs ?? []).map((v) => v.id).filter((id): id is string => !!id)
  );
  // The capability keys: the template key of every container a matched tool is a
  // live member of, plus (by provider) the service id itself.
  const toolIds = live.map((t) => t.id);
  const keys = new Set<string>(wanted ? [wanted] : []);
  if (toolIds.length > 0) {
    const containers = await db
      .select({ key: capabilities.metadata })
      .from(links)
      // `links.to_id` is text, `capabilities.id` a uuid: compare as text.
      .innerJoin(
        capabilities,
        eq(drizzleSql`${capabilities.id}::text`, links.toId)
      )
      .where(
        and(
          eq(links.fromType, "tool"),
          eq(links.toType, "capability"),
          eq(links.linkType, "member_of"),
          liveLinkWhere(),
          inArray(links.fromId, toolIds)
        )
      );
    for (const c of containers) {
      const key = (c.key as { templateKey?: unknown } | null)?.templateKey;
      if (typeof key === "string" && key) keys.add(key);
    }
  }
  return { verbs: [...new Set(verbs)], capabilityKeys: [...keys] };
}

/**
 * Which of `verbIds` are PROVABLY reads, by the capability gate's own rule
 * (`executeCapability`'s `readOnly`): a builtin in `READ_ONLY_BUILTIN_VERBS`, or
 * a verb whose backing skill AUTHORED `metadata.readOnly` and whose call sends
 * no body of its own (`verbDeclaresReadOnly && !readCallSendsBody`). The skill
 * is resolved as the gate resolves it (`answeringSkillsWhere`, approved first
 * then newest). NOT `tools.capabilities[].kind`: that is a guess over the verb's
 * name and description, which the gate refuses. A verb with no answering skill
 * is not a provable read. A failed read throws (never "no reads").
 */
async function provableReadVerbs(
  userId: string,
  verbIds: string[]
): Promise<Set<string>> {
  const ids = [...new Set(verbIds)];
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({
      name: skills.name,
      kind: skills.kind,
      providerSpec: skills.providerSpec,
      metadata: skills.metadata,
    })
    .from(skills)
    .where(and(answeringSkillsWhere(userId, null), inArray(skills.name, ids)))
    .orderBy(...answeringSkillOrder());
  const reads = new Set<string>();
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.name)) continue; // the first answering skill is the one that runs
    seen.add(r.name);
    if (
      (r.kind === "builtin" && READ_ONLY_BUILTIN_VERBS.has(r.name)) ||
      (verbDeclaresReadOnly(r) && !readCallSendsBody(r))
    )
      reads.add(r.name);
  }
  return reads;
}

async function readInPod(
  ctx: Context,
  subject: Subject
): Promise<{
  offers: SetupOffer[];
  alreadyOn: NonNullable<SetupOffersResult["inPod"]["alreadyOn"]>;
}> {
  const access = AccessContext.from(ctx);
  // OWNED, not merely visible: the caller's own rows, and the rows their agents
  // authored for them (`createdBy` is the owner person, or an agent they own).
  const mine = await actorsOfSamePerson(db, access.userId);
  const floor = {
    automations: and(
      scopedDb(access).predicate(automations),
      inArray(automations.createdBy, mine)
    ),
    playbooks: and(
      scopedDb(access).predicate(playbooks),
      inArray(playbooks.createdBy, mine)
    ),
  };
  // ONE tail below for both subjects: only WHO uses the subject differs.
  const users: ProcessUser[] =
    subject.type === "tool"
      ? await findProcessUsers({
          verbs: subject.tool.verbs,
          capabilityKeys: subject.tool.capabilityKeys,
          floor,
        })
      : await findArrivalUsers({ source: subject.arrival, floor });
  // A pod-wide playbook is system-managed: `playbooks.update` refuses it for
  // everyone (`assertWorkspaceWrite`, no owner given), so it could never be
  // switched on from here. It is not offered (offering it would always fail).
  const playbookIds = users
    .filter((u) => u.kind === "playbook" && u.status !== "active")
    .map((u) => u.id);
  const podWide = new Set(
    playbookIds.length === 0
      ? []
      : (
          await db
            .select({ id: playbooks.id })
            .from(playbooks)
            .where(
              and(
                inArray(playbooks.id, playbookIds),
                isNull(playbooks.workspaceId)
              )
            )
        ).map((r) => r.id)
  );
  const readVerbs = await provableReadVerbs(
    access.userId,
    users.flatMap((u) => (u.calls.opaque ? [] : u.calls.verbs))
  );
  const offers: SetupOffer[] = [];
  const alreadyOn: NonNullable<SetupOffersResult["inPod"]["alreadyOn"]> = [];
  for (const u of users) {
    if (u.status === "active") {
      alreadyOn.push({ kind: u.kind, id: u.id, name: u.name });
      continue;
    }
    if (u.kind === "playbook" && podWide.has(u.id)) continue;
    offers.push({
      kind: u.kind,
      id: u.id,
      name: u.name,
      description: u.description,
      level: "in_pod_off",
      state: NOT_ON_STATE[u.status] ?? "off",
      readOnly: callsOnlyReads(u.calls, readVerbs),
      why: u.via[0]!,
    });
  }
  return { offers, alreadyOn };
}

/** The tags a catalog automation declares its arrival with (see the file header). */
export const ARRIVES_FEED_TAG = "arrives:feed";
export const ARRIVES_WEBHOOK_TAG = "arrives:webhook";
export const SOURCE_TAG_PREFIX = "source:";

/**
 * The tag a catalog row must carry to be offered for a source, or null when it
 * declares no arrival for it. A feed: any package tagged `arrives:feed`. A
 * webhook: tagged `arrives:webhook` AND `source:<this source's name>`, because
 * the install binds the automation to the source BY NAME.
 */
function declaresArrivalFor(
  tags: readonly string[] | null,
  subject: Extract<Subject, { type: "source" }>
): string | null {
  const have = new Set((tags ?? []).map((t) => t.trim().toLowerCase()));
  if (subject.arrival.kind === "feed")
    return have.has(ARRIVES_FEED_TAG) ? ARRIVES_FEED_TAG : null;
  const named = `${SOURCE_TAG_PREFIX}${subject.name.trim().toLowerCase()}`;
  return have.has(ARRIVES_WEBHOOK_TAG) && have.has(named) ? named : null;
}

async function readCatalog(
  ctx: Context,
  subject: Subject
): Promise<{ offers: SetupOffer[]; unmatchable: number }> {
  const slugs = new Set(
    subject.type === "tool" ? subject.tool.capabilityKeys : []
  );
  const rows = (await queryCatalogCache()).filter((r) =>
    subject.type === "tool" ? r.kind !== "capability" : r.kind === "automation"
  );

  // Not already on the pod: matched by name, the signal the catalog views use.
  const access = AccessContext.from(ctx);
  const [haveAutos, havePlaybooks] = await Promise.all([
    db
      .select({ name: automations.name })
      .from(automations)
      .where(
        and(
          scopedDb(access).predicate(automations),
          ne(automations.status, "archived")
        )
      ),
    db
      .select({ name: playbooks.name })
      .from(playbooks)
      .where(
        and(
          scopedDb(access).predicate(playbooks),
          ne(playbooks.status, "archived")
        )
      ),
  ]);
  const have = new Set(
    [...haveAutos, ...havePlaybooks].map((r) => r.name.toLowerCase())
  );

  let unmatchable = 0;
  const offers: SetupOffer[] = [];
  for (const row of rows) {
    if (subject.type === "source") {
      const tag = declaresArrivalFor(row.tags, subject);
      if (!tag || have.has(row.name.toLowerCase())) continue;
      offers.push({
        kind: "automation",
        slug: row.slug,
        name: row.name,
        description: row.description,
        level: "installable",
        catalogKind: row.kind,
        readOnly: false,
        why: { type: "tag", value: tag },
      });
      continue;
    }
    if (!row.definition) {
      unmatchable += 1;
      continue;
    }
    const deps = (row.definition as { dependencies?: unknown }).dependencies;
    const hit = (Array.isArray(deps) ? deps : []).find(
      (d): d is { slug: string } =>
        !!d &&
        typeof d === "object" &&
        (d as { kind?: unknown }).kind === "capability" &&
        ((d as { relation?: unknown }).relation ?? "require") === "require" &&
        slugs.has((d as { slug?: unknown }).slug as string)
    );
    if (!hit || have.has(row.name.toLowerCase())) continue;
    offers.push({
      kind: row.kind === "automation" ? "automation" : "package",
      slug: row.slug,
      name: row.name,
      description: row.description,
      level: "installable",
      catalogKind: row.kind,
      readOnly: false,
      why: { type: "dependency", value: hit.slug },
    });
  }
  return { offers, unmatchable };
}

export async function listSetupOffers(
  ctx: Context,
  input: SetupOffersInput
): Promise<SetupOffersResult | "not_found"> {
  let subject: Subject;
  if (input.sourceConfigId || input.webhookSourceId) {
    const source = await resolveSource(ctx, input);
    if (source === "not_found") return "not_found";
    subject = source;
  } else {
    const tool = await resolveTool(ctx, input);
    if (tool === "not_found") return "not_found";
    subject = { type: "tool", tool };
  }

  // What the person answered "Not now" to stays quiet (decision 6fa8eb11).
  // Read once, awaited by each level: a failed read fails the level (with its
  // retry), never shows the declined offers again as if nothing was declined.
  const declined = ctx.userId
    ? readDeclinedSetupOffers({ userId: ctx.userId })
    : Promise.resolve(new Set<string>());
  const notDeclined = <T extends { offers: SetupOffer[] }>(
    r: T,
    keys: ReadonlySet<string>
  ): T => ({
    ...r,
    offers: r.offers.filter((o) => !keys.has(setupOfferKey(o))),
  });
  const [inPod, catalog] = await Promise.all([
    Promise.all([readInPod(ctx, subject), declined]).then(
      ([r, keys]): SetupOffersResult["inPod"] => ({
        ok: true,
        ...notDeclined(r, keys),
      }),
      (err): SetupOffersResult["inPod"] => {
        logger.warn({ err }, "setup offers: in-pod read failed");
        return {
          ok: false,
          reason: "The pod's automations and playbooks could not be read.",
        };
      }
    ),
    Promise.all([readCatalog(ctx, subject), declined]).then(
      ([r, keys]): SetupOffersResult["catalog"] => ({
        ok: true,
        ...notDeclined(r, keys),
      }),
      (err): SetupOffersResult["catalog"] => {
        logger.warn({ err }, "setup offers: catalog read failed");
        return { ok: false, reason: "The catalog could not be read." };
      }
    ),
  ]);
  return {
    tool:
      subject.type === "tool"
        ? {
            verbs: subject.tool.verbs,
            capabilityKeys: subject.tool.capabilityKeys,
          }
        : { verbs: [], capabilityKeys: [] },
    ...(subject.type === "source"
      ? {
          source: {
            kind: subject.arrival.kind,
            name: subject.name,
            workspaceId: subject.workspaceId,
          },
        }
      : {}),
    inPod,
    catalog,
  };
}
