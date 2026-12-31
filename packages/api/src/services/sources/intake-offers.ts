/**
 * `connectors.intakeOffers`: who can bring ONE intake type in (or, with no
 * intake, ANY of them: the "Add a source" grid), as one list — connected,
 * then installed but not connected, then installable. Each offer names every
 * intake type it brings (`intakes`), so a page can filter the one list, and
 * every record kind (`recordKinds`, from its enabled `record.<kind>` keys). A
 * `record.<kind>` intake asks for the offers that bring that kind only.
 *
 *   installed  the caller's visible capabilities, by `tools[].metadata.sync.kinds`
 *   providers  the broker's declared integrations (`connectors.providers`)
 *   catalog    the pod's catalog copy (`cp_catalog_cache`), capability packages
 *   code host  GitHub, by name (it declares no sync kinds): "code activity",
 *              connected when the code host lists an installation. Read for a
 *              person's session only; a failed read is named as `providers`.
 *
 * Rules held here:
 *   - Each source is read on its own; a failed one is named in `unavailable`
 *     and never reads as an empty list.
 *   - Intake keys are compared as TYPES (`resolveIntakeType`), so an old
 *     `email.thread` declaration is `mail`.
 *   - One service seen in several sources is ONE offer (connected > installed >
 *     installable); it keeps the ids the others know it by.
 *   - A catalog row with no definition declares nothing, so it is not listed.
 *   - An installed package is never offered as installable, even when its
 *     stored tools declare no intake (the catalog's declaration counts).
 */

import { z } from "zod";
import {
  db,
  and,
  or,
  eq,
  inArray,
  isNull,
  drizzleSql,
  liveLinkWhere,
  userVisibleWhere,
} from "@synap/database";
import { capabilities, links, secrets, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  INTAKE_ARRIVALS,
  INTAKE_TYPES,
  declaredRecordKinds,
  recordKindOfIntakeKey,
  resolveIntakeType,
  type IntakeArrival,
  type IntakeTypeKey,
} from "@synap-core/types/capability-intents";
import {
  normalizeServiceId,
  resolveServiceIdFor,
  sourceDisplayName,
} from "@synap-core/types/service-marks";
import { qualifiedPackageId } from "@synap-core/types/marketplace-source";
import { marketConnectWays } from "../capabilities/market-connect.js";
import {
  deriveConnection,
  loadConnState,
} from "../capabilities/capability-catalog.js";
import { capabilityElementOf } from "../capabilities/package-element.js";
import { queryCatalogCache } from "../capabilities/catalog-cache-query.js";
import { listMarketSources } from "../capabilities/market-sources.js";
import {
  listsNow,
  readableBy,
  type CatalogCaller,
} from "../capabilities/market-source-visibility.js";

const logger = createLogger({ module: "intake-offers" });

export const INTAKE_OFFER_SOURCES = [
  "installed",
  "providers",
  "catalog",
] as const;
export type IntakeOfferSource = (typeof INTAKE_OFFER_SOURCES)[number];

/**
 * Best first: the order of the list and of the dedup. `not_offered` = it is
 * installed and connects through the pod's broker, but the broker has no
 * integration for it: a pod admin has to set it up before anyone can connect.
 */
export const INTAKE_OFFER_STATES = [
  "connected",
  "installed",
  "installable",
  "not_offered",
] as const;
export type IntakeOfferState = (typeof INTAKE_OFFER_STATES)[number];

export const IntakeOffersInputSchema = z.object({
  /** Omitted: the offers for every intake type (`intakes` says which each brings). */
  intake: z
    .string()
    .max(100)
    .refine((k) => resolveIntakeType(k) !== undefined, "Unknown intake type")
    .optional(),
});

export interface IntakeOffer {
  /** The service id, else `package:` / `capability:` / `provider:` + id. */
  key: string;
  packageSlug?: string;
  capabilityId?: string;
  providerId?: string;
  name: string;
  state: IntakeOfferState;
  connect: "broker" | "vault" | "none";
  /** Who acts when it cannot be connected yet (`not_offered`). */
  setupBy?: "pod_admin";
  arrival: IntakeArrival;
  /** Every intake type it brings, in the closed list's order. */
  intakes: IntakeTypeKey[];
  /** The profile slugs it brings as records (`record.<kind>` declarations). */
  recordKinds: string[];
  /**
   * The caller's connection (its page), when the broker names it: the
   * REGISTRY row id (`secrets.id`) the `/sources/<id>` page matches, never the
   * broker's own connection id.
   */
  connectionId?: string;
}

