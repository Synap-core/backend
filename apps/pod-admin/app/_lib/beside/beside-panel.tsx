"use client";

/**
 * The beside panel (decision f742f9cc, slice one c3e3e60b): one object
 * open next to the page, without leaving it. Its body is the kind's own
 * object view in `BESIDE_FRAME` (never a second drawing of the object);
 * its head is the panel's own: what it holds, Open as a page, Close (Esc),
 * and More (Copy link, and the off switch: "Always open in this tab").
 *
 * Shown when the address names an object (`?beside=`) and the window fits a
 * panel (640 px): beside the page from 1024 px, OVER it from 640 to 1024 px
 * (`overlay`: the page stays under it; Close and Esc dismiss it), founder
 * 18 Dec 2026: side panel by default, always. A phone (under 640 px) shows
 * the page alone; a phone sheet is later work. Its width is fixed.
 *
 * A body that is a page cell (`BesidePage`: the room) tells the panel so
 * (`BesidePageContext`): the panel then draws no head of its own, the cell
 * is the page and the panel keeps only its window controls over it. Full
 * screen (the panel's "Open as a page", its key too) remembers this page, so
 * the full screen's Side panel comes back to it (`page-window.ts`).
 */

import {
  Suspense,
  useCallback,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { addToast } from "@heroui/react";
import { LG_UP, SM_UP, useMediaQuery } from "../../../lib/use-media-query";
import { useT } from "../../../lib/i18n/locale-provider";
import { useConsoleRole } from "../../(admin)/components/side-nav-role";
import { EntityView } from "../../open/_views/entity-view";
import { ChannelView } from "../../open/_views/channel-view";
import { DocumentView } from "../../open/_views/document-view";
import { ViewView } from "../../open/_views/view-view";
import { FillBottomGapContext } from "../object/content/fill-height";
import { SessionBody } from "../object/views/session-body";
import { GoalObject } from "../object/views/goal-object";
import { ProcessObject } from "../object/views/process-object";
import { openPath } from "../../open/open-shell";
import { TimePanel } from "../object/time/time-panel";
import {
  BESIDE_PARAM,
  besideObject,
  parseBesideParam,
  type BesideTarget,
} from "./beside-model";
import {
  BESIDE_FRAME,
  BesidePageContext,
  BesideRetryContext,
  type BesidePageWindow,
} from "./beside-frame";
import { rememberBesideReturn } from "../object/views/page-window";
import { markFullScreen } from "./room-arrival-model";
import { BesideHost, useBeside } from "./beside-host";
import { BesideInsideContext } from "./beside-inside";
import { CATALOGS } from "./copy";
import { BesidePanel, type BesidePlacement } from "./beside-panel-view";
import { useBesideToggle } from "./beside-switch";

export type { BesidePlacement } from "./beside-panel-view";

/**
 * The panel's slot. `useSearchParams` sits under Suspense (Next renders the
 * page without it until the address is known): nothing shows until then.
 */
/**
 * A receiver page (`/open/*`, `/proposal/*`: outside the console shell)
 * with its beside host and panel: a room one of its doors opens reads
 * beside it, as in the console. Turning the switch off is offered only to a
 * reader with the console (`canSwitchOff`): its side nav turns it back on
 * (the same choice, per person).
 */
export function ReceiverBeside({
  email,
  canSwitchOff,
  children,
}: {
  email: string | undefined;
  canSwitchOff: boolean;
  children: ReactNode;
}) {
  return (
    <BesideHost email={email} canSwitchOff={canSwitchOff}>
      <div className="flex">
        <div className="min-w-0 flex-1">{children}</div>
        <BesideSlot placement="page" />
      </div>
    </BesideHost>
  );
}

export function BesideSlot({ placement }: { placement: BesidePlacement }) {
  return (
    <Suspense fallback={null}>
      <BesideFromAddress placement={placement} />
    </Suspense>
  );
}

function BesideFromAddress({ placement }: { placement: BesidePlacement }) {
  const door = useBeside();
  const params = useSearchParams();
  const fits = useMediaQuery(SM_UP);
  const docked = useMediaQuery(LG_UP);
  const target = parseBesideParam(params?.get(BESIDE_PARAM));
  if (!door || !target || !fits) return null;
  return (
    <LiveBesidePanel target={target} placement={placement} overlay={!docked} />
  );
}

function LiveBesidePanel({
  target,
  placement,
  overlay,
}: {
  target: BesideTarget;
  placement: BesidePlacement;
  /** Over the page, not beside it (640 to 1024 px). */
  overlay: boolean;
}) {
  const door = useBeside()!;
  const router = useRouter();
  const t = useT(CATALOGS);
  // Try again mounts the body anew: its reads, which failed, run again.
  const [attempt, setAttempt] = useState(0);
  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const about = besideObject(target);
  const page = openPath(about.kind, about.id);
  // The body is a page cell: it says so while it is mounted (`BesidePage`).
  const [pageBody, setPageBody] = useState(false);
  const register = useCallback(() => {
    setPageBody(true);
    return () => setPageBody(false);
  }, []);

  // Full screen: the object's page, remembering this one (its address, the
  // panel in it) for the full screen's Side panel.
  const openPage = useCallback(() => {
    try {
      rememberBesideReturn(
        window.sessionStorage,
        about.kind,
        about.id,
        window.location.href
      );
    } catch {
      // No storage: Side panel opens it beside Home instead.
    }
    // Asked for: the room's full page stays full (`room-arrival.ts`).
    try {
      markFullScreen(window.sessionStorage, about.kind, about.id);
    } catch {
      // No storage: the page may open beside again.
    }
    router.push(page);
  }, [about.kind, about.id, page, router]);
  const close = door.close;
  const pageWindow = useMemo<BesidePageWindow>(
    () => ({ onClose: close, onFullScreen: openPage, register }),
    [close, openPage, register]
  );

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      addToast({ title: t("panel.linkCopied"), color: "default" });
    } catch {
      // A refused clipboard write never says "Copied".
      addToast({ title: t("panel.copyFailed"), color: "danger" });
    }
  };

  const toggle = useBesideToggle()!;

  return (
    <BesidePanel
      target={target}
      placement={placement}
      overlay={overlay}
      on={door.on}
      canSwitchOff={door.canSwitchOff}
      takeFocus={door.consumeFocus}
      pageBody={pageBody}
      onClose={door.close}
      onOpenPage={openPage}
      onCopyLink={() => void copyLink()}
      onToggle={toggle}
    >
      <BesidePageContext.Provider value={pageWindow}>
        <BesideRetryContext.Provider value={retry}>
          <BesideInsideContext.Provider value>
            <BesideBody
              key={`${target.kind}:${target.id}:${attempt}`}
              target={target}
            />
          </BesideInsideContext.Provider>
        </BesideRetryContext.Provider>
      </BesidePageContext.Provider>
    </BesidePanel>
  );
}

