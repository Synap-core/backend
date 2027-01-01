/**
 * Onboarding start — the pod's server reads (plan v1 §1 Gate, §2.1, §2.2; A5).
 *
 * Four jobs, each one door:
 *   - `listBundledStarts`   the starts, read from the BUNDLED templates package
 *                           (`meta.start`): no network, so a self-hosted pod
 *                           lists them offline.
 *   - `isStartDue`          when onboarding is due (the pure rule).
 *   - `readCloudAnswers`    the cloud pull of the person's answers. Four states
 *                           that are never folded together: an EMPTY answer
 *                           and a FAILED read are different facts.
 *   - `gatherStartFacts`    what the server observed, for the pure model
 *                           (`@synap-core/types/onboarding/start`) to decide.
 */

import { z } from "zod";
import {
  and,
  drizzleSql,
  eq,
  GENERAL_SPACE_NAMES,
  GENERAL_SPACE_TYPE,
  GENERAL_SPACE_VISIBILITY,
  getDb,
  inArray,
  isNull,
  podCpAuthHeaders,
  readControlPlaneLink,
  workspaces,
} from "@synap/database";
import { projects, tools } from "@synap/database/schema";
import { createLogger } from "@synap-core/core";
import { listWorkspaceTemplates } from "@synap-core/workspace-templates";
import { presenceWaysIn } from "@synap-core/types/presence";
import type {
  StartFacts,
  StartValues,
} from "@synap-core/types/onboarding/start";
import { AccessContext, scopedDb } from "../access/index.js";
import {
  toolNotMethodRowWhere,
  toolNotRetiredWhere,
} from "./tools/visibility.js";
import { presenceFactorCounts } from "./presence/proof.js";
import { countConnectedAgentKeys } from "../routers/api-keys.js";
import { controlPlaneBaseUrl } from "@synap-core/core/control-plane-url";

const logger = createLogger({ module: "onboarding-start" });

// ── Starts (bundled, offline) ──────────────────────────────────────────────

/** `meta.start` (plan §2.0). Read defensively: older bundles carry none. */
const startDeclarationSchema = z.object({
  order: z.number().int(),
  label: z.string().min(1),
  promise: z.string().min(1),
  suggestFor: z.array(z.string()).default([]),
  profile: z.string().min(1),
  views: z.array(z.string().min(1)).min(1).max(3),
  example: z.array(z.record(z.string(), z.unknown())).default([]),
  firstSession: z.object({ title: z.string(), goal: z.string() }).optional(),
  starters: z.array(z.string()).default([]),
});

export interface StartCard extends z.infer<typeof startDeclarationSchema> {
  /** The template slug: the start's identity. */
  slug: string;
  icon: string;
}

export function listBundledStarts(): StartCard[] {
  const out: StartCard[] = [];
  for (const template of listWorkspaceTemplates()) {
    const raw = (template.meta as { start?: unknown }).start;
    if (raw === undefined) continue;
    const parsed = startDeclarationSchema.safeParse(raw);
    if (!parsed.success) {
      // A declared-but-broken start is a catalog defect: say so, never offer it.
      logger.warn(
        { slug: template.meta.slug },
        "meta.start is invalid — not offered"
      );
      continue;
    }
    out.push({
      ...parsed.data,
      slug: template.meta.slug,
      icon: template.meta.icon,
    });
  }
  return out.sort((a, b) => a.order - b.order);
}

// ── When onboarding is due (§1 Gate) ───────────────────────────────────────

export function isStartDue(input: {
  isPodAdmin: boolean;
  journeyStatus: string | null;
  hasStartValues: boolean;
  nonSystemSpaceCount: number;
}): boolean {
  if (!input.isPodAdmin) return false;
  const open =
    input.journeyStatus === "offered" ||
    input.journeyStatus === "active" ||
    input.journeyStatus === "paused";
  // "Existing pods with spaces never see onboarding": an `offered` row can be
  // made by an unrelated values write, so an open journey only counts once it
  // is a start journey (`values.start`) or the pod is still empty.
  if (open) return input.hasStartValues || input.nonSystemSpaceCount === 0;
  if (input.journeyStatus === null) return input.nonSystemSpaceCount === 0;
  return false; // completed, dismissed
}

