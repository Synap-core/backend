/**
 * Two of the three ways an invited person makes their account on this pod
 * (join plan phase 4, decision B2), both through a Kratos REGISTRATION flow
 * that carries the invite in `transient_payload.invite_token`:
 *
 *   - a passkey: the pod's registration gate lets the flow through only for
 *     the invited email, and its `/complete` hook accepts the invite; Kratos'
 *     session hook signs the person in;
 *   - Synap Cloud: the browser leaves for Synap Cloud and comes back to
 *     `returnTo`; the gate also needs Synap Cloud to have verified the email.
 *
 * The third way, a password, is the pod's own `/setup/accept-invite`
 * (`AcceptForm.tsx` RegisterPanel). Kratos v1.3.1 registers in two steps by
 * default: the traits first (`method: "profile"`), then the credential; a flow
 * that already shows the passkey data (one-step config) skips the first.
 */
import { cleanLoginHint } from "@synap-core/types/sign-in";
import type { SignInWay } from "@synap-core/types/vocabulary";
import type { CloudNotice } from "../../../lib/cloud-sign-in";
import {
  collectErrorMessages,
  flowOffersCloud,
  nodeValue,
  type CreateFlowResult,
  type KratosFlow,
  type SubmitFlowResult,
} from "../../../lib/kratos-flow";
import {
  PasskeyCancelled,
  PasskeyCreateFailed,
  type PasskeyPlacement,
} from "../../../lib/passkey";
import { presenceT } from "../../_lib/presence/copy";
import { inviteT } from "./copy";
import { personError } from "../../_lib/person-error";

export type JoinOutcome =
  /** The account exists and the invite is accepted. */
  | { kind: "joined"; signedIn: boolean }
  /** Synap Cloud: send the browser here; it comes back to `returnTo`. */
  | { kind: "redirect"; to: string }
  /** The prompt ended with no passkey: said calmly, never silent. */
  | { kind: "cancelled"; detail: string | null }
  /** This browser is already signed in: the page re-reads who. */
  | { kind: "signed-in" }
  /**
   * This pod's Kratos does not run Synap Cloud sign-in (the method is off or
   * the provider is not configured), whatever discovery said: the page drops
   * the Cloud way and says why. Not a failure of the person's try.
   */
  | { kind: "cloud-off" }
  /** Refused or failed, in words the person can act on. */
  | { kind: "refused"; message: string };

/** Why Cloud is not offered (see `cloudNotice` in `lib/cloud-sign-in`). */
export type { CloudNotice };

export interface JoinDeps {
  createFlow(returnTo: string): Promise<CreateFlowResult>;
  submit(
    flow: KratosFlow,
    body: Record<string, unknown>
  ): Promise<SubmitFlowResult>;
  createPasskey(
    createData: string,
    placement: PasskeyPlacement,
    person: { name: string; displayName?: string }
  ): Promise<string>;
}

/** Read at use, so it speaks the page's language at that moment. */
export const joinFailed = (): string => inviteT()("join.failed");
const passkeyUnavailable = (): string => inviteT()("join.passkeyUnavailable");

function refusedBy(flow: KratosFlow): JoinOutcome {
  const messages = collectErrorMessages(flow);
  return { kind: "refused", message: messages.join(" ") || joinFailed() };
}

/** A submit's answer when it is not the one the step expected. */
function unexpected(result: SubmitFlowResult): JoinOutcome {
  if (result.kind === "flow") return refusedBy(result.flow);
  if (result.kind === "error") {
    return {
      kind: "refused",
      message: personError(result.error, joinFailed()),
    };
  }
  return { kind: "refused", message: joinFailed() };
}

async function startFlow(
  returnTo: string,
  deps: JoinDeps
): Promise<KratosFlow | JoinOutcome> {
  const started = await deps.createFlow(returnTo);
  if ("existingSession" in started) return { kind: "signed-in" };
  if ("signInRequired" in started)
    return { kind: "refused", message: joinFailed() };
  return started.flow;
}

const csrf = (flow: KratosFlow) => nodeValue(flow, "csrf_token") ?? "";