export interface IntakeOffersResult {
  /** The type asked for; `null` = every type. */
  intake: IntakeTypeKey | null;
  offers: IntakeOffer[];
  /** Sources whose read failed or was partial: offers may be MISSING. */
  unavailable: IntakeOfferSource[];
}

/** The part of `connectors.providers`' answer this read needs. */
export interface ProvidersAnswer {
  nangoStatus: "ok" | "error";
  providers: Array<{
    id: string;
    connected: boolean;
    connectionId?: string;
    sourceName: string;
    /** `undefined` = unknown (its template could not be read). */
    syncKinds?: Array<{ kind: string }>;
  }>;
}

type SyncKinds = Record<
  string,
  { enabled?: boolean; arrival?: unknown } | undefined
>;

const INTAKE_ORDER: readonly IntakeTypeKey[] = INTAKE_TYPES.map((t) => t.key);

/** The intake types in the closed list's order, each once. */
function inOrder(types: Iterable<IntakeTypeKey>): IntakeTypeKey[] {
  const found = new Set(types);
  return INTAKE_ORDER.filter((k) => found.has(k));
}

/**
 * What a tool's `sync.kinds` declares: every enabled intake type, and how
 * `intake` arrives (the first declared type's way when `intake` is null).
 * `undefined` = it does not declare `intake` (or declares nothing).
 */
function declaredIntakes(
  kinds: unknown,
  intake: IntakeTypeKey | null
):
  | {
      arrival: IntakeArrival;
      intakes: IntakeTypeKey[];
      recordKinds: string[];
    }
  | undefined {
  if (!kinds || typeof kinds !== "object") return undefined;
  const arrivalOf = new Map<IntakeTypeKey, IntakeArrival>();
  const enabled: string[] = [];
  for (const [key, cfg] of Object.entries(kinds as SyncKinds)) {
    const type = resolveIntakeType(key);
    if (!type || cfg?.enabled === false) continue;
    enabled.push(key);
    if (arrivalOf.has(type)) continue;
    arrivalOf.set(
      type,
      INTAKE_ARRIVALS.find((a) => a === cfg?.arrival) ??
        INTAKE_TYPES.find((t) => t.key === type)!.arrival[0]
    );
  }
  const intakes = inOrder(arrivalOf.keys());
  const first = intake ?? intakes[0];
  const arrival = first && arrivalOf.get(first);
  return arrival
    ? { arrival, intakes, recordKinds: declaredRecordKinds(enabled) }
    : undefined;
}

/** The known service a tool is, and the name a person reads. */
function serviceOf(
  tool: { name?: string | null; service?: unknown; credentialRef?: unknown },
  packageName: string
): { serviceId: string | null; name: string } {
  const service = typeof tool.service === "string" ? tool.service : null;
  const provider = tool.name ?? null;
  const credentialRef =
    typeof tool.credentialRef === "string" ? tool.credentialRef : null;
  return {
    serviceId:
      normalizeServiceId(service) ??
      resolveServiceIdFor({ provider, credentialRef }),
    name: sourceDisplayName({
      service,
      provider,
      credentialRef,
      capabilityName: packageName,
    }),
  };
}

/** What the code host says of the caller: is an installation connected. */
export interface CodeHostAnswer {
  connected: boolean;
}

/**
 * GitHub declares no sync kinds (it is not a broker account: the connect
 * step routes it to the verified code-host connection), so neither the
 * broker's providers nor the installed capabilities offer it. It is offered
 * here by name, for the one type it brings (code activity), whether or not
 * the pod has a broker.
 */
function offerOfCodeHost(
  answer: CodeHostAnswer,
  intake: IntakeTypeKey | null
): IntakeOffer[] {
  if (intake && intake !== "code-activity") return [];
  return [
    {
      key: "github",
      providerId: "github",
      name: sourceDisplayName({ provider: "github", capabilityName: "GitHub" }),
      state: answer.connected ? "connected" : "installed",
      connect: "broker",
      arrival: "pull",
      intakes: ["code-activity"],
      recordKinds: [],
    },
  ];
}

const CONNECT_OF = { provider: "broker", vault: "vault" } as const;

