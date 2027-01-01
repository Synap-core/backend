import { REVIEW_SET_MAX_IDS } from "@synap-core/types/proposals";
import { consoleHostForPod } from "@synap-core/types/tenancy";
import { configuredPodAdminBase } from "./pod-admin-url.js";

/**
 * The pod-admin app's origin for this pod's origin — where the key-approval
 * pages live (`/approve-agent/:keyId`, `/approve-agents?keys=`). ONE rule: the
 * setup door's review URL and `agentUsers.list`'s `approveUrl` both build on it.
 *
 * The configured console (`POD_ADMIN_URL`) when it is valid — the deploy
 * configuration is authoritative. Otherwise the one naming rule
 * (`consoleHostForPod`, `@synap-core/types/tenancy`, which the installer's
 * `pod_admin_domain_for_domain` follows): `<name>.pod.synap.live` →
 * `admin.<name>.pod.synap.live`, a legacy `pod.<name>.synap.live` →
 * `pod-admin.<name>.synap.live`, a self-hosted `pod.<root>` →
 * `pod-admin.<root>` (or `<sub>.<root>` → `<sub>-admin.<root>`); localhost →
 * the local pod-admin dev server. A host that names no console (a tenant zone
 * itself) is returned unchanged.
 */
export function toPodAdminOrigin(origin: string): string {
  const configured = configuredPodAdminBase();
  if (configured.ok) return configured.base.origin;
  try {
    const u = new URL(origin);
    const host = u.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:4040";
    }
    const consoleHost = consoleHostForPod(host);
    return consoleHost ? `${u.protocol}//${consoleHost}` : origin;
  } catch {
    return origin;
  }
}

/**
 * Where a person approves a pending agent key: the pod-admin app (already
 * Kratos-authed there), not a page on the API origin. Reverse-proxy-safe: the
 * pod's PUBLIC_URL first — the request URL is the internal (often http://) one
 * behind nginx. ONE builder: the setup door's `reviewUrl` and the holder's
 * key-state answer (`/auth/key-state`) both call it.
 */
export function agentApprovalPageUrl(
  requestUrl: string,
  keyId: string,
  agentType: string
): string {
  const origin = process.env.PUBLIC_URL || new URL(requestUrl).origin;
  return `${toPodAdminOrigin(origin)}/approve-agent/${keyId}?agentType=${encodeURIComponent(agentType)}`;
}

/**
 * An access request's review page in pod admin (`/access/requests/<id>`), or
 * null when the pod has no public URL. ONE builder (Access P3):
 * `synap_request_access`'s `reviewUrl` and the refusal that files the request
 * (`refusalWithRequest`) both call it, so an agent always has a link to hand
 * the person.
 */
