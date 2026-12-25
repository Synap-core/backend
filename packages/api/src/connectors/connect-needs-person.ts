/**
 * Connecting an account is the PERSON's act (permission wave, founder
 * decision 2 of 19 Dec 2026: connect acts by an AI ask the person, never "I
 * can't"). An AI may ASK for a connection; it never starts one.
 *
 * THE CONTRACT of `POST /connectors/connect` and `POST /connectors/session`
 * for an agent or a limited caller (`connectAsksPerson`), read by the
 * intelligence service's connect tool and by the pod-admin page the link
 * opens:
 *
 *   200 {
 *     status: "needs_person",
 *     provider: "<the service asked for, as given>",
 *     connectUrl: "<pod admin>/sources/add?step=service&service=<service>" | null,
 *     ask: { mode: "provide", provide: { kind: "connection", service } },
 *     message: "<what to tell the person>"
 *   }
 *
 *  - No OAuth session is minted for the agent, no connection is read or
 *    reconciled, no tool is materialized: the door writes nothing.
 *  - `ask` is the pod's ONE provide-a-connection ask (`AskSchema`, mode
 *    `provide`, `@synap-core/types/ask`): post it on a session's slot or a
 *    room (`synap_post_message` `ask`), and the person's card speaks its copy
 *    (`ASK_COPY.provideConnect`, `types/src/ask/card.ts`).
 *  - `connectUrl` is where the person connects it themselves: the pod-admin
 *    Add-a-source service step (`sourcesConnectUrl`, `utils/pod-admin-origin.ts`;
 *    never `/connect`, which mints keys), with the owed ask and a Back path
 *    when the caller has them; null when the pod has no public URL (hand them
 *    the ask instead).
 *  - Whether it is ALREADY connected is a person-level read the agent makes
 *    first (`GET /connectors/providers`, `tool.read`; the AI preset holds it).
 *
 * The person's own credential (a signed-in session or device, a personal
 * token, the person's CLI, a bridge key acting for a member) keeps the door
 * as it was: it resolves the provider and mints the OAuth session.
 */
import { isFencedGrant } from "../access/grant-door-fence.js";
import {
  sourcesConnectUrl,
  type SourcesConnectAsk,
} from "../utils/pod-admin-origin.js";
import { ASK_LIMITS } from "@synap-core/types/ask";
import type { KeyGrant } from "@synap/database";

/** Who is asking to connect, as the Hub auth door resolved it. */
export interface ConnectCaller {
  /** Set when an agent's key (or an AI service acting as one) calls. */
  readonly agentUserId?: string | null;
  /** `api_keys.key_type`; `is_internal` = the AI service (a turn, or its key). */
  readonly keyType?: string | null;
  /** The request's key grant; null/absent = a signed-in session. */
  readonly grant?: KeyGrant | null;
}

/**
 * Must this caller ask the person instead of starting a connection? An agent
 * (`agentUserId`), the AI service (`is_internal`: a turn of Synap AI is never
 * the person at their controls), or any limited key (`isFencedGrant`: an
 * app's or a person's app token included).
 */
export function connectAsksPerson(caller: ConnectCaller): boolean {
  return (
    Boolean(caller.agentUserId) ||
    caller.keyType === "is_internal" ||
    (caller.grant != null && isFencedGrant(caller.grant))
  );
}

export interface ConnectNeedsPerson {
  readonly status: "needs_person";
  readonly provider: string;
  readonly connectUrl: string | null;
  readonly ask: {
    readonly mode: "provide";
    readonly provide: { readonly kind: "connection"; readonly service: string };
  };
  readonly message: string;
}

/** The service named, trimmed; null when none or too long to ask for. */
export function connectServiceOf(
  provider: string | null | undefined
): string | null {
  const service = (provider ?? "").trim();
  if (!service || service === "*") return null;
  return service.length <= ASK_LIMITS.provideNameMaxChars ? service : null;
}

/** The answer for an agent or a limited caller (see the module doc). */
export function connectNeedsPerson(
  service: string,
  link: { ask?: SourcesConnectAsk | null; returnTo?: string | null } = {}
): ConnectNeedsPerson {
  const connectUrl = sourcesConnectUrl({ service, ...link });
  return {
    status: "needs_person",
    provider: service,
    connectUrl,
    ask: { mode: "provide", provide: { kind: "connection", service } },
    message: `Connecting ${service} is the person's to do: they sign in to it themselves${
      connectUrl ? ` at ${connectUrl}` : ""
    }. Ask them with this provide-a-connection ask (post it in your session's room or on its slot); nothing was started.`,
  };
}

/** The 400 for an agent that named no service to connect. */
export const CONNECT_SERVICE_REQUIRED = {
  error:
    "Name the service to connect (`provider`, e.g. google-mail): an agent asks the person to connect ONE service. GET /connectors/providers lists what this pod offers and what is already connected.",
  code: "PROVIDER_REQUIRED",
} as const;