/**
 * The spaces a person made or chose: not archived, not a system space, and not the
 * plain General space every fresh pod is born with (`ensureGeneralSpace`: founder,
 * 17 Dec 2026, "so a first save never fails"; it stays plain, 20 Dec). Counting it
 * made a fresh pod read as "already has spaces", so onboarding never started.
 * General is found by what `ensureGeneralSpace` inserts (`GENERAL_SPACE_NAMES`,
 * type, pod-visible), not by a `systemSlug`: a system space is hidden elsewhere.
 */
export async function countNonSystemSpaces(): Promise<number> {
  const db = await getDb();
  const [row] = await db
    .select({ n: drizzleSql<number>`count(*)::int` })
    .from(workspaces)
    .where(
      and(
        isNull(workspaces.archivedAt),
        isNull(workspaces.systemSlug),
        drizzleSql`${workspaces.settings}->>'systemSlug' is null`,
        drizzleSql`not coalesce(${inArray(workspaces.name, [...GENERAL_SPACE_NAMES])} and ${workspaces.workspaceType} = ${GENERAL_SPACE_TYPE} and ${workspaces.settings}->>'workspaceVisibility' = ${GENERAL_SPACE_VISIBILITY}, false)`
      )
    );
  return row?.n ?? 0;
}

// ── The cloud pull (§2.1) ──────────────────────────────────────────────────

const answersSchema = z
  .object({
    start: z.string().optional(),
    workingOn: z.string().optional(),
    identity: z.array(z.string()).optional(),
    tools: z.array(z.string()).optional(),
    answeredAt: z.string().optional(),
  })
  .strip();

const cpAnswersSchema = z.object({
  v: z.literal(1),
  owner: z.object({
    email: z.string().nullable(),
    adminEmail: z.string().nullable().optional(),
  }),
  answers: answersSchema.nullable(),
  experiments: z.record(z.string(), z.string()).nullable().optional(),
});

export type CloudAnswers = z.infer<typeof answersSchema>;

export type CloudState =
  | {
      status: "ok";
      answers: CloudAnswers;
      experiments: Record<string, string> | null;
    }
  | { status: "empty" }
  | { status: "not-linked" }
  | { status: "failed"; reason: CloudFailure };

export type CloudFailure =
  | "link-unreadable"
  | "not-enrolled"
  | "credential"
  | "unreachable"
  | "refused"
  | "unknown-pod"
  | "server-error"
  | "invalid";

const failed = (reason: CloudFailure): CloudState => ({
  status: "failed",
  reason,
});

const sameEmail = (a: string | null | undefined, b: string) =>
  !!a && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Pull the owner's answers from this pod's Control Plane. Pure read: safe to
 * repeat. Answers apply ONLY to the pod's owner (`owner.email` or
 * `owner.adminEmail`, case-insensitive): any other viewer reads `empty`.
 */