interface InstalledRead {
  offers: IntakeOffer[];
  /** Every visible installed package, whether or not its tools declare. */
  packages: Map<string, { capabilityId: string; state: IntakeOfferState }>;
  /** A broker fault: "not connected" could not be told from "connected". */
  brokerFault: boolean;
}

async function readInstalled(
  userId: string,
  intake: IntakeTypeKey | null
): Promise<InstalledRead> {
  const offers: IntakeOffer[] = [];
  const packages: InstalledRead["packages"] = new Map();
  let brokerFault = false;

  const containers = await db
    .select({
      id: capabilities.id,
      name: capabilities.name,
      templateKey: drizzleSql<
        string | null
      >`${capabilities.metadata} ->> 'templateKey'`,
    })
    .from(capabilities)
    .where(userVisibleWhere(capabilities.workspaceId, userId));
  if (containers.length === 0) return { offers, packages, brokerFault };
  const members = await db
    .select({ toolId: links.fromId, capabilityId: links.toId })
    .from(links)
    .where(
      and(
        eq(links.fromType, "tool"),
        eq(links.toType, "capability"),
        eq(links.linkType, "member_of"),
        // Which tools belong to the capability NOW: a retired link is history.
        liveLinkWhere(),
        inArray(
          links.toId,
          containers.map((c) => c.id)
        )
      )
    );
  const toolIds = [...new Set(members.map((m) => m.toolId))];
  const toolRows =
    toolIds.length === 0
      ? []
      : await db
          .select({
            id: tools.id,
            name: tools.name,
            credentialRef: tools.credentialRef,
            methodOf: tools.methodOf,
            service: drizzleSql<string | null>`${tools.metadata} ->> 'service'`,
            kinds: drizzleSql<unknown>`${tools.metadata} #> '{sync,kinds}'`,
            rank: drizzleSql<
              string | null
            >`${tools.metadata} #>> '{authMethod,rank}'`,
          })
          .from(tools)
          .where(
            or(inArray(tools.id, toolIds), inArray(tools.methodOf, toolIds))
          );
  const byId = new Map(toolRows.map((t) => [t.id, t]));
  /** A tool's credential refs: its own, else its ways to connect by rank. */
  const refsOf = (toolId: string): string[] => {
    const methods = toolRows
      .filter((t) => t.methodOf === toolId)
      .sort((a, b) => Number(a.rank ?? 1e9) - Number(b.rank ?? 1e9));
    return [byId.get(toolId), ...methods].flatMap((t) =>
      t?.credentialRef ? [t.credentialRef] : []
    );
  };
  const conn = await loadConnState(
    userId,
    toolRows.flatMap((t) => {
      const m = /^vault:\/\/(.+)$/.exec(t.credentialRef ?? "");
      return m ? [m[1]!] : [];
    })
  );
  const stateOf = (refs: string[]): Pick<IntakeOffer, "state" | "connect"> => {
    const c = deriveConnection(refs, false, conn);
    if (c.kind === "provider" && conn.providerConnFault) brokerFault = true;
    return {
      state: c.state === "connected" ? "connected" : "installed",
      connect:
        c.required && (c.kind === "provider" || c.kind === "vault")
          ? CONNECT_OF[c.kind]
          : ("none" as const),
    };
  };

  for (const c of containers) {
    const own = members
      .filter((m) => m.capabilityId === c.id)
      .map((m) => m.toolId);
    for (const toolId of own) {
      const tool = byId.get(toolId);
      const declared = tool && declaredIntakes(tool.kinds, intake);
      if (!tool || !declared) continue;
      const refs = refsOf(toolId);
      const { serviceId, name } = serviceOf(
        { ...tool, credentialRef: refs[0] },
        c.name
      );
      offers.push({
        key:
          serviceId ??
          (c.templateKey ? `package:${c.templateKey}` : `capability:${c.id}`),
        ...(c.templateKey ? { packageSlug: c.templateKey } : {}),
        capabilityId: c.id,
        name,
        ...stateOf(refs),
        arrival: declared.arrival,
        intakes: declared.intakes,
        recordKinds: declared.recordKinds,
      });
    }
    if (c.templateKey && packages.get(c.templateKey)?.state !== "connected") {
      packages.set(c.templateKey, {
        capabilityId: c.id,
        state: stateOf(own.flatMap(refsOf)).state,
      });
    }
  }
  return { offers, packages, brokerFault };
}

