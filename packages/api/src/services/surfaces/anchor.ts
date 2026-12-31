/**
 * The object a surface write is for, as its door was handed it. A kind may be
 * named by its slug (what `synap_list_profiles` and `synap_get_profile`
 * answer); the services below the door, and the proposals they file, keep ids
 * only. Every write door asks `resolveSurfaceAnchor` before it judges the key.
 */

import { getDb, ProfileRepository } from "@synap/database";
import type { Profile } from "@synap/database/schema";
import type { SurfaceAnchor } from "@synap-core/types/surfaces";
import { isUuid } from "@synap-core/types/property-render";
import { checkLinkEndpointVisible } from "../../routers/hub-protocol/rest/link-endpoint-visibility.js";
import type { SurfaceRefusal } from "./attach.js";

/**
 * The kinds a person can see under one id or slug, for the find door and the
 * write doors. `profiles` has no VisibilityRule by design: the repository's
 * accessible-profiles read is its floor. In a space's lens that read trusts
 * the space, so a space the person cannot see answers nothing.
 */
export async function visibleKinds(
  userId: string,
  named: { id: string } | { slug: string },
  workspaceId: string | null = null
): Promise<Profile[]> {
  if (
    workspaceId &&
    (await checkLinkEndpointVisible("workspace", workspaceId, userId, null))
  ) {
    return [];
  }
  return new ProfileRepository(await getDb()).getAccessibleProfiles(
    userId,
    workspaceId ?? "",
    "id" in named ? { ids: [named.id] } : { slugs: [named.slug] }
  );
}

const refuse = (
  httpStatus: SurfaceRefusal["httpStatus"],
  error: string
): SurfaceRefusal => ({ status: "refused", httpStatus, error });

const whichKind = (k: Profile): string =>
  `${k.displayName} (${k.workspaceId ? `space ${k.workspaceId}` : "every space"}, id ${k.id})`;

/** The anchor by id, or why the kind it names cannot be one. */
export async function resolveSurfaceAnchor(
  userId: string,
  anchor: SurfaceAnchor
): Promise<{ status: "named"; anchor: SurfaceAnchor } | SurfaceRefusal> {
  if (anchor.kind !== "profile") return { status: "named", anchor };
  const named = anchor.id.trim();
  if (isUuid(named)) {
    // The write floor, not the find rule: a surface still comes off a kind
    // that was since retired.
    return (await checkLinkEndpointVisible("profile", named, userId, null))
      ? refuse(
          404,
          "No kind with this id. Pass the kind's slug, for example task."
        )
      : { status: "named", anchor: { kind: "profile", id: named } };
  }
  const kinds = await visibleKinds(userId, { slug: named });
  if (kinds.length === 0) {
    return refuse(
      404,
      `No kind "${named}" that you can see. Pass the kind's slug, for example task.`
    );
  }
  if (kinds.length > 1) {
    return refuse(
      400,
      `More than one kind is called "${named}": ${kinds.map(whichKind).join("; ")}. Pass the id of one.`
    );
  }
  return { status: "named", anchor: { kind: "profile", id: kinds[0]!.id } };
}
