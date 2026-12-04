"use client";

/**
 * "Open beside": the drawer an object a frame opens is drawn in, next to the
 * frame (a space map on a space or project page, a dashboard, any page or
 * cell), so the reader keeps the map (founder, 3 Dec 2026; field report
 * fcf19316 §11 #23). The policy and the door are `frame-open-beside.ts`;
 * every frame's link door reads it (`frame-link-door.tsx`).
 *
 * The drawer is the console's one side panel (`DetailDrawer`); its body is
 * the object's OWN page, the one `/open/<kind>/<id>` draws, in a third frame
 * (`BESIDE_FRAME`: no card, no crumbs, the rail under the body), so the two
 * never draw the object apart. Its head names the kind and leads to the full
 * page. Closing it (✕, Esc, the backdrop) gives the focus back to the frame
 * that asked (`createBesideDoor`).
 *
 * The object pages themselves are `object-beside-body.tsx`, loaded on the
 * first open.
 *
 * Mounted once per console page that holds frames: the console shell
 * (`AdminShell`) and the `/open` receiver (`OpenSurface`).
 */

import dynamic from "next/dynamic";
import { useMemo, useState, type ReactNode } from "react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import { DetailDrawer } from "../../(admin)/components/detail-drawer";
import { PageSkeleton } from "../../(admin)/components/page-header";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { ExitLink } from "../../../lib/exit-link";
import { openIn } from "../../../lib/open-in";
import { frameT } from "../../_lib/object/content/frame-copy";
import {
  BesideDoorContext,
  createBesideDoor,
  type BesideTarget,
} from "../../_lib/object/content/frame-open-beside";

// The object pages load when an object is first opened beside a frame, not
// with every console page.
const BesideObject = dynamic(
  () => import("./object-beside-body").then((m) => m.BesideObject),
  { loading: () => <PageSkeleton rows={3} /> }
);

/** Provides the door to every frame below, and draws the drawer. */
export function ObjectBesideProvider({ children }: { children: ReactNode }) {
  // The object stays drawn while the drawer plays its exit: closing only
  // turns `open` off.
  const [state, setState] = useState<{
    target: BesideTarget | null;
    open: boolean;
  }>({ target: null, open: false });
  const door = useMemo(
    () =>
      createBesideDoor((next) =>
        setState((prev) =>
          next ? { target: next, open: true } : { ...prev, open: false }
        )
      ),
    []
  );
  const { target, open } = state;
  const viewerIsPodAdmin = useConsoleRole() === "admin";
  const t = frameT();
  return (
    <BesideDoorContext.Provider value={door}>
      {children}
      <DetailDrawer
        isOpen={open}
        onClose={door.close}
        size="xl"
        title={
          target ? resolveObjectNoun(target.kind, ambientCatalogLocale()) : ""
        }
        headerRight={
          target ? (
            <ExitLink
              exit={openIn({
                kind: "object",
                objectKind: target.kind,
                id: target.id,
              })}
              label={t("beside.fullPage")}
            />
          ) : undefined
        }
      >
        {target && (
          // Keyed per object: a second open never inherits the first's state.
          <BesideObject
            key={`${target.kind}:${target.id}`}
            target={target}
            viewerIsPodAdmin={viewerIsPodAdmin}
          />
        )}
      </DetailDrawer>
    </BesideDoorContext.Provider>
  );
}
