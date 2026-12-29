"use client";

/**
 * The version a document's page shows (`version-address.ts`), read from the
 * page's query and moved by pushing a history entry: Back returns to the
 * version before, and no server page is fetched again (Next keeps
 * `useSearchParams` in step with `history.pushState`, as the beside host
 * relies on for `replaceState`).
 */

import { useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { leaveBy } from "../content/leave-holds";
import {
  parseVersionAddress,
  versionHref,
  type VersionAddress,
} from "./version-address";

export function useVersionAddress(): {
  address: VersionAddress;
  go: (next: VersionAddress) => void;
} {
  const params = useSearchParams();
  const address = parseVersionAddress(params);
  const go = useCallback((next: VersionAddress) => {
    // A version is drawn in place of the body: an editor there may hold it.
    leaveBy(() =>
      window.history.pushState(
        null,
        "",
        versionHref(window.location.href, next)
      )
    );
  }, []);
  return { address, go };
}
