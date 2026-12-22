/**
 * `projects.metadata.hostedOn`: the LINK from a project in this pod to another
 * pod (a team pod), or to ONE project that lives there. A pointer, never a
 * copy (founder, 21 Dec 2026, option A): nothing of the team pod is stored here
 * except what a person or an AI read there and wrote down, so the team pod
 * stays the one authority and enforces who may see it.
 *
 * Two shapes, one field (founder, 21 Dec 2026): with no `projectId` the
 * personal project stands for the WHOLE team pod, which can hold many projects;
 * with a `projectId` it is a project-to-project link across the two pods.
 *
 * `podId` is the hosting pod's Control Plane id, never a URL: the address is
 * derived from it at read time (the CP's `pod_projects` directory does the
 * same), so a renamed or moved pod keeps its links.
 */
import { z } from "zod";

export const HOSTED_ON_KEY = "hostedOn";

export const hostedOnSchema = z
  .object({
    /** The hosting pod's Control Plane id. */
    podId: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/, "podId is a pod id, never a URL"),
    /** The project's id on the hosting pod; absent = the link is to the whole pod. */
    projectId: z.string().uuid().optional(),
    /** The linked thing's name when it was last read: the project's, or the pod's. */
    name: z.string().trim().min(1).max(200),
    /** The project's status when it was last read (a pod link carries none). */
    status: z.enum(["active", "archived", "completed"]).nullable().optional(),
    /** When the link was last confirmed against the hosting pod (ISO). */
    checkedAt: z.string().datetime({ offset: true }),
  })
  .strict();

export type HostedOn = z.infer<typeof hostedOnSchema>;

/**
 * The project's metadata with `hostedOn` set, or removed when `hostedOn` is
 * `null`. Every other key is kept: the update door replaces `metadata` as a
 * whole, so a link written by merging here never erases a neighbour's key.
 * `base` is what the project carries now; `explicit` is a `metadata` the same
 * call passed (it wins over `base`, then `hostedOn` wins over both).
 */
export function mergeHostedOn(
  base: unknown,
  hostedOn: HostedOn | null,
  explicit?: Record<string, unknown>
): Record<string, unknown> {
  const current =
    explicit ??
    (base && typeof base === "object" && !Array.isArray(base)
      ? (base as Record<string, unknown>)
      : {});
  const { [HOSTED_ON_KEY]: _dropped, ...rest } = current;
  return hostedOn === null ? rest : { ...rest, [HOSTED_ON_KEY]: hostedOn };
}

/** The link a project carries, or null when it has none or it is malformed. */
export function readHostedOn(metadata: unknown): HostedOn | null {
  if (!metadata || typeof metadata !== "object") return null;
  const parsed = hostedOnSchema.safeParse(
    (metadata as Record<string, unknown>)[HOSTED_ON_KEY]
  );
  return parsed.success ? parsed.data : null;
}
