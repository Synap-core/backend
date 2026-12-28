/**
 * The control plane's notice of an accepted invite, tried again.
 *
 * The pod tells its control plane (CP) at once when an invite is accepted; for
 * "Change the owner" that notice also carries WHO OWNS THE POD NOW. When the
 * first try fails (CP down, a refusal), the api queues the same body here and
 * pg-boss retries it with backoff, so the CP is not left with the old owner.
 *
 * Self-contained: the body is built by the api at the moment of the first
 * try (it holds the pod's access projection), so this worker only signs and
 * posts it. A non-2xx answer THROWS, so pg-boss retries; the CP reads the
 * same notice twice as one fact (it finds the invite by token).
 *
 * Only what can succeed later is retried: a network error, a 5xx, a 408 or a
 * 429. Any other refusal (a 404 "invite or pod not found", a 409 "not an
 * ownership invite") is permanent: logged at error and dropped.
 *
 * The CP URL is read at run time (never stored in the job), so a stored job
 * can never point the pod's CP credential at another host, and a changed CP
 * URL is followed.
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";
import { podCpAuthHeaders } from "@synap/database";

const logger = createLogger({ module: "cp-invite-lifecycle-retry" });

export const CP_INVITE_LIFECYCLE_RETRY_QUEUE = "cp-invite-lifecycle-retry";

/** The retries pg-boss makes, spread over about four hours (backoff). */
export const CP_INVITE_LIFECYCLE_RETRY_OPTIONS = {
  retryLimit: 8,
  retryDelay: 30,
  retryBackoff: true,
} as const;

export interface CpInviteLifecycleRetryJobData {
  /** The body the first try sent, as is. */
  body: Record<string, unknown>;
}

const LIFECYCLE_PATH = "/internal/invites/lifecycle";

/** Can this CP answer change on a later try? */
export function isRetryableCpStatus(status: number): boolean {
  return status >= 500 || status === 408 || status === 429;
}

/** The `code` a CP refusal carries, when its body is JSON with one. */
async function cpRefusalCode(res: Response): Promise<string | null> {
  try {
    const parsed = JSON.parse(await res.text()) as { code?: unknown };
    return typeof parsed.code === "string" ? parsed.code : null;
  } catch {
    return null;
  }
}

export async function handleCpInviteLifecycleRetry(
  job: PgBoss.Job
): Promise<void> {
  const data = job.data as CpInviteLifecycleRetryJobData | undefined;
  if (!data?.body) {
    logger.warn({ jobId: job.id }, "malformed job payload, dropped");
    return;
  }
  const cpUrl = controlPlaneBaseUrl();
  // No CP configured any more: nothing to tell.
  if (!cpUrl) return;
  const auth = await podCpAuthHeaders({
    purpose: "invites",
    legacy: "internal-key",
    controlPlaneUrl: cpUrl,
  });
  // No credential on this pod: nothing can ever send it. Not a retry case.
  if (!auth) return;
  const res = await fetch(`${cpUrl}${LIFECYCLE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth.headers },
    body: JSON.stringify(data.body),
  });
  if (!res.ok) {
    if (isRetryableCpStatus(res.status)) {
      throw new Error(`Control Plane ${LIFECYCLE_PATH} answered ${res.status}`);
    }
    logger.error(
      { jobId: job.id, status: res.status, code: await cpRefusalCode(res) },
      "The control plane refused the invite notice for good; not retried"
    );
    return;
  }
  logger.info(
    { jobId: job.id },
    "invite notice delivered to the control plane"
  );
}
