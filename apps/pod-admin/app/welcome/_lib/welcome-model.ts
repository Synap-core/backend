/**
 * The invited member's setup (`/welcome`), the pure half: at most FOUR
 * steps, none of them stored as a checklist. A step is done when the pod
 * shows it:
 *
 *   accounts  every tool the admin installed that runs on the member's OWN
 *             account (`authBinding: per_user`) reads connected, or none is
 *             offered (`connectors.providers` is the one read of "connected";
 *             `tools.list` says which tools need one);
 *   apps      none is approved for everyone (`apps.podApproved`), or the
 *             member already holds a connection to one (`apps.list`);
 *   ai        an AI is connected for the member (`apiKeys.list` marks a key
 *             `connectedAgent`: one fact, the pod's, shared with admin setup);
 *   access    the member has a passkey (`presence.factors`).
 *
 * The one thing kept is a person's "Skip for now" on a step: a dismissal, not
 * progress (it only mutes an OPEN step; the pod's own answer still decides
 * done). Per browser, in `welcome-skips.ts`.
 *
 * An EMPTY read and a FAILED read are different facts: a failed read is its
 * own state (`failed`), never "nothing offered", and never counts as done.
 *
 * At most the current and the next step are live (the getting-started rule);
 * the rest are named, quiet. The card disappears when every step is done or
 * skipped (`complete`).
 *
 * `memberSetupSteps` is also what Home's "Get set up" card reads
 * (`_lib/projects-home/use-setup.ts`; `useMemberSetupFacts` gathers the
 * facts): all four steps for a member, the last two (`PERSONAL_STEP_IDS`) for
 * an admin who joined a pod already set up.
 */

import { accountsView, type AccountsRead } from "./accounts-model";
import { findProviderRow } from "../../_lib/connect/provider-connect-model";

export const WELCOME_STEP_IDS = ["accounts", "apps", "ai", "access"] as const;
export type WelcomeStepId = (typeof WELCOME_STEP_IDS)[number];

/** The steps about the person alone: an admin's, on a pod already set up. */
export const PERSONAL_STEP_IDS: readonly WelcomeStepId[] = ["ai", "access"];

/** A read in flight, a failed read, or its answer. */
export type Read<T> =
  { state: "loading" } | { state: "failed" } | { state: "read"; data: T };

/** One tool of `tools.list`: only what this reads. */
export interface ToolLike {
  id: string;
  name: string;
  authBinding?: string | null;
  credentialRef?: string | null;
}

/** One account the member is offered to connect. */
export interface OfferedAccount {
  /** The provider row's id: what `/sources/add?step=service&service=` takes. */
  providerId: string;
  /** The tool's own name, the words the admin chose. */
  name: string;
  connected: boolean;
  /** Connected, its tools wait on an admin's approval: said, never re-offered. */
  waitsOnApproval: boolean;
}

export type AccountsFact =
  /** The pod has no connection broker: nothing can be connected here. */
  { kind: "no_broker" } | { kind: "read"; offered: OfferedAccount[] };

/** One app of `apps.podApproved`: the fields the step draws. */
export interface ApprovedAppLike {
  clientId?: string | null;
  name: string;
  domain: string | null;
  href: string | null;
  verified: boolean;
}

export interface AppsFact {
  /** Apps approved for everyone (`apps.podApproved`). */
  offered: number;
  /**
   * How many of them the member already connected, or null when their own
   * list could not be read (never guessed as zero).
   */
  connected: number | null;
}

export interface AiFact {
  /** AIs connected for the member (keys `apiKeys.list` marks `connectedAgent`). */
  connected: number;
}

export interface AccessFact {
  passkeys: number;
  /**
   * A password backup is due (a Synap Cloud joiner without one). Set from
   * `presence.factors` (`use-member-setup-facts.ts`); an unmeasured read
   * (null) is false, so it never opens the step by itself.
   */
  passwordDue?: boolean;
}

export interface MemberSetupFacts {
  accounts: Read<AccountsFact>;
  apps: Read<AppsFact>;
  ai: Read<AiFact>;
  access: Read<AccessFact>;
  /** The member's "Skip for now" on a step: mutes an OPEN step only. */
  skipped?: ReadonlySet<WelcomeStepId>;
}

export type StepState =
  | "checking" // the read is in flight
  | "failed" // the read failed: said, with Try again
  | "open" // the pod shows something left to do
  | "skipped" // open, and the member said "later"
  | "done"; // the pod shows it done (or nothing to do)

export interface MemberSetupStep {
  id: WelcomeStepId;
  state: StepState;
  /** The current or the next step: drawn open. The others are named only. */
  live: boolean;
  /** Done because nothing was offered, not because something was connected. */
  nothingToDo: boolean;
}

export interface MemberSetup {
  steps: MemberSetupStep[];
  /** The first step still to do (open, failed or checking), or null. */
  current: WelcomeStepId | null;
  /** Every step done or skipped: the card goes away. */
  complete: boolean;
  /** Steps the pod shows still to do and the member did not skip. */
  openCount: number;
}

// ─── The accounts fact, from the two reads ──────────────────────────────────

/**
 * Which tools need the member's own account, matched to the provider the
 * broker offers (`nango://<key>`, the key `connectors.providers` lists). A tool
 * the broker does not offer is not listed: the member could not connect it.
 * Tools that run on a vault secret (`vault://…`) are the member's Secrets,
 * not Accounts, and are not counted here.
 */
