/**
 * `connectors.intakeOffers`: who can bring ONE intake type in, as one list —
 * connected, then installed but not connected, then installable.
 *
 *   installed  the caller's visible capabilities, by `tools[].metadata.sync.kinds`
 *   providers  the broker's declared integrations (`connectors.providers`)
 *   catalog    the pod's catalog copy (`cp_catalog_cache`), capability packages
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
  drizzleSql,
  liveLinkWhere,
  userVisibleWhere,
} from "@synap/database";
import { capabilities, links, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import {
  INTAKE_ARRIVALS,
  INTAKE_TYPES,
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

/** Best first: the order of the list and of the dedup. */
export const INTAKE_OFFER_STATES = [
  "connected",
  "installed",
  "installable",
] as const;
export type IntakeOfferState = (typeof INTAKE_OFFER_STATES)[number];

export const IntakeOffersInputSchema = z.object({
  intake: z
    .string()
    .max(100)
    .refine((k) => resolveIntakeType(k) !== undefined, "Unknown intake type"),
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
  arrival: IntakeArrival;
}

export interface IntakeOffersResult {
  intake: IntakeTypeKey;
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
    sourceName: string;
    /** `undefined` = unknown (its template could not be read). */
    syncKinds?: Array<{ kind: string }>;
  }>;
}

type SyncKinds = Record<
  string,
  { enabled?: boolean; arrival?: unknown } | undefined
>;

/** How `intake` arrives per a tool's `sync.kinds`; `undefined` = not declared. */
function declaredArrival(
  kinds: unknown,
  intake: IntakeTypeKey
): IntakeArrival | undefined {
  if (!kinds || typeof kinds !== "object") return undefined;
  for (const [key, cfg] of Object.entries(kinds as SyncKinds)) {
    if (resolveIntakeType(key) !== intake || cfg?.enabled === false) continue;
    return (
      INTAKE_ARRIVALS.find((a) => a === cfg?.arrival) ??
      INTAKE_TYPES.find((t) => t.key === intake)!.arrival[0]
    );
  }
  return undefined;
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
  intake: IntakeTypeKey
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
      const arrival = tool && declaredArrival(tool.kinds, intake);
      if (!tool || !arrival) continue;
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
        arrival,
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
  intake: IntakeTypeKey
): IntakeOffer[] {
  return answer.providers
    .filter((p) =>
      p.syncKinds?.some((k) => resolveIntakeType(k.kind) === intake)
    )
    .map((p) => ({
      key: resolveServiceIdFor({ provider: p.id }) ?? `provider:${p.id}`,
      providerId: p.id,
      name: p.sourceName,
      // Offered by the pod's broker: one connect away, nothing to install.
      state: p.connected ? "connected" : "installed",
      connect: "broker",
      arrival: "pull",
    }));
}

async function readCatalog(
  caller: CatalogCaller,
  intake: IntakeTypeKey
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
      const arrival = declaredArrival(tool.metadata?.sync?.kinds, intake);
      if (!arrival) return [];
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
          arrival,
        },
      ];
    });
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
  }
  return out.sort(
    (a, b) => rankOf(a.state) - rankOf(b.state) || a.name.localeCompare(b.name)
  );
}

export async function listIntakeOffers(input: {
  userId: string;
  caller: CatalogCaller;
  intake: string;
  readProviders: () => Promise<ProvidersAnswer>;
}): Promise<IntakeOffersResult> {
  const intake = resolveIntakeType(input.intake)!;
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
  const [installed, providers, catalog] = await Promise.all([
    read("installed", () => readInstalled(input.userId, intake)),
    read("providers", input.readProviders),
    read("catalog", () => readCatalog(input.caller, intake)),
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
  const fromCatalog = (catalog ?? []).map((offer): IntakeOffer => {
    const here = installed?.packages.get(offer.packageSlug!);
    return here
      ? { ...offer, state: here.state, capabilityId: here.capabilityId }
      : offer;
  });
  return {
    intake,
    offers: dedupe([
      ...(installed?.offers ?? []),
      ...(providers ? offersOfProviders(providers, intake) : []),
      ...fromCatalog,
    ]),
    unavailable: INTAKE_OFFER_SOURCES.filter((s) => failed.has(s)),
  };
}