function offersOfProviders(
  answer: ProvidersAnswer,
  intake: IntakeTypeKey | null
): IntakeOffer[] {
  return answer.providers.flatMap((p): IntakeOffer[] => {
    const intakes = inOrder(
      (p.syncKinds ?? []).flatMap((k) => {
        const type = resolveIntakeType(k.kind);
        return type ? [type] : [];
      })
    );
    if (intake ? !intakes.includes(intake) : intakes.length === 0) return [];
    return [
      {
        key: resolveServiceIdFor({ provider: p.id }) ?? `provider:${p.id}`,
        providerId: p.id,
        ...(p.connected && p.connectionId
          ? { connectionId: p.connectionId }
          : {}),
        intakes,
        recordKinds: declaredRecordKinds(
          (p.syncKinds ?? []).map((k) => k.kind)
        ),
        name: p.sourceName,
        // Offered by the pod's broker: one connect away, nothing to install.
        state: p.connected ? "connected" : "installed",
        connect: "broker",
        arrival: "pull",
      },
    ];
  });
}

/**
 * The broker names a connection by ITS id (the registry row's `accountHint`);
 * a source page opens by the registry row id. Offers keep the second.
 * A broker id with no row of the caller's own drops the id (the offer then
 * opens the Sources list): never another person's row.
 */
async function registryIdsOf(
  userId: string,
  brokerIds: string[]
): Promise<Map<string, string>> {
  if (brokerIds.length === 0) return new Map();
  const rows = await db
    .select({ id: secrets.id, hint: secrets.accountHint })
    .from(secrets)
    .where(
      and(
        eq(secrets.userId, userId),
        inArray(secrets.accountHint, brokerIds),
        isNull(secrets.deletedAt)
      )
    );
  return new Map(
    rows.flatMap((r) => (r.hint ? [[r.hint, r.id] as const] : []))
  );
}

async function readCatalog(
  caller: CatalogCaller,
  intake: IntakeTypeKey | null
): Promise<IntakeOffer[]> {
  const views = (await listMarketSources()).filter(
    (v) => readableBy(caller, v) && listsNow(v)
  );
  if (views.length === 0) return [];
  const byKey = new Map(views.map((v) => [v.source.cacheKey, v.source]));
  const rows = await queryCatalogCache({
    kind: "capability",
    sources: [...byKey.keys()],
  });
  return rows.flatMap((row): IntakeOffer[] => {
    if (!row.definition) return [];
    const element = capabilityElementOf(row.definition) as {
      tools?: Array<{
        name?: string;
        credentialRef?: string;
        metadata?: { service?: unknown; sync?: { kinds?: unknown } } | null;
      }>;
    };
    const source = byKey.get(row.source)!;
    const packageSlug = source.official
      ? row.slug
      : qualifiedPackageId(source.id, row.slug);
    const way = marketConnectWays(row.definition)[0];
    return (element.tools ?? []).flatMap((tool): IntakeOffer[] => {
      const declared = declaredIntakes(tool.metadata?.sync?.kinds, intake);
      if (!declared) return [];
      const { serviceId, name } = serviceOf(
        {
          name: tool.name,
          service: tool.metadata?.service,
          credentialRef: tool.credentialRef,
        },
        row.name
      );
      return [
        {
          key: serviceId ?? `package:${packageSlug}`,
          packageSlug,
          name,
          state: "installable",
          connect: way ? CONNECT_OF[way.kind] : "none",
          arrival: declared.arrival,
          intakes: declared.intakes,
          recordKinds: declared.recordKinds,
        },
      ];
    });
  });
}

/**
 * An installed offer that connects through the broker, when the broker's
 * integrations (a read that SUCCEEDED) do not hold its service: it cannot be
 * connected until a pod admin sets it up, so it is `not_offered`, not a
 * Connect that fails. The offers from the broker's own list are never marked.
 */
function markNotOffered(
  offers: IntakeOffer[],
  answer: ProvidersAnswer | null
): IntakeOffer[] {
  if (!answer || answer.nangoStatus === "error") return offers;
  const held = new Set(
    answer.providers.flatMap((p) => [p.id, normalizeServiceId(p.id)])
  );
  return offers.map((o) => {
    if (o.state !== "installed" || o.connect !== "broker") return o;
    const service = normalizeServiceId(o.key) ?? o.key;
    return held.has(o.key) || held.has(service)
      ? o
      : { ...o, state: "not_offered", setupBy: "pod_admin" };
  });
}