export function accessRequestReviewUrl(id: string): string | null {
  const origin = process.env.PUBLIC_URL;
  if (!origin) return null;
  try {
    return `${toPodAdminOrigin(origin)}/access/requests/${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

/**
 * The page where a person reads one script an agent filed to run once, pastes
 * the key and approves or refuses (`/script-once/<id>`), or null when the pod
 * has no public URL. ONE builder: the filing route's answer and the room's
 * notice both call it, so the agent and the person land on the same card.
 */
export function scriptOnceReviewUrl(id: string): string | null {
  const origin = process.env.PUBLIC_URL;
  if (!origin) return null;
  try {
    return `${toPodAdminOrigin(origin)}/script-once/${encodeURIComponent(id)}`;
  } catch {
    return null;
  }
}

/**
 * ONE link to a set of pending proposals in pod admin (`/review?ids=<a>,<b>`):
 * the page lists exactly that set and approves what is safe to sweep in one
 * press. The link only narrows a view: every proposal is still read and
 * approved through the person's own floors. Null when the pod has no public
 * URL, the set is empty, or it names more than `REVIEW_SET_MAX_IDS` ids (the
 * page would leave the rest out, so no link is offered).
 */
export function reviewSetUrl(ids: readonly string[]): string | null {
  const origin = process.env.PUBLIC_URL;
  const set = [...new Set(ids)];
  if (!origin || set.length === 0 || set.length > REVIEW_SET_MAX_IDS)
    return null;
  try {
    return `${toPodAdminOrigin(origin)}/review?ids=${set.map(encodeURIComponent).join(",")}`;
  } catch {
    return null;
  }
}

/**
 * An address inside pod admin (`/open/<page>/<id>?change=<id>`, as
 * `proposalOpenPath` builds it) on this pod's pod-admin origin. Null when the
 * pod has no public URL or the path is not a root-relative path.
 */
export function podAdminUrl(path: string): string | null {
  const origin = process.env.PUBLIC_URL;
  if (!origin || !path.startsWith("/") || path.startsWith("//")) return null;
  try {
    return `${toPodAdminOrigin(origin)}${path}`;
  } catch {
    return null;
  }
}

/**
 * ONE link to the pod-admin Review page narrowed to a session
 * (`/review?session=<id>`): where the person answers the questions that session
 * holds. Every door that files a question for the person returns it as
 * `reviewUrl`. Null when the pod has no public URL or the id is empty.
 */
export function sessionReviewUrl(
  sessionId: string | null | undefined
): string | null {
  if (!sessionId) return null;
  return podAdminUrl(`/review?session=${encodeURIComponent(sessionId)}`);
}

/** `{ reviewUrl }` for a spread into a reply, or nothing when there is no link. */
export function sessionReviewUrlField(
  sessionId: string | null | undefined
): { reviewUrl: string } | Record<string, never> {
  const url = sessionReviewUrl(sessionId);
  return url ? { reviewUrl: url } : {};
}

/** An owed provide-a-connection ask the connect page may answer when it connects. */
export interface SourcesConnectAsk {
  readonly sessionId: string;
  readonly expectedLabel: string;
  readonly askFingerprint: string;
}

/**
 * ONE link to the pod-admin place where the person connects an account
 * themselves: the service step of "Add a source"
 * (`/sources/add?step=service&service=<id>`), the page every "connect your
 * <service>" ends on (founder, 23 Dec 2026: one Sources page, no second
 * connect page). NOT `/connect` (that page mints integration keys). The old
 * `/accounts/connect` still answers, as a redirect to this address. `session`,
 * `label`, `fp` name an owed ask, `proposal` an install still to approve and
 * `return` where Back goes (a same-site path only; anything else is dropped).
 * Null when the pod has no public URL.
 */
export function sourcesConnectUrl(p: {
  service: string;
  ask?: SourcesConnectAsk | null;
  proposalId?: string | null;
  returnTo?: string | null;
  /**
   * An https address of the APP that asked, already checked against that
   * app's registered redirect URIs (`connectors/app-return.ts`), and the
   * app's public id. Pod admin checks it again before following it
   * (`connectors.appReturn`): the link alone is never trusted.
   */
  appReturn?: { appId: string; url: string } | null;
}): string | null {
  const q = new URLSearchParams({ step: "service", service: p.service });
  if (p.ask) {
    q.set("session", p.ask.sessionId);
    q.set("label", p.ask.expectedLabel);
    q.set("fp", p.ask.askFingerprint);
  }
  if (p.proposalId) q.set("proposal", p.proposalId);
  const back = p.returnTo;
  if (
    back &&
    back.startsWith("/") &&
    !back.startsWith("//") &&
    !back.startsWith("/\\") &&
    ![...back].some((ch) => ch.charCodeAt(0) < 0x20)
  )
    q.set("return", back);
  else if (p.appReturn) {
    q.set("return", p.appReturn.url);
    q.set("app", p.appReturn.appId);
  }
  return podAdminUrl(`/sources/add?${q.toString()}`);
}

/**
 * Is `origin` (a request's `Origin` header) the pod-admin app of THIS pod?
 * The pages that call the Kratos-cookie decision routes (approve / reject a
 * pending key) live there, so a cookie-authenticated POST from anywhere else
 * is a cross-site request riding the person's session — refused.
 *
 * Accepted: the origin `toPodAdminOrigin` derives from the pod's public
 * origin (the one every approval link is built on), and the configured
 * `POD_ADMIN_URL` when it is valid (a pod whose console has its own host).
 * An absent or `null` origin is never accepted.
 */
export function isPodAdminOrigin(
  origin: string | null | undefined,
  requestUrl: string
): boolean {
  if (!origin || origin === "null") return false;
  let presented: string;
  try {
    presented = new URL(origin).origin;
  } catch {
    return false;
  }
  const allowed = new Set<string>();
  try {
    allowed.add(
      new URL(
        toPodAdminOrigin(process.env.PUBLIC_URL || new URL(requestUrl).origin)
      ).origin
    );
  } catch {
    // An unparsable public URL contributes nothing.
  }
  const configured = configuredPodAdminBase();
  if (configured.ok) allowed.add(configured.base.origin);
  return allowed.has(presented);
}
