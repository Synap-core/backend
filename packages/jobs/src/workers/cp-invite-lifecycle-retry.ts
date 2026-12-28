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
 */
import type PgBoss from "pg-boss";
import { createLogger } from "@synap-core/core";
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
  /** The CP base URL the first try used. */
  cpUrl: string;
  /** The body the first try sent, as is. */
  body: Record<string, unknown>;
}

const LIFECYCLE_PATH = "/internal/invites/lifecycle";

export async function handleCpInviteLifecycleRetry(
  job: PgBoss.Job
): Promise<void> {
  const data = job.data as CpInviteLifecycleRetryJobData | undefined;
  if (!data?.cpUrl || !data.body) {
    logger.warn({ jobId: job.id }, "malformed job payload, dropped");
    return;
  }
  const auth = await podCpAuthHeaders({
    purpose: "invites",
    legacy: "internal-key",
    controlPlaneUrl: data.cpUrl,
  });
  // No credential on this pod: nothing can ever send it. Not a retry case.
  if (!auth) return;
  const res = await fetch(`${data.cpUrl}${LIFECYCLE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth.headers },
    body: JSON.stringify(data.body),
  });
  if (!res.ok) {
    throw new Error(`Control Plane ${LIFECYCLE_PATH} answered ${res.status}`);
  }
  logger.info(
    { jobId: job.id },
    "invite notice delivered to the control plane"
  );
}