/** The panel body's own bottom padding (`py-5`): what a filling body leaves. */
const PANEL_BOTTOM_GAP = 20;

/**
 * The kind's own object view, in the panel's frame. A document or a view
 * fills the panel down to its foot. A whiteboard too: its canvas lays itself
 * out by its own width (a size container, under 600 px the phone's layout),
 * so it works at the panel's.
 */
function BesideBody({ target }: { target: BesideTarget }) {
  const role = useConsoleRole();
  switch (target.kind) {
    case "entity":
      return <EntityView id={target.id} frame={BESIDE_FRAME} />;
    case "session":
      return <SessionBody id={target.id} frame={BESIDE_FRAME} />;
    case "track":
      return <GoalObject id={target.id} frame={BESIDE_FRAME} />;
    case "playbook":
      return (
        <ProcessObject
          id={target.id}
          frame={BESIDE_FRAME}
          viewerIsPodAdmin={role === "admin"}
        />
      );
    case "channel":
      return <ChannelView id={target.id} frame={BESIDE_FRAME} />;
    case "document":
      return (
        <FillBottomGapContext.Provider value={PANEL_BOTTOM_GAP}>
          <DocumentView id={target.id} frame={BESIDE_FRAME} />
        </FillBottomGapContext.Provider>
      );
    case "view":
      return (
        <FillBottomGapContext.Provider value={PANEL_BOTTOM_GAP}>
          <ViewView id={target.id} frame={BESIDE_FRAME} />
        </FillBottomGapContext.Provider>
      );
    case "time":
      return <TimePanel documentId={target.id} />;
  }
}
