/**
 * What ⋯ offers about a goal's Home: give it one, change the one it has (also
 * one this pod cannot draw, or this reader cannot open), or nothing. Unread is
 * nothing: "Give it a Home" would say it has none. PURE.
 */
import type { HomeState } from "../scope-home/model";

export function goalHomeAct(
  home: HomeState["state"]
): "give" | "change" | null {
  if (home === "loading" || home === "failed") return null;
  return home === "unbound" ? "give" : "change";
}
