/**
 * The GITHUB host of `inbound_source.connect`: the source becomes an
 * ORGANIZATION webhook of a GitHub organization, created (or, when a hook
 * already posts to this source's URL, updated: never a second one) through
 * the installed `github-webhooks` catalog capability, then pinged. The
 * contract is `./types.ts`; the generic half is the core's.
 *
 * GitHub's REST API (docs.github.com/en/rest/orgs/webhooks, API version
 * 2022-11-28), as the capability's verbs call it:
 *   - GET   /orgs/{org}/hooks                  list (per_page max 100), each
 *     hook's `config.url` is how a hook already posting here is found;
 *   - POST  /orgs/{org}/hooks                  create: `name` "must be passed
 *     as web", `config.secret` "will be used as the key to generate the HMAC
 *     hex digest value for delivery signature headers"; 201;
 *   - PATCH /orgs/{org}/hooks/{hook_id}        update: "When you update a
 *     webhook, the secret will be overwritten", so the new secret is always
 *     sent; 200;
 *   - POST  /orgs/{org}/hooks/{hook_id}/pings  "trigger a ping event to be
 *     sent to the hook"; 204.
 * Token: a fine-grained token with the organization permission "Webhooks"
 * (read: list; write: create, update, ping), its owner an organization
 * owner ("You must be an organization owner to use this endpoint"); a classic
 * token needs `admin:org_hook`.
 *
 * What it records: the hook's id, whether it was created or updated, the
 * events and the ping's outcome. Never the secret, never a response body.
 */
import { z } from "zod";
import {
  redactForStorage,
  scrubKnownSecret,
} from "../../../utils/redact-secrets.js";
import {
  asRecord,
  type HostCall,
  type HostRequestBase,
  type InboundSourceHostAdapter,
} from "./types.js";

/** A GitHub login: letters, digits and single hyphens, at most 39. */
const ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
/** A webhook event name (`push`, `workflow_run`), or `*` for every event. */
const EVENT = /^(?:\*|[a-z][a-z_]{0,63})$/;

export interface GithubConnectRequest extends HostRequestBase {
  host: "github";
  /** The organization's login. */
  org: string;
  /** The events the hook sends (GitHub's names; `*` = every event). */
  events: string[];
}

export interface GithubPreviewHost {
  kind: "github";
  org: string;
  events: string[];
  /** A hook of the organization already posting to this source's URL. */
  existingHookId: number | null;
}

type GithubPing = { status: "sent" } | { status: "failed"; reason: string };

export interface GithubReceiptFields {
  host: {
    kind: "github";
    org: string;
    hookId: number;
    hook: "created" | "updated";
    events: string[];
    ping: GithubPing;
  };
}

const GITHUB_VERBS = {
  listHooks: "github_list_org_hooks",
  createHook: "github_create_org_hook",
  updateHook: "github_update_org_hook",
  pingHook: "github_ping_org_hook",
} as const;

const PER_PAGE = 100;
/** 1,000 hooks: far above any organization's (GitHub caps a target at 20). */
const MAX_PAGES = 10;

const githubFields = z
  .object({
    host: z.literal("github"),
    org: z.string().trim().regex(ORG),
    events: z
      .array(z.string().trim().regex(EVENT))
      .min(1)
      .max(50)
      .transform((events) => [...new Set(events)]),
  })
  .strict();

const PERMISSION =
  'The pod\'s token needs the organization permission "Webhooks" (read and write), and its owner must be an owner of the organization.';

type HookRow = { id: number; url: string | null };

/** Every hook of the organization (id and `config.url` only). */
async function listHooks(
  call: HostCall,
  org: string
): Promise<
  { ok: true; hooks: HookRow[] } | { ok: false; status: number; error: string }
> {
  const hooks: HookRow[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const res = await call(GITHUB_VERBS.listHooks, {
      org,
      perPage: PER_PAGE,
      page,
    });
    if (!res.ok) return res;
    const rows = Array.isArray(res.body) ? (res.body as unknown[]) : [];
    for (const raw of rows) {
      const row = asRecord(raw);
      const url = asRecord(row.config).url;
      if (typeof row.id === "number") {
        hooks.push({ id: row.id, url: typeof url === "string" ? url : null });
      }
    }
    if (rows.length < PER_PAGE) break;
  }
  return { ok: true, hooks };
}

const eventsPhrase = (events: string[]) =>
  events.includes("*") ? "every event" : events.join(", ");

export const githubHost: InboundSourceHostAdapter<
  GithubConnectRequest,
  GithubPreviewHost,
  Record<string, never>,
  GithubReceiptFields
