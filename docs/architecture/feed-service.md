# Feeds and pluggable sources

> Verified against code on 2026-10-20 (backend@cc4b2d81). Earlier versions of
> this page described a REST API and environment variables that no longer
> exist; see "History".

A pod pulls external content (feeds, search results, filings, any JSON API)
through one pluggable source system: a **source config** says how to reach a
source, a **subscription** says who follows it and where the cursor is, and a
**provider** knows how to fetch it.

## Data model

`packages/database/src/schema/source-configs.ts`:

- `source_configs`: `user_id`, `provider_type`, `name`, `description`,
  `config` (JSON, may hold `vault://` references), `metadata`, and the last
  connection test (`last_tested_at`, `last_test_status`, `last_test_error`).
- `source_subscriptions`: `user_id`, the config it follows, `params`, `cursor`,
  `last_fetched_at`, `last_item_at`, `status` (`active` by default, `error` with
  `error_message` after a failed fetch).

## Providers

Providers implement `ISourceProvider` (`packages/feed-service/src/providers/`)
and register themselves in the `SourceProviderRegistry` singleton when
`@synap/feed-service` is imported (`src/index.ts`). Built in:

| `provider_type` | Fetches                                                                                                                                                                                                               |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `http-api`      | any JSON HTTP API: `endpoint`, method, headers, body, an `itemsPath` into the response and a field `mapping` to the common `SourceItem` shape                                                                         |
| `cp-relay`      | forwards the fetch to a relay (typically the control plane) at `POST <relayUrl>/api/sources/relay` with `upstreamType` and `upstreamConfig`, for upstreams the pod should not call directly or that need a shared key |

A source is sent as its owner set it: address, method, headers, body,
credentials and relay come only from `source_configs.config`, the only place
`vault://` references are resolved. A follower's `params` hold the
subscription's own settings and, where the provider takes them
(`meta.followerSearches`), searches in `derivedQueries`. The subscription door
refuses any other key; the executor ignores one already stored.

A source is followed by its owner. One kept in no space is theirs alone, except
the relay the control plane delivers, which everybody on the pod may follow
(`mayFollowSource`, `packages/database/src/utils/source-followers.ts`). The
subscription door, the doors that name a followed source and the executor ask
the same rule; a subscription the rule refuses stops with the reason.

A pod that does not want a relay never creates a `cp-relay` config. A new
provider is a new `ISourceProvider` registered in `src/index.ts`; its
`meta.followerSearches` says what a follower may ask it, or `null`.

A source's address is fetched through `providers/source-fetch.ts`: an outside
address only, checked on every redirect. Two services of the operator may sit on
the local network, matched by their exact origin: `RSSHUB_URL` for `rss-direct`
and `http-api`, `CONTROL_PLANE_URL` for `cp-relay`. Any other private address is
refused.

## Pipeline

1. `feed-scheduler` (cron, every minute, `packages/jobs/src/workers/feed-scheduler.ts`)
   enqueues `feed-source-execute` for each active subscription that is due: the
   next slot of its `scheduleCron` (read in `timezone`, UTC when absent) after
   its last turn has passed, or 15 minutes have when it names no cron.
2. `feed-source-executor` loads the subscription and its config, resolves
   `vault://` references as the owner, calls the provider, queues the items on
   `feed-source-items`, then saves the returned cursor and timestamps. A crash
   between the two fetches the same items again. A lasting failure (gone, not a
   feed, credentials refused) marks the subscription `error` and stops it; a
   temporary one keeps it `active` with the reason in `error_message`, tried
   again at its next turn, and stops it after 96 in a row.
3. `entity-extract-worker` consumes them. It marks a URL handled
   (`params.seenUrls`) in the transaction that creates its entity, and keeps
   its highlight (`params.pendingHighlights`) until the digest that shows it
   commits. A job that could not finish fails and is retried; an item that
   cannot be saved, or scored when the feed has a relevance threshold, is given
   up on after 4 tries (`params.failedAttempts`) without holding back the
   others. It is then named in `error_message` and `params.givenUpItems` until
   the subscription is resumed.

## API

| tRPC router           | Procedures                                                                                                     | Gate      |
| --------------------- | -------------------------------------------------------------------------------------------------------------- | --------- |
| `sourceConfigs`       | `list`, `listProviders`, `create`, `update`, `delete`, `testConnection`                                        | pod admin |
| `sourceSubscriptions` | `list`, `listBySourceConfig`, `get`, `create`, `update`, `delete`, `pause`, `resume`, `updateCursor`           | the user  |
| `feeds`               | `list` (subscriptions with health), `recentItems`, `updateLastFetched`, `healthSummary`, `countBySourceConfig` | the user  |

## The package's own pipeline

`@synap/feed-service` also exports the older `FeedService` pipeline (provider,
classifier, publisher): classifiers `ISClassifier` (Intelligence Service),
`KeywordClassifier`, `NoopClassifier`, and `ChannelMessagePublisher`. The
package [README](../../packages/feed-service/README.md) documents it; note that
it still names a `DirectRSSProvider` the package no longer contains.

## RSSHub

`deploy/docker-compose.yml` keeps an optional `rsshub` profile (`rsshub` and
`browserless`, bound to `127.0.0.1`, on the sandbox network; set
`RSSHUB_ACCESS_KEY`). Follow one of its routes as a source (`rss-direct`, or
`http-api` with `?format=json`) under the address set in `RSSHUB_URL`
(`http://rsshub:1200` by default).

## History

- Before the pluggable source system, feeds were channels of type `FEED` with a
  `feedConfig`, managed through a REST API under `/api/feeds` (create, trigger,
  items, engagement, stats, preferences) and an `RSS_PROVIDER_TYPE` setting
  (`direct`, `rsshub`, `cpproxy`, `custom`). Neither the REST API nor those
  settings exist now. `packages/database/migrations/feed-service-migration.ts`
  converted the old channel configs; channels of type `FEED` are still used to
  render items, but no longer drive scheduling.
