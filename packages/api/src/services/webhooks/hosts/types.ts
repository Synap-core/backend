/**
 * THE HOST ADAPTER CONTRACT of `inbound_source.connect` (decision abaaa696).
 *
 * The connect door (`../connect-inbound-source.ts`) is generic: it files the
 * card, re-checks it at approval, mints the source (or replaces its secret),
 * keeps the secret in memory only, scrubs every error of it, stamps progress
 * for a retry and holds the one-attempt claim. WHERE the source's URL and
 * secret go is a HOST: one adapter per host, registered in `./index.ts`.
 *
 * An adapter declares:
 *   - its request fields (`schema`: zod, strict) and how to re-read them from
 *     a stored card (`readStored`);
 *   - its installed capability: the tool and the verbs it calls (`tool`,
 *     `neededVerbs`), the read verbs a FILING runs under the caller's own gate
 *     (`filingReads`), and the words its refusals use;
 *   - its read-only preflight (`inspect`): what the card shows, read at filing
 *     and again at approval, never a write;
 *   - its card sentence (`targetPhrase`, `actionSentence`);
 *   - its delivery of {url, secret} (`deliver`), and what it records in the
 *     progress and the receipt (ids and keys only, never the secret).
 *
 * An adapter never touches the database and never sees how a call is sent:
 * every host call goes through the `HostCall` the core hands it (built from
 * the INSTALLED pod-wide enabled verb, pinned to the pod-wide tool, sent with
 * the person's approval of THIS card). This file imports types only.
 */
import type { z } from "zod";

/** The fields every host's request carries (the core reads these). */
export interface HostRequestBase {
  workspaceId: string;
  /** The source name the space's automations declare. */
  name: string;
  host: string;
  replaceExistingSecret: boolean;
}

/** A request's own host fields: everything but the base the core reads. */
export type HostFields<R extends HostRequestBase> = Omit<
  R,
  "workspaceId" | "name" | "replaceExistingSecret"
>;

export type HostCallResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; status: number; error: string };

/**
 * One call of an installed host verb. `carriesSecret`: this call's body holds
 * the source's secret; the core refuses to send it when the installed verb
 * would put it anywhere else (its path, query or headers).
 */
export type HostCall = (
  verb: string,
  params: Record<string, unknown>,
  opts?: { carriesSecret?: string }
) => Promise<HostCallResult>;

export type HostRefusal = { ok: false; message: string };

export interface HostInspectInput<R> {
  request: R;
  call: HostCall;
  /** The URL of the space's existing source of that name; null for a new one. */
  existingSourceUrl: string | null;
}

export interface HostInspected<H, X> {
  ok: true;
  /** `preview.host`: what the card shows of the host. */
  host: H;
  /** Host fields placed at the top of the preview, after `host`. */
  extra: X;
  /** Host notes, shown before the core's own notes. */
  notes: string[];
  /** Host notes shown after the core's own notes. */
  trailingNotes: string[];
}

/** The parts of the preview the card sentence reads (no secret exists yet). */
export interface HostCardFacts<H, X> {
  host: H;
  extra: X;
  /**
   * The source's URL as the card can show it: the existing source's, or the
   * address a new source will have (its id is given at approval).
   */
  cardUrl: string;
}

export interface HostDeliverInput<R, H, X> {
  request: R;
  host: H;
  extra: X;
  source: { name: string; url: string };
  workspaceName: string;
  /** The source's secret: sent ONLY in a host call's body. */
  secret: string;
  call: HostCall;
  /** Merge ids and keys into the card's `data.progress` (never the secret). */
  stamp: (patch: Record<string, unknown>) => Promise<void>;
  /**
   * A host failure after the secret exists, as the error to throw: its text
   * scrubbed of the secret, then redacted, ending with `done` and the
   * adapter's `retrySentence`.
   */
  fail: (what: string, error: string, done: string) => Error;
}

export interface HostDelivered<Rc> {
  /** Spread into the receipt after `source` (`host` first). */
  receipt: Rc;
  /** The receipt summary's host sentence(s), after the source's. */
  summary: string;
}

export interface InboundSourceHostAdapter<
  R extends HostRequestBase,
  H extends { kind: string },
  X extends object,
  Rc extends object,
> {
  /** The request's `host` value. */
  readonly host: R["host"];
  /** The host's name in sentences ("Vercel"). */
  readonly label: string;
  /** The catalog capability that provides the tool and verbs. */
  readonly capabilitySlug: string;
  /** How the person installs it: "a Vercel token scoped to ...". */
  readonly tokenHint: string;
  /** The installed tool's name; every verb's `providerSpec.tool`. */
  readonly tool: string;
  /** What the card's announced target is called ("project"). */
  readonly targetNoun: string;
  /** What a filing reads, in words ("the Vercel project and its variable names"). */
  readonly readsPhrase: string;
  /** The end of a failure after the mint: how a retry behaves. */
  readonly retrySentence: string;
  /** The request's host fields, strict (the verb's handler parses with it). */
  readonly schema: z.ZodType<HostFields<R>, unknown>;
  /** The host fields of a stored card, or null when one is missing or wrong. */
  readStored(raw: Record<string, unknown>): HostFields<R> | null;
  /** A refusal of the request itself, before anything is read. */
  checkRequest(request: R): string | null;
  neededVerbs(request: R): string[];
  readonly filingReads: readonly string[];
  /** The read-only preflight. Refuses with the fix; never writes. */
  inspect(
    input: HostInspectInput<R>
  ): Promise<HostInspected<H, X> | HostRefusal>;
  /** The target the card announced, read from a stored `preview.host`. */
  announcedTarget(storedHost: Record<string, unknown>): string | null;
  /** Why the approval may not act: the target resolves elsewhere now. */
  targetDrift(request: R, now: H, announced: string): string | null;
  /** "the Vercel project thearchitech" (after "Connect <source> to "). */
  targetPhrase(facts: HostCardFacts<H, X>): string;
  /** "It sets A and B on production, then redeploys production." */
  actionSentence(facts: HostCardFacts<H, X>): string;
  /** `data.progress` stamped right after the mint, beside the source id. */
  readonly initialProgress: Record<string, unknown>;
  deliver(input: HostDeliverInput<R, H, X>): Promise<HostDelivered<Rc>>;
}

export const asRecord = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
export const asString = (v: unknown): string | null =>
  typeof v === "string" && v ? v : null;