const rankOf = (s: IntakeOfferState) => INTAKE_OFFER_STATES.indexOf(s);

/** One offer per service or package, best state first, then by name. */
function dedupe(offers: IntakeOffer[]): IntakeOffer[] {
  const out: IntakeOffer[] = [];
  const best = [...offers].sort((a, b) => rankOf(a.state) - rankOf(b.state));
  for (const offer of best) {
    const kept = out.find(
      (o) =>
        o.key === offer.key ||
        (!!o.packageSlug && o.packageSlug === offer.packageSlug)
    );
    if (!kept) {
      out.push({ ...offer });
      continue;
    }
    kept.packageSlug ??= offer.packageSlug;
    kept.capabilityId ??= offer.capabilityId;
    kept.providerId ??= offer.providerId;
    kept.connectionId ??= offer.connectionId;
    kept.intakes = inOrder([...kept.intakes, ...offer.intakes]);
    kept.recordKinds = [
      ...new Set([...kept.recordKinds, ...offer.recordKinds]),
    ];
  }
  return out.sort(
    (a, b) => rankOf(a.state) - rankOf(b.state) || a.name.localeCompare(b.name)
  );
}

export async function listIntakeOffers(input: {
  userId: string;
  caller: CatalogCaller;
  /** Omitted: every intake type. `record.<kind>`: that kind's bringers only. */
  intake?: string;
  readProviders: () => Promise<ProvidersAnswer>;
  /**
   * The caller's code-host connection. Omitted (an agent or a key cannot read
   * a person's connection, nor connect one): GitHub is not offered. A pod with
   * no code host configured answers `{connected: false}`; a failed read throws
   * and is named in `unavailable`.
   */
  readCodeHost?: () => Promise<CodeHostAnswer>;
}): Promise<IntakeOffersResult> {
  const intake = input.intake ? resolveIntakeType(input.intake)! : null;
  const recordKind = input.intake
    ? recordKindOfIntakeKey(input.intake)
    : undefined;
  const failed = new Set<IntakeOfferSource>();
  const read = async <T>(
    source: IntakeOfferSource,
    run: () => Promise<T>
  ): Promise<T | null> => {
    try {
      return await run();
    } catch (err) {
      logger.warn({ err, source, intake }, "intake offers source unavailable");
      failed.add(source);
      return null;
    }
  };
  const [installed, providers, catalog, codeHost] = await Promise.all([
    read("installed", () => readInstalled(input.userId, intake)),
    read("providers", input.readProviders),
    read("catalog", () => readCatalog(input.caller, intake)),
    input.readCodeHost
      ? read("providers", input.readCodeHost)
      : Promise.resolve(null),
  ]);
  // A broker fault, or a provider whose sync kinds are unknown, is a partial
  // read: said, never folded into "does not bring this".
  if (
    installed?.brokerFault ||
    providers?.nangoStatus === "error" ||
    providers?.providers.some((p) => p.syncKinds === undefined)
  ) {
    failed.add("providers");
  }
  const fromCatalog = markNotOffered(
    (catalog ?? []).map((offer): IntakeOffer => {
      const here = installed?.packages.get(offer.packageSlug!);
      return here
        ? { ...offer, state: here.state, capabilityId: here.capabilityId }
        : offer;
    }),
    providers
  );
  const offers = dedupe([
    ...markNotOffered(installed?.offers ?? [], providers),
    ...(providers ? offersOfProviders(providers, intake) : []),
    // A failed read still offers GitHub, as not yet connected: `unavailable`
    // says the state could not be told.
    ...(input.readCodeHost
      ? offerOfCodeHost(codeHost ?? { connected: false }, intake)
      : []),
    ...fromCatalog,
  ]).filter((o) => !recordKind || o.recordKinds.includes(recordKind));
  const registry = await read("providers", () =>
    registryIdsOf(
      input.userId,
      offers.flatMap((o) => (o.connectionId ? [o.connectionId] : []))
    )
  );
  return {
    intake,
    offers: offers.map(({ connectionId, ...o }): IntakeOffer => {
      const id = connectionId && registry?.get(connectionId);
      return id ? { ...o, connectionId: id } : o;
    }),
    unavailable: INTAKE_OFFER_SOURCES.filter((s) => failed.has(s)),
  };
}
