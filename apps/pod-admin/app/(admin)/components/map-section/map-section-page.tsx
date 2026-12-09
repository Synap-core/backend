"use client";

/**
 * Data and Engine as map-centred pages (founder, 9 Dec 2026, decision
 * 573c6a88; approved preview baa01864). The page is a View on the fill
 * layout with one inspector (page grammar): the section's map, a cell of
 * the pod's renderer bundle (`data-map`, `engine-map`), fills the main
 * region at the window's full remaining height; ONE panel on the right
 * (~360 px) holds the section at rest, or the node the person selected on
 * the map. Close or Esc returns the panel to rest. Under 1024 px the panel
 * is a bottom sheet under the map, raised or lowered by its handle.
 *
 * The map tells the page what was selected with messages a frame already
 * sends (`frame-selection.ts`): a context-update naming a `mapSelection`,
 * or a process's open from the engine map. The panel reads the SAME op the
 * map draws (`data.kinds` / `engine.map`, through the frame read door, as
 * the map's cell) for the node's links: one floor for both.
 *
 * Inside a space or a project (`?scope=workspace:<id>` / `project:<id>`,
 * the parameter its sidebar rows carry, `scope-nav/scope.ts`), the map and
 * the panel read in that scope: the space's lens, or the project's (one map
 * of its spaces, `CELL_BRIDGE_PROJECT_MERGED_OPS`), and the panel says the
 * scope with a door back to the whole pod.
 *
 * Pod admin draws no map here (decision c91d26dc): the panel is chrome,
 * lists and doors; the drawing is the bundle's.
 */

import { Button } from "@heroui/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { MapSelection } from "@synap-core/types/cell-bridge";