> = {
  host: "github",
  label: "GitHub",
  capabilitySlug: "github-webhooks",
  tokenHint:
    'a fine-grained GitHub token of an organization owner with the organization permission "Webhooks" (read and write)',
  tool: "github_webhooks_api",
  targetNoun: "organization",
  readsPhrase: "the GitHub organization's webhooks",
  retrySentence:
    "Approve again to retry: the source's secret is replaced and the organization webhook posting to it is set again (updated, never duplicated).",
  schema: githubFields,

  readStored(r) {
    const org = typeof r.org === "string" ? r.org : "";
    const events = Array.isArray(r.events) ? r.events : [];
    if (
      r.host !== "github" ||
      !ORG.test(org) ||
      events.length === 0 ||
      !events.every((e) => typeof e === "string" && EVENT.test(e))
    ) {
      return null;
    }
    return { host: "github", org, events: events as string[] };
  },

  checkRequest() {
    return null;
  },

  neededVerbs() {
    return [
      GITHUB_VERBS.listHooks,
      GITHUB_VERBS.createHook,
      GITHUB_VERBS.updateHook,
      GITHUB_VERBS.pingHook,
    ];
  },

  filingReads: [GITHUB_VERBS.listHooks],

  async inspect({ request, call, existingSourceUrl }) {
    const listed = await listHooks(call, request.org);
    if (!listed.ok) {
      return {
        ok: false,
        message:
          listed.status === 404
            ? `GitHub has no organization "${request.org}" whose webhooks the pod's token can read. Check the name. ${PERMISSION}`
            : listed.status === 401 || listed.status === 403
              ? `GitHub refused to list the webhooks of ${request.org} (${redactForStorage(listed.error, 200)}). ${PERMISSION}`
              : `GitHub could not be read: ${redactForStorage(listed.error, 200)}`,
      };
    }
    const existing = existingSourceUrl
      ? (listed.hooks.find((h) => h.url === existingSourceUrl) ?? null)
      : null;
    const notes: string[] = [];
    if (existing) {
      notes.push(
        `The organization already has webhook ${existing.id} posting to this source's URL: it gets the new secret and these events, and no second webhook is made.`
      );
    }
    if (request.events.includes("*")) {
      notes.push(`"*" sends every event of the organization ${request.org}.`);
    }
    return {
      ok: true,
      host: {
        kind: "github",
        org: request.org,
        events: request.events,
        existingHookId: existing?.id ?? null,
      },
      extra: {},
      notes,
      trailingNotes: [],
    };
  },

  announcedTarget(storedHost) {
    return typeof storedHost.org === "string" && storedHost.org
      ? storedHost.org
      : null;
  },

  targetDrift(request, now, announced) {
    return now.org.toLowerCase() === announced.toLowerCase()
      ? null
      : `"${request.org}" is not the GitHub organization this card showed (${announced}). File the request again.`;
  },

  targetPhrase({ host }) {
    return `GitHub organization ${host.org}`;
  },

  actionSentence({ host, cardUrl }) {
    return host.existingHookId !== null
      ? `It updates the organization webhook ${host.existingHookId} to send ${eventsPhrase(host.events)} to ${cardUrl}, with the new secret.`
      : `It creates an organization webhook sending ${eventsPhrase(host.events)} to ${cardUrl}.`;
  },

  initialProgress: {},

  async deliver({ request, host, source, secret, call, stamp, fail }) {
    // The hook already posting to THIS source's URL (one from the card, or
    // one an earlier attempt of this card made): updated, never duplicated.
    const listed = await listHooks(call, request.org);
    if (!listed.ok) {
      throw fail(
        "GitHub's organization webhooks could not be read",
        listed.error,
        "Nothing is set on GitHub yet."
      );
    }
    const existing = listed.hooks.find((h) => h.url === source.url) ?? null;
    const hookParams = {
      org: request.org,
      url: source.url,
      secret,
      events: host.events,
    };
    const res = existing
      ? await call(
          GITHUB_VERBS.updateHook,
          { ...hookParams, hookId: existing.id },
          { carriesSecret: secret }
        )
      : await call(GITHUB_VERBS.createHook, hookParams, {
          carriesSecret: secret,
        });
    if (!res.ok) {
      throw fail(
        existing
          ? `GitHub refused to update the organization webhook ${existing.id}`
          : "GitHub refused to create the organization webhook",
        res.error,
        existing
          ? "The webhook keeps its old secret."
          : "No webhook was made on GitHub."
      );
    }
    // Only the hook's id is read: GitHub's answer also echoes its config.
    const answered = asRecord(res.body).id;
    const hookId =
      typeof answered === "number" ? answered : (existing?.id ?? null);
    if (hookId === null) {
      throw fail(
        "GitHub answered without the webhook's id",
        `status ${res.status}`,
        "The webhook may exist."
      );
    }
    const hook: "created" | "updated" = existing ? "updated" : "created";
    await stamp({ hookId, hook });

    // GitHub's ping: a signed `ping` event to the source, proof the URL and
    // the secret agree. Its failure is recorded, not thrown: the hook is set.
    const pinged = await call(GITHUB_VERBS.pingHook, {
      org: request.org,
      hookId,
    });
    const ping: GithubPing = pinged.ok
      ? { status: "sent" }
      : {
          status: "failed",
          reason: redactForStorage(scrubKnownSecret(pinged.error, secret), 200),
        };
    await stamp({ ping });

    return {
      receipt: {
        host: {
          kind: "github",
          org: request.org,
          hookId,
          hook,
          events: host.events,
          ping,
        },
      },
      summary: `GitHub organization ${request.org}: webhook ${hookId} ${hook}, sending ${eventsPhrase(host.events)}. ${ping.status === "sent" ? "GitHub's ping was sent." : `GitHub's ping failed (${ping.reason}).`}`,
    };
  },
};