export async function readCloudAnswers(
  viewerEmail: string
): Promise<CloudState> {
  let link: Awaited<ReturnType<typeof readControlPlaneLink>>;
  try {
    link = await readControlPlaneLink();
  } catch (err) {
    logger.warn({ err }, "control-plane link unreadable");
    return failed("link-unreadable");
  }
  if (!link) return { status: "not-linked" };

  const cpUrl = (link.url ?? controlPlaneBaseUrl() ?? "")
    .trim()
    .replace(/(?<!\/)\/+$/, "");
  if (!cpUrl) return { status: "not-linked" };

  let auth: Awaited<ReturnType<typeof podCpAuthHeaders>>;
  try {
    auth = await podCpAuthHeaders({
      purpose: "onboarding",
      legacy: "internal-key",
      controlPlaneUrl: cpUrl,
    });
  } catch (err) {
    logger.warn({ err }, "pod credential unusable for the onboarding pull");
    return failed("credential");
  }
  // The CP refuses the legacy key on this endpoint (403): only a pod JWT works.
  if (!auth || auth.via !== "pod-jwt") return failed("not-enrolled");

  let res: Response;
  try {
    res = await fetch(`${cpUrl}/internal/onboarding-answers`, {
      headers: auth.headers,
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    logger.warn({ err }, "CP unreachable for the onboarding pull");
    return failed("unreachable");
  }
  if (!res.ok) {
    return failed(
      res.status === 401 || res.status === 403
        ? "refused"
        : res.status === 404
          ? "unknown-pod"
          : "server-error"
    );
  }

  const parsed = cpAnswersSchema.safeParse(await res.json().catch(() => null));
  if (!parsed.success) return failed("invalid");

  const { owner, answers, experiments } = parsed.data;
  const isOwner =
    sameEmail(owner.email, viewerEmail) ||
    sameEmail(owner.adminEmail, viewerEmail);
  if (!isOwner || !answers) return { status: "empty" };
  return { status: "ok", answers, experiments: experiments ?? null };
}

// ── Facts for the pure model (§2.2) ────────────────────────────────────────

/** When a question nobody could be asked reads as passed. */
const NEVER_ASKED = new Date(0).toISOString();

/**
 * The values as the steps read them. A pod whose templates declare no start
 * cannot ask the first question, so it counts as passed there: setup goes on
 * to the next step instead of stopping on an empty page. "The apps you trust" is no longer asked
 * during setup (founder, 29 Dec 2026): approving an app lives in Settings.
 * Nothing on the pod ever marks that step, so it counts as passed once the
 * first question is answered; otherwise a journey could never complete. What
 * is stored is not changed.
 */
export function startValuesForSteps(
  values: StartValues | null,
  startsOffered: number
): StartValues | null {
  const intent =
    values?.intent ??
    (startsOffered === 0
      ? { slug: "", source: "here" as const, at: NEVER_ASKED }
      : null);
  if (!intent) return values;
  return {
    v: 1,
    ...values,
    intent,
    apps: values?.apps ?? { at: intent.at },
  };
}

export async function gatherStartFacts(input: {
  userId: string;
  values: StartValues | null;
  journeyStatus: string | null;
  /** `countNonSystemSpaces()`: the caller counts, the gate reads it too. */
  spacesCount: number;
}): Promise<StartFacts> {
  // The secure-access step is done once the owner holds two ways in. A
  // failed count is null, never 0 and never "two": the step stays open and
  // its page shows the failure.
  let waysIn: number | null = null;
  try {
    waysIn = presenceWaysIn(await presenceFactorCounts(input.userId));
  } catch (err) {
    logger.warn({ err }, "could not count the owner's ways in");
  }
  // Tools and projects, through the access layer's own predicates (the same
  // floors `tools.list` and `projects.list` apply), never raw cross-scope
  // SQL. A failed read is null, never 0: an EMPTY pod and a FAILED read are
  // different facts, and only a count above zero marks a step done.
  const access = AccessContext.from({ userId: input.userId });
  const db = await getDb();
  let toolsInstalled: number | null = null;
  try {
    const [row] = await db
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(tools)
      .where(
        and(
          scopedDb(access).predicate(tools),
          toolNotRetiredWhere(),
          toolNotMethodRowWhere()
        )
      );
    toolsInstalled = row?.n ?? 0;
  } catch (err) {
    logger.warn({ err }, "could not count the tools installed on the pod");
  }
  let projectsCount: number | null = null;
  try {
    const [row] = await db
      .select({ n: drizzleSql<number>`count(*)::int` })
      .from(projects)
      .where(
        and(
          scopedDb(access).predicate(projects),
          eq(projects.userId, input.userId)
        )
      );
    projectsCount = row?.n ?? 0;
  } catch (err) {
    logger.warn({ err }, "could not count the person's projects");
  }
  // Connected AIs: the SAME keys and predicate `apiKeys.list` marks
  // `connectedAgent` with. Null on failure, never 0.
  let agentsConnected: number | null = null;
  try {
    agentsConnected = await countConnectedAgentKeys(input.userId);
  } catch (err) {
    logger.warn({ err }, "could not count the AIs connected for the person");
  }
  return {
    values: startValuesForSteps(input.values, listBundledStarts().length),
    waysIn,
    toolsInstalled,
    projectsCount,
    spacesCount: input.spacesCount,
    agentsConnected,
    journeyStatus: input.journeyStatus,
  };
}

// ── The write: deep merge (§2.2) ───────────────────────────────────────────

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Objects merge key by key, recursively; arrays and scalars are replaced. */
export function deepMerge(
  base: Record<string, unknown>,
  patch: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    out[k] =
      isPlain(v) && isPlain(out[k])
        ? deepMerge(out[k] as Record<string, unknown>, v)
        : v;
  }
  return out;
}