import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { LG_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { bundleCellPlacement } from "../../../_lib/bundle-cell/placement";
import { GraphMapView } from "../../../_lib/graph-cell/graph-cell";
import {
  FillBottomGapContext,
  FILL_MIN_HEIGHT,
  FillMinHeightContext,
  fillHeightOf,
  scrolledAround,
} from "../../../_lib/object/content/fill-height";
import { FrameSelectionProvider } from "../../../_lib/object/content/frame-selection";
import { PageHeader, PageShell } from "../page-header";
import { useSectionDashboard } from "../section-hub";
import { en as hubEn, fr as hubFr } from "../section-hub-copy";
import { en, fr } from "./copy";
import { PanelRest, PanelSelected, ScopedRest } from "./map-panel";
import { scopeOf } from "../scope-nav/scope";
import {
  mapAnswerOf,
  mapReadInput,
  panelStateOf,
  type MapRead,
  type MapScope,
  type MapSectionId,
} from "./map-panel-model";

const CATALOGS = { en, fr };
const HUB_CATALOGS = { en: hubEn, fr: hubFr };

const MAP_OF = { data: "data-map", engine: "engine-map" } as const;

/** The bottom sheet's share of the window, lowered and raised (preview: 42% / 82%). */
const SHEET = { low: 0.42, tall: 0.82 } as const;
/** What stays under the map on a wide window: the region's own padding. */
const WIDE_GAP = 16;
/** The map above a phone's sheet: as short as its region, never under this. */
const PHONE_MAP_MIN = 160;

/**
 * The page's height: the window under where it starts (a banner above it,
 * the member preview's, shortens it), followed as the window resizes.
 */
export function useRemainingHeight(ref: {
  current: HTMLElement | null;
}): number | undefined {
  const [h, setH] = useState<number | undefined>(undefined);
  useEffect(() => {
    const measure = () => {
      const el = ref.current;
      if (!el) return;
      setH(
        fillHeightOf({
          top: el.getBoundingClientRect().top,
          scrolled: scrolledAround(el),
          viewport: window.innerHeight,
          gap: 0,
          min: 0,
        })
      );
    };
    measure();
    window.addEventListener("resize", measure);
    const Observer = globalThis.ResizeObserver;
    const parent = ref.current?.parentElement ?? null;
    const observer = Observer && parent ? new Observer(measure) : null;
    if (observer && parent) observer.observe(parent);
    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [ref]);
  return h;
}

/** The window's height, followed as it resizes (0 before mount). */
function useWindowHeight(): number {
  const [h, setH] = useState(0);
  useEffect(() => {
    const read = () => setH(window.innerHeight);
    read();
    window.addEventListener("resize", read);
    return () => window.removeEventListener("resize", read);
  }, []);
  return h;
}

/** The scope this page reads in, from its address. */
function useMapScope(): MapScope {
  const pathname = usePathname() ?? "";
  const search = useSearchParams();
  const scope = scopeOf(pathname, search);
  return scope ? { kind: scope.kind, id: scope.id } : { kind: "pod" };
}

/** The scope's name, from the reads its sidebar already made (cached). */
function useScopeName(scope: MapScope): string | null {
  const STALE = { retry: false, staleTime: 30_000 } as const;
  const id = scope.kind === "pod" ? "" : scope.id;
  const ws = trpc.workspaces.adminGet.useQuery(
    { id },
    { ...STALE, enabled: scope.kind === "workspace" }
  );
  const proj = trpc.projects.get.useQuery(
    { id },
    { ...STALE, enabled: scope.kind === "project" }
  );
  if (scope.kind === "workspace") return ws.data?.name ?? null;
  if (scope.kind === "project") return proj.data?.project.name ?? null;
  return null;
}

export function MapSectionPage({ id }: { id: MapSectionId }) {
  const t = useT(CATALOGS);
  const scope = useMapScope();
  const scopeName = useScopeName(scope);
  const th = useT(HUB_CATALOGS);
  const dash = useSectionDashboard(id);
  const wide = useMediaQuery(LG_UP);
  const windowHeight = useWindowHeight();
  const [tall, setTall] = useState(false);
  const [selection, setSelection] = useState<MapSelection | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const height = useRemainingHeight(rootRef);
  // A change made from the panel (a row, Close) moves focus to the panel's
  // new heading, so a keyboard keeps its place; a click on the map keeps
  // focus in the map.
  const focusNext = useRef(false);

  const select = useCallback((next: MapSelection | null) => {
    setSelection(next);
    panelRef.current?.scrollTo?.({ top: 0 });
  }, []);
  const door = useMemo(() => ({ select }), [select]);
  const selectFromPanel = useCallback(
    (next: MapSelection | null) => {
      focusNext.current = true;
      select(next);
    },
    [select]
  );
  const close = useCallback(() => selectFromPanel(null), [selectFromPanel]);
  useEffect(() => {
    if (!focusNext.current) return;
    focusNext.current = false;
    panelRef.current
      ?.querySelector<HTMLElement>("[data-panel-heading]")
      ?.focus();
  }, [selection]);

  // Esc returns the panel to rest (a key pressed inside the map's frame
  // stays the frame's: the panel's Close is the door there).
  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, close]);

  // Another scope is another map: no node of the last one stays selected.
  const scopeKey = scope.kind === "pod" ? "pod" : `${scope.kind}:${scope.id}`;
  useEffect(() => {
    setSelection(null);
  }, [scopeKey]);

  const map = MAP_OF[id];
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const placement = bundleCellPlacement(status, map);
  const cellKey = placement.state === "cell" ? placement.cellKey : null;
  // The op the map draws, read as the map's own cell in the same lens.
  const answer = trpc.surfaces.frameRead.useQuery(
    mapReadInput(id, cellKey ?? "", scope),
    { enabled: cellKey !== null, staleTime: 30_000, retry: false }
  );
  const mapRead: MapRead = useMemo(() => {
    // No Synap plan: no map to read (its place says so); nothing failed.
    if (placement.state === "absent") return { state: "absent" };
    if (answer.data !== undefined) {
      const read = mapAnswerOf(id, answer.data);
      return read ? { state: "ready", value: read } : { state: "failed" };
    }
    if (answer.isError || placement.state === "failed")
      return { state: "failed" };
    return { state: "loading" };
  }, [answer.data, answer.isError, placement.state, id]);
  const panel = panelStateOf({ section: id, selection, map: mapRead });

  if (dash.pages.length === 0) {
    // Only reachable in an admin's member preview: the proxy refuses a
    // member this page. Say so rather than draw an empty map.
    return (
      <PageShell>
        <PageHeader title={dash.title} description={dash.about} />
        <p className="text-[13px] text-foreground/65">
          {th("empty.member", { section: dash.title })}
        </p>
      </PageShell>
    );
  }

  const sheet = tall ? SHEET.tall : SHEET.low;
  // The map's frame takes the window's height under its top, less this.
  const gap = wide ? WIDE_GAP : Math.round((windowHeight || 800) * sheet) + 12;

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 flex-col lg:flex-row"
      style={{ height: height ?? "100%" }}
      data-map-page={id}
    >
      <section
        aria-label={t("map.label")}
        className="min-h-0 min-w-0 flex-1 p-3 lg:p-4"
      >
        <FillBottomGapContext.Provider value={gap}>
          <FillMinHeightContext.Provider
            value={wide ? FILL_MIN_HEIGHT : PHONE_MAP_MIN}
          >
            <FrameSelectionProvider value={door}>
              <GraphMapView
                map={map}
                placement={placement}
                onRetry={() => void status.refetch()}
                screen
                scope={scope}
              />
            </FrameSelectionProvider>
          </FillMinHeightContext.Provider>
        </FillBottomGapContext.Provider>
      </section>
      <aside
        ref={panelRef}
        aria-label={t("panel.label")}
        className={
          wide
            ? "h-full w-[360px] shrink-0 overflow-y-auto border-l border-foreground/10 px-5 pb-10 pt-5"
            : "shrink-0 overflow-y-auto rounded-t-2xl border-t border-foreground/10 bg-content1 px-4 pb-8"
        }
        style={wide ? undefined : { height: `${Math.round(sheet * 100)}dvh` }}
      >
        {!wide && (
          <div className="sticky top-0 z-10 -mx-4 flex justify-center bg-content1 pb-1 pt-2">
            <Button
              size="sm"
              variant="light"
              radius="full"
              className="h-6 min-w-12"
              aria-label={tall ? t("sheet.lower") : t("sheet.raise")}
              aria-expanded={tall}
              onPress={() => setTall((v) => !v)}
            >
              <span
                className="block h-1 w-9 rounded-full bg-foreground/25"
                aria-hidden
              />
            </Button>
          </div>
        )}
        {panel.mode === "rest" && scope.kind !== "pod" ? (
          <ScopedRest
            section={id}
            scope={scope}
            name={scopeName}
            dash={dash}
            answer={mapRead.state === "ready" ? mapRead.value : null}
            unmapped={panel.unmapped}
            onRetryMap={() => void answer.refetch()}
          />
        ) : panel.mode === "rest" ? (
          <PanelRest
            section={id}
            dash={dash}
            unmapped={panel.unmapped}
            onRetryMap={() => void answer.refetch()}
          />
        ) : (
          <PanelSelected
            state={panel}
            dash={dash}
            onSelect={selectFromPanel}
            onClose={close}
            onRetry={() => void answer.refetch()}
            scope={scope}
          />
        )}
      </aside>
    </div>
  );
}
