"use client";

/**
 * The Entities page's MAP (decision 2329f2e0, founder 9 Dec 2026: "whole
 * graph will be shown inside entities page"): every entity the person can
 * read, drawn like Obsidian's graph by the renderer bundle's `entity-graph`
 * cell (it reads `graph.skeleton` through the frame read door, floored to
 * the viewer). One focus: the map fills the region under the header at the
 * window's remaining height; a click on a thing selects it
 * (`mapSelection` of type `entity`, `frame-selection.ts`) and ONE panel on
 * the right (a bottom sheet under 1024 px) names it with the door to its
 * page. Close or Esc clears it. Pod admin draws no graph here (decision
 * c91d26dc): the panel is chrome and doors; the drawing is the bundle's.
 *
 * In one space (the page's Space filter), the map reads in that space's
 * lens; otherwise the viewer's whole floor.
 */

import { Button } from "@heroui/react";
import { X } from "lucide-react";
import Link from "next/link";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { MapSelection } from "@synap-core/types/cell-bridge";

import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { openIn } from "../../../lib/open-in";
import { LG_UP, useMediaQuery } from "../../../lib/use-media-query";
import { useReplaceParams } from "../../../lib/use-replace-params";
import { bundleCellPlacement } from "../../_lib/bundle-cell/placement";
import {
  GraphMapView,
  type GraphMapScope,
} from "../../_lib/graph-cell/graph-cell";
import {
  FILL_MIN_HEIGHT,
  FillBottomGapContext,
  FillMinHeightContext,
  useRemainingHeight,
} from "../../_lib/object/content/fill-height";
import { FrameSelectionProvider } from "../../_lib/object/content/frame-selection";
import { ENTITIES_CATALOGS } from "./copy";

/** What stays under the map on a wide window: the region's own padding. */
const WIDE_GAP = 16;
/** The bottom sheet's share of the window when a thing is selected (a phone). */
const SHEET = 0.4;
/** The map above a phone's sheet: never under this. */
const PHONE_MAP_MIN = 200;

/** The selected thing, named: its title, kind and space, and its page. */
function SelectedEntity({ id, onClose }: { id: string; onClose: () => void }) {
  const t = useT(ENTITIES_CATALOGS);
  const entity = trpc.entities.adminGet.useQuery(
    { id },
    { retry: false, staleTime: 30_000 }
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <h2
          tabIndex={-1}
          data-panel-heading
          className="min-w-0 break-words type-body font-semibold text-foreground outline-none"
        >
          {entity.data
            ? entity.data.contentWithheld
              ? t("graph.private")
              : entity.data.title || t("graph.untitled")
            : entity.isError
              ? t("graph.gone")
              : t("graph.reading")}
        </h2>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={t("graph.close")}
          onPress={onClose}
        >
          <X className="h-4 w-4" />
        </Button>
      </div>
      {entity.data && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 type-meta">
          <dt className="text-foreground/65">{t("graph.kind")}</dt>
          <dd className="font-mono text-foreground">{entity.data.type}</dd>
          <dt className="text-foreground/65">{t("graph.space")}</dt>
          <dd className="text-foreground">
            {entity.data.workspaceName ?? t("graph.podWide")}
          </dd>
        </dl>
      )}
      {entity.isError && (
        <p className="type-meta text-foreground/65">{t("graph.goneBody")}</p>
      )}
      {!entity.isError && (
        <Button
          as={Link}
          href={openIn({ kind: "object", objectKind: "entity", id }).href}
          color="primary"
          radius="md"
          size="sm"
          className="self-start"
        >
          {t("graph.open")}
        </Button>
      )}
    </div>
  );
}

export function EntityGraphView({
  header,
  space,
}: {
  /** The page's header (title and the Map/List switch). */
  header: ReactNode;
  /** One space's lens (the Space filter), else the viewer's whole floor. */
  space: string | null;
}) {
  const t = useT(ENTITIES_CATALOGS);
  const replace = useReplaceParams();
  const wide = useMediaQuery(LG_UP);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const height = useRemainingHeight(rootRef);
  const [selected, setSelected] = useState<string | null>(null);

  const door = useMemo(
    () => ({
      select: (selection: MapSelection | null) =>
        setSelected(selection?.type === "entity" ? selection.id : null),
    }),
    []
  );
  const close = useCallback(() => setSelected(null), []);
  // Esc clears the selection (a key pressed inside the frame is the frame's).
  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected, close]);

  const scope: GraphMapScope = space
    ? { kind: "workspace", id: space }
    : { kind: "pod" };
  // Another lens is another map: no thing of the last one stays selected.
  useEffect(() => setSelected(null), [space]);

  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const placement = bundleCellPlacement(status, "entity-graph");
  const sheetPx = Math.round(
    (typeof window === "undefined" ? 800 : window.innerHeight) * SHEET
  );
  const gap = wide || !selected ? WIDE_GAP : sheetPx + 12;

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-col"
      style={{ height: height ?? "100%" }}
      data-entities-view="map"
    >
      <div className="shrink-0 px-4 pt-5 sm:px-6">{header}</div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <section
          aria-label={t("graph.label")}
          className="min-h-0 min-w-0 flex-1 px-3 pb-3 lg:px-4 lg:pb-4"
        >
          <FillBottomGapContext.Provider value={gap}>
            <FillMinHeightContext.Provider
              value={wide ? FILL_MIN_HEIGHT : PHONE_MAP_MIN}
            >
              <FrameSelectionProvider value={door}>
                <GraphMapView
                  map="entity-graph"
                  placement={placement}
                  onRetry={() => void status.refetch()}
                  door={
                    <Button
                      size="sm"
                      variant="flat"
                      radius="md"
                      onPress={() =>
                        replace((params) => params.set("view", "list"))
                      }
                    >
                      {t("graph.toList")}
                    </Button>
                  }
                  screen
                  scope={scope}
                />
              </FrameSelectionProvider>
            </FillMinHeightContext.Provider>
          </FillBottomGapContext.Provider>
        </section>
        {selected && (
          <aside
            aria-label={t("graph.panel")}
            className={
              wide
                ? "h-full w-[360px] shrink-0 overflow-y-auto border-l border-foreground/10 px-5 pb-10 pt-5"
                : "shrink-0 overflow-y-auto rounded-t-2xl border-t border-foreground/10 bg-content1 px-4 pb-8 pt-4"
            }
            style={wide ? undefined : { height: sheetPx }}
          >
            <SelectedEntity key={selected} id={selected} onClose={close} />
          </aside>
        )}
      </div>
    </div>
  );
}
