"use client";

/**
 * The link door of a running frame (a stored page, `html-frame`, or a module
 * cell, `module-frame`): the frame's `synap:navigate` and `synap:surface:open`
 * messages, decided by `handleFrameLink` / `handleFrameOpen`
 * (`html-frame-links.ts`), and the console's own question before another
 * site opens.
 *
 * Another site never opens on the page's word (security review H2, 27 Nov
 * 2026): a page reads the viewer's data over the bridge, and a link was the
 * one way left to carry it out. The console asks "Open a page on <host>?",
 * shows the address it will open (origin and path: the query and fragment
 * the page wrote are cut), and opens it only on the reader's click, which is
 * also what lets the browser open the tab.
 */

import {
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import type { FrameExternalLink } from "@synap-core/types/cell-bridge";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import {
  FRAME_BESIDE_KINDS,
  browserFrameLinkEnv,
  handleFrameConnectSource,
  handleFrameLink,
  handleFrameOpen,
} from "./html-frame-links";
import { frameT } from "./frame-copy";
import { useBeside } from "../../beside/beside-host";
import { BesideInsideContext } from "../../beside/beside-inside";
import { useFrameOwnObject } from "../../lens/frame-own-object";
import { useFrameProject } from "../../lens/frame-project";
import { handleFrameSelection, useFrameSelection } from "./frame-selection";
import { handleFrameDecisions, useFrameDecisions } from "./frame-decisions";

/**
 * The kinds a frame drawn here is told its host opens beside (`besideKinds`,
 * frame contract 64), or undefined where it is told none: no beside host, a
 * map that keeps its own side panel (as the door below), or a frame already
 * inside the beside panel (one slot, never a panel in a panel).
 */
export function useFrameBesideKinds(): readonly string[] | undefined {
  const beside = useBeside();
  const selection = useFrameSelection();
  const inside = useContext(BesideInsideContext);
  if (!beside || inside) return undefined;
  return !selection || selection.opens === "pass"
    ? FRAME_BESIDE_KINDS
    : undefined;
}

/**
 * Listens to the frame's link messages while `live`, and returns the
 * console's confirmation, to render next to the frame.
 */
export function useFrameLinkDoor(
  frameRef: RefObject<HTMLIFrameElement | null>,
  live: boolean,
  run: number
): ReactNode {
  const [asking, setAsking] = useState<FrameExternalLink | null>(null);
  // Inside a beside host, an object the page opens goes beside the page
  // (`handleFrameOpen` asks it first); outside one, the page changes.
  const beside = useBeside();
  const besideOpen = beside?.open;
  // Beside a map that shows its selected node (Data, Engine): a node's click
  // selects it there instead of opening it (`frame-selection.ts`).
  const selection = useFrameSelection();
  // Inside a document edit's frame, what the person staged (contract 54).
  const decisions = useFrameDecisions();
  // Inside a project, a goal the cell opens opens in the project.
  const project = useFrameProject();
  // Drawn as an object's page, that object's own link goes to its normal version.
  const ownObject = useFrameOwnObject();
  const env = useMemo(
    () => ({
      ...browserFrameLinkEnv(setAsking),
      ...(project ? { project } : {}),
      ...(ownObject ? { ownObject } : {}),
      // Beside a map with its own panel, nothing opens beside too: one
      // side panel per screen (an object the map opens changes the page).
      // An object page with a step panel keeps its opens as they were
      // (`opens: "pass"`: the open clears the step first).
      ...(besideOpen && (!selection || selection.opens === "pass")
        ? { beside: besideOpen }
        : {}),
    }),
    [besideOpen, selection, project, ownObject]
  );

  useEffect(() => {
    if (!live) return;
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow ?? null;
      if (selection && handleFrameSelection(event, frame, selection)) return;
      if (decisions && handleFrameDecisions(event, frame, decisions)) return;
      if (handleFrameLink(event, frame, env)) return;
      if (handleFrameConnectSource(event, frame, env)) return;
      handleFrameOpen(event, frame, env);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [frameRef, live, run, env, selection, decisions]);

  const t = frameT();
  return (
    <ConfirmModal
      isOpen={asking !== null}
      onClose={() => setAsking(null)}
      onConfirm={() => {
        if (asking) env.newTab(asking.href);
        setAsking(null);
      }}
      title={t("link.external.title", { host: asking?.host ?? "" })}
      consequence={
        <>
          <p>{t("link.external.body")}</p>
          <p className="mt-2 break-all font-mono type-meta text-foreground">
            {asking?.href}
          </p>
        </>
      }
      confirmLabel={t("link.external.open")}
      confirmColor="primary"
    />
  );
}
