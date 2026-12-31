/**
 * A fresh pod's ONE plain work space (founder, 17 Dec 2026 ~17:45Z: "a fresh
 * pod gets ONE plain general space at install ("Général"/"General", by
 * locale), so a first save never fails"; finding 86b0b2c3). A pod used to
 * start with the Pod Admin console only (D7), and an AI's first linked
 * capture had nowhere legal to land.
 *
 * Created only when the pod has NEVER held a domain space (an archived one
 * counts: a person who archived their spaces chose that). The pod-admin
 * console, operational and agent spaces are not domain spaces
 * (`isDomainHomeWorkspace`, the one predicate). So it is never a twin, never
 * comes back after a person archives it, and needs no marker: once it
 * exists, the pod holds a domain space. (Deleted for good with no other
 * space left, it is made again at the next boot: a first save never fails.)
 *
 * Plain: no template, no bento, no kinds (no heavy base pack, founder). Pod
 * visible, so every pod admin and member can reach it; its owner is the pod
 * owner. The name follows the pod's content language (`pod-content-language.ts`);
 * a fresh pod takes its owner's language first. No active space can hold it
 * already: the pod has no domain space, and system spaces carry their own
 * names ("Pod Admin").
 */
import { newSpaceSeat } from "./seat-role-write.js";
import { randomUUID } from "crypto";
import { eq } from "drizzle-orm";
import { users } from "../schema/users.js";
import { workspaces, workspaceMembers } from "../schema/workspaces.js";
import { isDomainHomeWorkspace } from "./workspace-home.js";
import { resolveLocale } from "@synap-core/types/i18n";
import { claimPodContentLanguage } from "./pod-content-language.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- any drizzle handle (db / tx)
type Executor = any;

/** The general space's name in a language (stored data, not a label). */
export function generalSpaceName(locale: string | null | undefined): string {
  return (locale ?? "").toLowerCase().startsWith("fr") ? "Général" : "General";
}

/**
 * What `ensureGeneralSpace` makes, as a query can find it: both locale names,
 * the `personal` type and the pod-visible setting it inserts (it sets no
 * `systemSlug`, and must not: a system space is hidden elsewhere). The ONE
 * identity of "the plain General space", so onboarding's count of a person's
 * own spaces (`countNonSystemSpaces`) leaves it out.
 */
export const GENERAL_SPACE_NAMES: readonly string[] = [
  generalSpaceName("en"),
  generalSpaceName("fr"),
];
export const GENERAL_SPACE_TYPE = "personal" as const;
export const GENERAL_SPACE_VISIBILITY = "pod_visible" as const;

/** Has the pod ever held a domain space (archived included)? */
export async function podHasDomainSpace(executor: Executor): Promise<boolean> {
  const rows: Array<{
    workspaceType: string | null;
    systemSlug: string | null;
    settings: unknown;
  }> = await executor
    .select({
      workspaceType: workspaces.workspaceType,
      systemSlug: workspaces.systemSlug,
      settings: workspaces.settings,
    })
    .from(workspaces);
  return rows.some((ws) =>
    isDomainHomeWorkspace({
      workspaceType: ws.workspaceType,
      systemSlug: ws.systemSlug,
      settings: (ws.settings ?? null) as {
        surfaceClass?: string | null;
        systemSlug?: string | null;
      } | null,
    })
  );
}

export interface EnsureGeneralSpaceResult {
  /** The space created now; null when the pod already held a domain space. */
  workspaceId: string | null;
  created: boolean;
}

export async function ensureGeneralSpace(
  executor: Executor,
  input: { ownerId: string }
): Promise<EnsureGeneralSpaceResult> {
  if (await podHasDomainSpace(executor))
    return { workspaceId: null, created: false };
  const owner = await executor.query.users.findFirst({
    where: eq(users.id, input.ownerId),
    columns: { locale: true },
  });
  // A pod that never held a domain space is a fresh pod: it takes its owner's
  // language as its content language, unless someone chose one already
  // (founder decision D2: an existing pod never gets here, so it stays as is).
  const language = await claimPodContentLanguage(
    executor,
    resolveLocale([owner?.locale ?? ""])
  );
  const workspaceId = randomUUID();
  await executor.insert(workspaces).values({
    id: workspaceId,
    ownerId: input.ownerId,
    name: generalSpaceName(language),
    workspaceType: GENERAL_SPACE_TYPE,
    settings: { workspaceVisibility: GENERAL_SPACE_VISIBILITY },
  });
  await executor.insert(workspaceMembers).values({
    workspaceId,
    userId: input.ownerId,
    ...newSpaceSeat("owner"),
  });
  return { workspaceId, created: true };
}