export function accountsFact(
  tools: readonly ToolLike[],
  providers: AccountsRead
): Read<AccountsFact> {
  const view = accountsView(providers);
  if (view.kind === "loading") return { state: "loading" };
  if (view.kind === "failed") return { state: "failed" };
  if (view.kind === "no_broker") {
    return { state: "read", data: { kind: "no_broker" } };
  }
  const rows = providers.state === "read" ? providers.answer.providers : [];
  const offered: OfferedAccount[] = [];
  const seen = new Set<string>();
  for (const tool of tools) {
    if (tool.authBinding !== "per_user") continue;
    const ref = tool.credentialRef ?? "";
    if (!ref.startsWith("nango://")) continue;
    const key = ref.slice("nango://".length);
    if (!key) continue;
    const row = findProviderRow(rows, key);
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    const connected = view.connected.find((c) => c.id === row.id);
    offered.push({
      providerId: row.id,
      name: tool.name,
      connected: !!connected,
      waitsOnApproval: connected?.waitsOnApproval ?? false,
    });
  }
  offered.sort((a, b) => a.name.localeCompare(b.name));
  return { state: "read", data: { kind: "read", offered } };
}

/**
 * The access fact from `presence.factors`. A password is due only for a
 * Synap Cloud joiner KNOWN to hold none: null (unmeasured) is never due, so
 * a failed Kratos read cannot open the step by itself.
 */
export function accessFactOf(f: {
  passkeys: number;
  hasPassword: boolean | null;
  cloudLinked: boolean | null;
}): AccessFact {
  return {
    passkeys: f.passkeys,
    passwordDue: f.cloudLinked === true && f.hasPassword === false,
  };
}

/**
 * The ai fact from `apiKeys.list`: the keys the pod itself marks
 * `connectedAgent` (`isConnectedAgentKey`), never a second rule here.
 */
export function aiFactOf(keys: readonly { connectedAgent: boolean }[]): AiFact {
  return { connected: keys.filter((k) => k.connectedAgent).length };
}

/**
 * How many of the approved apps the member already connected: an approved
 * app's `clientId` is the `public_id` of the member's own app. A failed read
 * of their own list is `null`, never zero-by-guess.
 */
export function appsFact(
  approved: readonly { clientId?: string | null }[],
  ownPublicIds: readonly string[] | null
): AppsFact {
  if (ownPublicIds === null)
    return { offered: approved.length, connected: null };
  const own = new Set(ownPublicIds);
  return {
    offered: approved.length,
    connected: approved.filter((a) => a.clientId && own.has(a.clientId)).length,
  };
}

// ─── The steps ──────────────────────────────────────────────────────────────

interface Verdict {
  state: StepState;
  nothingToDo: boolean;
}

function readState<T>(
  read: Read<T>,
  judge: (data: T) => { open: boolean; nothingToDo: boolean }
): Verdict {
  if (read.state === "loading")
    return { state: "checking", nothingToDo: false };
  if (read.state === "failed") return { state: "failed", nothingToDo: false };
  const { open, nothingToDo } = judge(read.data);
  return { state: open ? "open" : "done", nothingToDo };
}

export function memberSetupSteps(
  facts: MemberSetupFacts,
  opts: {
    /** Which steps are this person's (default: all four). */
    ids?: readonly WelcomeStepId[];
    /** The step they asked for: it leads while it is still to do. */
    first?: WelcomeStepId | null;
  } = {}
): MemberSetup {
  const verdicts: Record<WelcomeStepId, Verdict> = {
    accounts: readState(facts.accounts, (a) => {
      if (a.kind === "no_broker") return { open: false, nothingToDo: true };
      const waiting = a.offered.filter((o) => !o.connected);
      return {
        open: waiting.length > 0,
        nothingToDo: a.offered.length === 0,
      };
    }),
    apps: readState(facts.apps, (a) => ({
      // An unreadable own list is never read as "connected": stays open.
      open: a.offered > 0 && (a.connected === null || a.connected === 0),
      nothingToDo: a.offered === 0,
    })),
    ai: readState(facts.ai, (a) => ({
      open: a.connected === 0,
      nothingToDo: false,
    })),
    access: readState(facts.access, (a) => ({
      open: a.passkeys === 0 || a.passwordDue === true,
      nothingToDo: false,
    })),
  };

  const skipped = facts.skipped ?? new Set<WelcomeStepId>();
  const steps = (opts.ids ?? WELCOME_STEP_IDS).map((id): MemberSetupStep => {
    const v = verdicts[id];
    const state: StepState =
      v.state === "open" && skipped.has(id) ? "skipped" : v.state;
    return { id, state, live: false, nothingToDo: v.nothingToDo };
  });

  // Live = the first two steps still to do (open, failed or checking), the
  // asked one first. A skipped or done step is never live.
  const todo = steps.filter(
    (s) => s.state === "open" || s.state === "failed" || s.state === "checking"
  );
  const asked = todo.filter((s) => s.id === opts.first);
  const ordered = [...asked, ...todo.filter((s) => s.id !== opts.first)];
  for (const step of ordered.slice(0, 2)) step.live = true;

  const current = ordered[0]?.id ?? null;
  return {
    steps,
    current,
    complete: steps.every((s) => s.state === "done" || s.state === "skipped"),
    openCount: steps.filter((s) => s.state === "open").length,
  };
}