export async function joinWithPasskey(
  input: {
    token: string;
    email: string;
    name?: string;
    returnTo: string;
    /** The person's answer to "Where should this passkey live?". */
    placement: PasskeyPlacement;
  },
  deps: JoinDeps
): Promise<JoinOutcome> {
  const started = await startFlow(input.returnTo, deps);
  if ("kind" in started) return started;
  let flow = started;
  const traits = {
    email: input.email,
    ...(input.name ? { name: input.name } : {}),
  };
  const transient_payload = { invite_token: input.token };

  if (nodeValue(flow, "passkey_create_data") === null) {
    const step = await deps.submit(flow, {
      method: "profile",
      csrf_token: csrf(flow),
      traits,
      transient_payload,
    });
    if (step.kind !== "flow") return unexpected(step);
    flow = step.flow;
  }
  const createData = nodeValue(flow, "passkey_create_data");
  if (!createData) {
    return collectErrorMessages(flow).length
      ? refusedBy(flow)
      : { kind: "refused", message: passkeyUnavailable() };
  }

  let passkey: string;
  try {
    passkey = await deps.createPasskey(createData, input.placement, {
      name: input.email,
      displayName: input.name || input.email,
    });
  } catch (err) {
    if (err instanceof PasskeyCancelled)
      return { kind: "cancelled", detail: err.detail };
    if (err instanceof PasskeyCreateFailed) {
      return { kind: "refused", message: presenceT()(`create.${err.reason}`) };
    }
    return {
      kind: "refused",
      message: personError(err, joinFailed()),
    };
  }

  const done = await deps.submit(flow, {
    method: "passkey",
    csrf_token: csrf(flow),
    traits,
    passkey_register: passkey,
    transient_payload,
  });
  if (done.kind === "session") return { kind: "joined", signedIn: true };
  return unexpected(done);
}

/**
 * Kratos answers a submit to a method it has switched off with a 404 whose
 * reason says it was disabled by the system administrator.
 */
function methodDisabled(result: SubmitFlowResult): boolean {
  return (
    result.kind === "error" &&
    result.error.code === 404 &&
    /disabled/i.test(result.error.reason ?? "")
  );
}

export async function joinWithSynapCloud(
  input: {
    token: string;
    returnTo: string;
    /**
     * The invited email, as the invite page shows it: passed to Synap Cloud as
     * the OIDC `login_hint` (Kratos v1.3.1 `upstream_parameters`) so its
     * sign-in opens with the address filled. A hint only: the gate still
     * checks the verified email at the end.
     */
    email?: string;
    /**
     * `create`: the Control Plane says this address has no Synap Cloud
     * account, so its sign-in opens on sign-up. Only a hint (Kratos v1.3.1
     * passes `prompt` upstream); anything else, or none, lands on sign-in.
     */
    prompt?: "create";
  },
  deps: JoinDeps
): Promise<JoinOutcome> {
  const started = await startFlow(input.returnTo, deps);
  if ("kind" in started) return started;
  const hint = cleanLoginHint(input.email);
  // Kratos lists a provider button only when it can run the provider: a flow
  // without one means a submit would 404, so do not send the person there.
  if (!flowOffersCloud(started)) return { kind: "cloud-off" };
  const sent = await deps.submit(started, {
    method: "oidc",
    provider: "cp",
    csrf_token: csrf(started),
    ...(hint
      ? {
          upstream_parameters: {
            login_hint: hint,
            ...(input.prompt === "create" ? { prompt: "create" } : {}),
          },
        }
      : {}),
    transient_payload: { invite_token: input.token },
  });
  if (sent.kind === "redirect") return { kind: "redirect", to: sent.to };
  if (methodDisabled(sent)) return { kind: "cloud-off" };
  return unexpected(sent);
}

/**
 * The join ways an invitee is shown, in order, and the one chosen at first
 * (founder, 21 Dec 2026): Synap Cloud leads whenever the pod offers it, so a
 * partner makes ONE account that reaches every pod they are invited to. A
 * passkey (on a device that can make one) and the pod's own password stay,
 * behind it, for a person who would rather keep the pod separate or whose pod
 * has Cloud sign-in off. `passkeyOk` is whether this browser can make a passkey.
 */
export function orderJoinWays(opts: {
  passkeyOk: boolean;
  cloudSignIn: boolean;
}): { ways: SignInWay[]; defaultWay: SignInWay } {
  const ways: SignInWay[] = [
    ...(opts.cloudSignIn ? (["synap_cloud"] as const) : []),
    ...(opts.passkeyOk ? (["passkey"] as const) : []),
    "password",
  ];
  return { ways, defaultWay: ways[0] };
}
