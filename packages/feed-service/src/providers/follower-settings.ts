/**
 * A source is sent as its owner set it. Where it goes and with what (address,
 * method, headers, body, credential, relay) is `source_configs.config`, its
 * owner's alone. Whoever follows it says in `source_subscriptions.params` only
 * what they look for: the searches the provider takes
 * (`SourceProviderMeta.followerSearches`), and the subscription's own settings.
 *
 * The ONE reading of `params`: the door refuses what it lists as `ignored`,
 * the executor sends only its `searches`.
 */
import type { SourceProviderMeta } from "./ISourceProvider.js";

/** The subscription's own settings, read by the pod's workers, never sent. */
export const SUBSCRIPTION_SETTINGS = [
  "feedType",
  "scheduleCron",
  "timezone",
  "agentConfig",
  "targetProfileSlug",
  "urlAsWebsite",
] as const;

/** One search of a subscription (`params.derivedQueries`). */
export interface FollowerSearch {
  upstreamType: string;
  config: Record<string, unknown>;
  label?: string;
}

export interface FollowerParams {
  searches: FollowerSearch[];
  /** The names of what is not the follower's to set. Never a value. */
  ignored: string[];
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function readFollowerParams(
  provider: Pick<SourceProviderMeta, "followerSearches">,
  params: unknown,
  /**
   * The follower is the source's owner: their searches stay as the planner
   * wrote them. They still name no address the source itself is sent to.
   */
  ownSource: boolean
): FollowerParams {
  const given = isObject(params) ? params : {};
  const settings: ReadonlySet<string> = new Set(SUBSCRIPTION_SETTINGS);
  const takes = provider.followerSearches;
  const asked = Array.isArray(given.derivedQueries) ? given.derivedQueries : [];

  const ignored = Object.keys(given).filter(
    (key) => key !== "derivedQueries" && !settings.has(key)
  );
  if (!takes) {
    if (asked.length > 0) ignored.push("derivedQueries");
    return { searches: [], ignored };
  }

  const searches: FollowerSearch[] = [];
  for (const search of asked) {
    if (
      !isObject(search) ||
      typeof search.upstreamType !== "string" ||
      !isObject(search.config)
    ) {
      continue;
    }
    const { upstreamType, config } = search;
    const label = typeof search.label === "string" ? search.label : undefined;
    if (ownSource) {
      searches.push({ upstreamType, config, label });
      continue;
    }
    const keys = Object.hasOwn(takes, upstreamType)
      ? takes[upstreamType]!
      : null;
    if (!keys) {
      ignored.push(`derivedQueries.${upstreamType}`);
      continue;
    }
    for (const key of Object.keys(config)) {
      if (!keys.includes(key)) {
        ignored.push(`derivedQueries.${upstreamType}.${key}`);
      }
    }
    searches.push({
      upstreamType,
      config: Object.fromEntries(
        Object.entries(config).filter(([key]) => keys.includes(key))
      ),
      label,
    });
  }
  return { searches, ignored };
}
