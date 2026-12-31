"use client";

/**
 * A stored HTML page, RUNNING: the author's scripts execute in an isolated
 * frame, and the page can read live pod objects through the read-only bridge,
 * answered by THE frame read door (`surfaces.frameRead`, `frame-read-door`)
 * with the viewer's own permissions, checked against what the page (or the
 * HTML cell) declares. The contract — sandbox, policy,
 * allowed reads, the in-frame `window.synap.query` — is the shared leaf
 * `@synap-core/types/cell-bridge`; its header holds the security model and
 * what it does NOT cover.
 *
 *   <iframe sandbox="allow-scripts" allow="" referrerpolicy="no-referrer"
 *           srcdoc={policy meta + SDK + page}>
 *
 * Never `allow-same-origin` (the page would share the console's origin),
 * never a `src` URL (the page is text read through `documents.get`), never
 * inlined into the console's DOM. A page that navigates its frame away (a
 * second `load`) is torn down and the bridge closed with it; the reader can
 * run it again.
 */

import { Button, Tab, Tabs } from "@heroui/react";
import { Maximize2 } from "lucide-react";
import {
  CELL_FRAME_MAX_BYTES,
  CELL_FRAME_SANDBOX,
  createCellBridgeHost,
  frameNetworkCodeRefusal,
  frameUsesTokens,
  parseCellFrameMessage,
  resetFrameChannel,
  type CellBridgeEventLike,
  type CellFrameErrorReason,
  type CellBridgeTarget,
  type CellFrameReview,
  type SurfaceContext,
  frameTokensCss,
  wrapHtmlForFrame,
} from "@synap-core/types/cell-bridge";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useTheme } from "next-themes";
import { trpc } from "../../../../lib/trpc";
import { formatTimeOfDay, humanizeBytes } from "../../../../lib/format";
import { personThemeFrameCss } from "../../../../lib/theme-frame";
import { useThemeFrameCss } from "../../../../lib/use-theme-frame-css";
import { SectionCard } from "../../../(admin)/components/section-card";
import { StatusPill } from "../../../(admin)/components/status-pill";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import type { BridgeClient } from "./html-bridge-reads";
import {
  frameReadFor,
  frameReviewKey,
  frameSurfaceKey,
  frameSurfaceOfKey,
  reviewLens,
  type FrameSurface,
} from "./frame-read-door";
import { frameT } from "./frame-copy";
import {
  createKeptPageReads,
  type KeptPageReads,
  type KeptPageState,
} from "./kept-page-reads";
import { FrameNeedsInput } from "./frame-needs-input";
import { useFrameLinkDoor } from "./frame-link-door";
import { useFrameHotkeyDoor, useFrameHotkeys } from "./frame-hotkey-door";
import { withWidgetCompat } from "./widget-compat";
import {
  frameBrandCss,
  frameContextAnswer,
  useFrameContext,
  type FrameAnchor,
} from "./use-frame-context";
import { useConsoleLocale } from "../../../../lib/i18n/locale-provider";
import type { PreparedContent } from "./markdown-model";
import { FillRegionContext, useFillHeight } from "./fill-height";
import {
  FIT_CARD,
  fitHeightFrom,
  fitHeightStart,
  rememberFitHeight,
  type FitSize,
  withFitHeight,
} from "./fit-height";

/**
 * A page that is not run, said as a state: a mark, one short line, the host's
 * door, and (for the author) the technical reason behind "Why". Never a
 * sentence of hostnames in the reader's line.
 */
export function NotRun({
  mark,
  line,
  why,
  action,
}: {
  mark: string;
  line: string;
  why?: string | null;
  action?: ReactNode;
}) {
  const t = frameT();
  return (
    <div className="flex flex-col items-start gap-2 rounded-lg bg-content2 px-3 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <StatusPill kind="unknown" label={mark} />
        <p className="text-small text-foreground/85">{line}</p>
      </div>
      {action}
      {why && (
        <details className="text-tiny text-foreground/65">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40">
            {t("refused.why")}
          </summary>
          <p className="mt-1 max-w-prose">{why}</p>
        </details>
      )}
    </div>
  );
}

/**
 * What the frame element paints behind a page. A page that wears the reader's
 * theme (it reads the host's tokens, and the host handed them in) paints its
 * own themed base in the frame (`CELL_FRAME_THEMED_BASE`), so the element
 * paints nothing: until 7 Dec 2026 it painted white under every page, and a
 * themed card's pale text sat on that white in the dark console. A page that
 * reads no token was written for a browser's plain white page: it keeps the
 * white, or its default black text would sit on the dark console.
 */
export function frameBackdrop(themed: boolean): "bg-transparent" | "bg-white" {
  return themed ? "bg-transparent" : "bg-white";
}

/** The sandboxed element itself. Presentational: no bridge, no data. */
export function SandboxedFrame({
  srcDoc,
  title,
  frameRef,
  onLoad,
  fill = false,
  reads,
  themed = false,
  height,
}: {
  srcDoc: string;
  title: string;
  frameRef?: Ref<HTMLIFrameElement>;
  onLoad?: () => void;
  /** Fill its box (the page shown full size) instead of the inline height. */
  fill?: boolean;
  /**
   * What the frame's reads are answered as (`document:<id>`, `cell:<key>`),
   * or `none` when nothing answers them: a mark on the element, so a page
   * that runs live and a preview that reads nothing can be told apart.
   */
  reads?: string;
  /** The page wears the reader's theme: the element paints no white under it (`frameBackdrop`). */
  themed?: boolean;
  /** A height of its own (a frame that fits its page, `fit-height`) instead of the inline height. */
  height?: number;
}) {
  const backdrop = frameBackdrop(themed);
  const ring = `rounded-lg ${backdrop} ring-1 ring-inset ring-foreground/10`;
  return (
    <iframe
      ref={frameRef}
      title={title}
      data-frame-reads={reads}
      data-frame-themed={themed ? "" : undefined}
      srcDoc={srcDoc}
      sandbox={CELL_FRAME_SANDBOX}
      allow=""
      referrerPolicy="no-referrer"
      onLoad={onLoad}
      style={!fill && height !== undefined ? { height } : undefined}
      className={
        fill
          ? `block h-full w-full ${backdrop}`
          : height !== undefined
            ? `block w-full ${ring}`
            : `block h-[min(80vh,900px)] min-h-[420px] w-full ${ring}`
      }
    />
  );
}

/**
 * The message handler of one running page, wired to pod admin's read door:
 * every read goes to THE frame read door as `surface` (none: the page reads
 * nothing). Pure of React: `HtmlFrame` runs it, tests drive it with a fake
 * window and a recording client.
 */
export function createPageFrameHost(options: {
  frameWindow: () => CellBridgeTarget | null;
  client: BridgeClient;
  surface: FrameSurface | null;
  /** The page's space: a cell's reads run in it (a page reads in its own). */
  workspaceId: string | null;
  context?: () => Promise<SurfaceContext>;
  /**
   * The page is not approved yet (a kept cell version, previewed): the leaf's
   * review mode answers its reads from sample data unless the person opted
   * in, and then the door reads carry that opt-in (`review-mode.ts`).
   */
  review?: CellFrameReview;
  /** This load's kept reads (`kept-page-reads.ts`): absent, every read asks the pod. */
  kept?: KeptPageReads | null;
}): (event: CellBridgeEventLike) => Promise<void> {
  const review = options.review;
  return createCellBridgeHost({
    frameWindow: options.frameWindow,
    // Named in the leaf's read-budget warning (observe only).
    ...(options.surface
      ? { surfaceLabel: frameSurfaceKey(options.surface) }
      : {}),
    read: frameReadFor(
      options.client,
      options.surface,
      {
        workspaceId: options.workspaceId,
        ...reviewLens(review),
      },
      null,
      review ? null : options.kept
    ),
    ...(options.context ? { context: options.context } : {}),
    ...(review ? { review } : {}),
  });
}

/**
 * A page running in its frame, with the bridge answering its reads. A page
 * that loads code from the network is NOT run: the frame policy names no
 * remote origin (decision R3), so that code would never load and the frame
 * would sit blank. The reader is told why instead, next to the host's door
 * (`refusedAction`: the source, or the page's own door); the author reads the
 * same sentence in the document's diagnostics (`network_code`).
 */
export function HtmlFrame({
  html,
  workspaceId,
  title,
  refusedAction,
  fullSize,
  fill = false,
  bridge = true,
  anchor,
  surface,
  review,
  fit = false,
}: {
  html: string;
  /** The page's space: the lens every read is stamped with. */
  workspaceId: string | null;
  /**
   * What the frame draws, as the frame read door names it: the stored page
   * (`{kind: "document", id}`) or the HTML cell (`{kind: "cell", typeKey}`).
   * Every read goes to the door as it; without one the page reads nothing.
   */
  surface?: FrameSurface | null;
  title: string;
  /**
   * What the page is about (its document, or the record a kind's HTML card
   * draws): the page's `window.synap.context()` and its project's brand,
   * written after the console's tokens; a record is also the widget host's
   * `context.entityId` (`widget-compat`). Absent: no context, the console's
   * tokens only.
   */
  anchor?: FrameAnchor | null;
  /** The door shown beside the reason when the page is not run. */
  refusedAction?: ReactNode;
  /** The box the section's Full size button shows full screen. */
  fullSize?: FullSize;
  /**
   * The page IS the page's body (its own `/open` page, full size by default):
   * the box takes the window's height left under it and the frame fills it,
   * as in the Full size state, with no ring around it.
   */
  fill?: boolean;
  /**
   * Answer the page's pod reads (default). `false` runs the page with NO
   * bridge: a preview of something nobody has approved yet (a proposal)
   * draws, but reads nothing of the viewer's pod.
   */
  bridge?: boolean;
  /**
   * A page not approved yet, run in REVIEW MODE (`review-mode.ts`): its
   * reads answered from the host's sample data unless the person chose "Run
   * with my data", and no link leaves it. Its sandbox is already the review
   * one (scripts only).
   */
  review?: CellFrameReview | null;
  /**
   * The frame takes its page's own height, capped, instead of the inline
   * height (`fit-height`): `true` = a record's card (`FIT_CARD`), or the
   * sizes to fit with (`FIT_PAGE`, a page a record opens on). Not with `fill`.
   */
  fit?: boolean | FitSize;
}) {
  const client = trpc.useUtils().client;
  const fitSize: FitSize | null = fit === true ? FIT_CARD : fit || null;
  const fits = fitSize !== null && !fill;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  // The box: measured when it fills, and the element Full size shows full
  // screen when the section offers it.
  const boxRef = useRef<HTMLDivElement | null>(null);
  const fullSizeBox = fullSize?.boxRef;
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      boxRef.current = el;
      if (fullSizeBox) fullSizeBox.current = el;
    },
    [fullSizeBox]
  );
  const loads = useRef(0);
  const [run, setRun] = useState(0);
  const [left, setLeft] = useState(false);
  // The page said it cannot go on (`SynapWidget.error`), and why. It holds for
  // the document that said it: a new run, or a new srcdoc (a record to draw
  // arrived), clears it.
  const [ended, setEnded] = useState<{
    run: number;
    srcDoc: string;
    reason?: CellFrameErrorReason;
  } | null>(null);
  // The console's query cache keeps a page's answers between visits
  // (`kept-page-reads.ts`). Running a page does not depend on it: under a
  // host with no cache (a render outside the console's providers) the page
  // runs as before and keeps nothing.
  const queryClient = useContext(QueryClientContext) ?? null;
  // What this load learned from refreshing the answers it drew from memory.
  const [kept, setKept] = useState<KeptPageState>({ state: "fresh" });
  // The reader is in the page (the pointer went over it, or focus into it):
  // a changed answer then waits for "Show" instead of running the page under
  // them. A sandboxed page's scroll never reaches this host, so the pointer
  // stands for it.
  const touched = useRef(false);
  // This run's kept reads, one per frame load (`run`): the bridge effect may
  // run again for the same frame (its context, its space) and keeps them.
  const keptRun = useRef<{ run: number; reads: KeptPageReads } | null>(null);
  // Run the page again: a new frame load (a new element: `key={run}`), whose
  // own load is its first, with kept reads that hand out what this run just
  // fetched with no refresh (`freshSince`).
  const freshSince = useRef<number | undefined>(undefined);
  const runAgain = useCallback(() => {
    freshSince.current = keptRun.current?.reads.startedAt;
    loads.current = 0;
    touched.current = false;
    setKept({ state: "fresh" });
    setRun((n) => n + 1);
  }, []);
  const refusal = useMemo(() => frameNetworkCodeRefusal(html), [html]);
  // `links`: a clicked link is handed to this host (below) and never navigates
  // the frame itself, which would load pod admin inside the sandbox.
  // A card written for the widget host gets its `SynapWidget` here (a preview,
  // with no bridge, also gets a sample entity): see `widget-compat`.
  // `tokens`: the console's own `--synap-*` values, so a page drawn with
  // `var(--synap-…)` wears the reader's theme (`frameTokensCss`). Read again
  // when the console's theme changes, which runs the page again.
  const { resolvedTheme } = useTheme();
  // A new theme file runs the page again, as a mode change does.
  const themeCss = useThemeFrameCss();
  // A preview with no bridge reads nothing of the pod: no context either.
  const context = useFrameContext(
    bridge ? anchor : null,
    resolvedTheme === "dark" ? "dark" : "light",
    useConsoleLocale()
  );
  const brand = frameBrandCss(context);
  // `themed`: the console hands its tokens in and the page draws with them,
  // so the page wears the reader's theme: the frame writes its themed base
  // (`wrapHtmlForFrame`), the widget compat writes no light palette, and the
  // element paints no white under it (`frameBackdrop`).
  // ⌘K inside the page opens the console's command bar (`frame-hotkey-door`).
  const hotkeys = useFrameHotkeys();
  // A card written for the widget host asks its context for the record it
  // draws: the anchor, when the page is about a record (a kind's HTML card on
  // that record's page, `CellByKey`), with the space it reads in.
  const widgetEntityId = anchor?.kind === "entity" ? anchor.id : null;
  const { srcDoc, themed } = useMemo(() => {
    // A page's content is read in the browser, never on the server; the
    // guard keeps a server render from touching `document`.
    const tokens =
      typeof document === "undefined"
        ? undefined
        : frameTokensCss(document.styleSheets, getComputedStyle(document.body));
    const wearsTheme = Boolean(tokens) && frameUsesTokens(html);
    return {
      themed: wearsTheme,
      srcDoc: wrapHtmlForFrame(
        withWidgetCompat(fits ? withFitHeight(html) : html, {
          sample: !bridge,
          themed: wearsTheme,
          context: { entityId: widgetEntityId, workspaceId },
        }),
        {
          links: true,
          hotkeys,
          // The project's brand, after the console's tokens (contract v3).
          brand,
          tokens,
          // The person's theme, between the two (`frameTokensWithBrand`).
          themeCss: personThemeFrameCss(
            resolvedTheme === "dark" ? "dark" : "light"
          ),
        }
      ),
    };
    // `resolvedTheme` is not read here: `getComputedStyle` reads its effect.
  }, [
    html,
    bridge,
    resolvedTheme,
    themeCss,
    brand,
    hotkeys,
    widgetEntityId,
    workspaceId,
    fits,
  ]);
  const answerContext = useMemo(() => frameContextAnswer(context), [context]);
  // A new srcdoc (the theme, the brand) is a new first load, not the page
  // leaving: count loads again from it.
  const waiting = context.state === "loading";
  // In a bounded region the box stretches instead (`FillRegionContext`).
  const stretch = useContext(FillRegionContext) && fill;
  // Measured once the box is drawn (not while the context loads, the page
  // left or it is refused: then there is no box), so its first measure sees it.
  const fillHeight = useFillHeight(
    boxRef,
    fill && !fullSize?.isFull && !waiting && !left && !refusal
  );
  // A new srcdoc replaces the document in this same iframe: forget the old
  // document's reply port (it dies with it) in the commit that sets the new
  // one, before the new document can say hello, so no answer is posted down
  // a dead port and the new document's hello is the one that is kept.
  useLayoutEffect(() => {
    const frame = frameRef.current?.contentWindow;
    if (frame) resetFrameChannel(frame);
  }, [srcDoc]);
  useEffect(() => {
    loads.current = 0;
  }, [srcDoc, waiting]);

  // The surface by value: a caller's new but equal object keeps the bridge.
  const surfaceKey = surface ? frameSurfaceKey(surface) : null;
  // Review mode by value; the sample read is the caller's stable function.
  const reviewKey = frameReviewKey(review);
  const reviewRef = useRef(review);
  reviewRef.current = review;
  // The door every read of this frame goes to, as a mark on the frame.
  const reads = bridge && surfaceKey ? surfaceKey : "none";
  useEffect(() => {
    if (!bridge || left || refusal) return;
    const readAs = surfaceKey ? frameSurfaceOfKey(surfaceKey) : null;
    // A stored page or an HTML cell keeps its answers between visits; a
    // review never does (`kept-page-reads.ts`).
    const keeps =
      queryClient &&
      readAs &&
      (readAs.kind === "document" || readAs.kind === "cell") &&
      !reviewKey;
    if (keeps && queryClient && keptRun.current?.run !== run) {
      keptRun.current = {
        run,
        reads: createKeptPageReads(queryClient, {
          freshSince: freshSince.current,
        }),
      };
    }
    const keptReads = keeps ? (keptRun.current?.reads ?? null) : null;
    // A kept read the pod now refuses: run the page again, so it reads the
    // refusal instead of the dropped answer. A changed answer: run it again
    // with the new answers, unless the reader is working in it ("Show").
    const unsubscribe = keptReads?.subscribe(() => {
      const next = keptReads.state();
      if (
        next.state === "refused" ||
        (next.state === "changed" && !touched.current)
      ) {
        runAgain();
      } else {
        setKept(next);
      }
    });
    const host = createPageFrameHost({
      frameWindow: () => frameRef.current?.contentWindow ?? null,
      client,
      surface: readAs,
      workspaceId,
      context: answerContext,
      ...(reviewKey && reviewRef.current ? { review: reviewRef.current } : {}),
      kept: keptReads,
    });
    const onMessage = (event: MessageEvent) => void host(event);
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
      unsubscribe?.();
    };
  }, [
    client,
    queryClient,
    runAgain,
    workspaceId,
    surfaceKey,
    bridge,
    left,
    refusal,
    run,
    answerContext,
    reviewKey,
  ]);

  // The pointer over the frame, or focus going into it: the reader is in the
  // page. Per frame element (`run`).
  useEffect(() => {
    const frame = frameRef.current;
    const onEnter = () => {
      touched.current = true;
    };
    const onBlur = () => {
      if (document.activeElement === frameRef.current) touched.current = true;
    };
    frame?.addEventListener("pointerenter", onEnter);
    window.addEventListener("blur", onBlur);
    return () => {
      frame?.removeEventListener("pointerenter", onEnter);
      window.removeEventListener("blur", onBlur);
    };
  }, [run, left, refusal, waiting]);
  // The link door and the "open this" intent: the page asks, the reader's
  // browser follows (or not; another site only after the console asked,
  // `frame-link-door`). They answer with or without the data bridge: a
  // preview with no bridge has links too, and an unanswered click would be a
  // dead link.
  // In review no link leaves the page: the door does not listen.
  const linkDoor = useFrameLinkDoor(
    frameRef,
    !left && !refusal && !reviewKey,
    run
  );
  useFrameHotkeyDoor(frameRef, !left && !refusal, run);

  // A fitting frame takes the height its page posts (`fit-height`), only from
  // its own frame's window. It starts at the height the last frame drawing the
  // same thing took, so a list of the same card does not jump as each loads.
  const fitKey = surfaceKey;
  const [fitHeight, setFitHeight] = useState(() =>
    fitHeightStart(fitKey, fitSize?.initial)
  );
  useEffect(() => {
    if (!fits || left || refusal) return;
    const onMessage = (event: MessageEvent) => {
      const height = fitHeightFrom(
        event,
        frameRef.current?.contentWindow,
        fitSize?.max
      );
      if (height === null) return;
      rememberFitHeight(fitKey, height);
      setFitHeight(height);
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [fits, fitKey, fitSize?.max, left, refusal, run]);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      const frame = frameRef.current?.contentWindow;
      if (!frame || event.source !== frame || event.origin !== "null") return;
      const message = parseCellFrameMessage(event.data);
      if (message?.type === "synap:error")
        setEnded({ run, srcDoc, reason: message.reason });
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [run, srcDoc]);
  const stopped = ended?.run === run && ended.srcDoc === srcDoc ? ended : null;

  if (refusal) {
    const t = frameT();
    return (
      <NotRun
        mark={t("refused.mark")}
        line={t("refused.line")}
        why={refusal}
        action={refusedAction}
      />
    );
  }
  // The context is read before the frame is built, so the page runs once,
  // already in its brand (a rebuilt srcdoc would reload, and so tear down, it).
  if (context.state === "loading") {
    return fits ? (
      <div
        aria-busy="true"
        style={{ height: fitHeight }}
        className="w-full rounded-lg bg-content2"
      />
    ) : (
      <div
        aria-busy="true"
        className={`${stretch ? "min-h-0 flex-1" : "h-[min(80vh,900px)] min-h-[420px]"} w-full rounded-lg bg-content2`}
      />
    );
  }
  // The two reasons that are no failure, drawn as a module cell's are
  // (`ModuleFrameEnd`).
  if (!left && stopped?.reason === "needs-subject")
    return <FrameNeedsInput door={refusedAction} />;
  if (!left && stopped?.reason === "not-drawn") {
    const t = frameT();
    return (
      <NotRun
        mark={t("renderer.refused.mark")}
        line={t("renderer.declined.line")}
        action={refusedAction}
      />
    );
  }
  if (left || stopped) {
    return (
      <ResourceRowError
        message={frameT()(left ? "left.line" : "renderer.failed.step.stopped")}
        onRetry={() => {
          loads.current = 0;
          setRun((n) => n + 1);
          setLeft(false);
        }}
      />
    );
  }
  // The frame sits in a box the section's Full size button shows full
  // screen. The box, not the frame, goes full screen: the frame is neither
  // moved nor remounted, so the page keeps its state and its bridge, and the
  // frame's own `allow=""` stays as it is. A filling page wears the same
  // full-size box, at the height left under it in the window.
  const filled = Boolean(fullSize?.isFull) || fill;
  return (
    <div
      ref={setBox}
      data-frame-fill={fill ? "" : undefined}
      style={fillHeight === undefined ? undefined : { height: fillHeight }}
      className={`${filled ? `relative h-full w-full ${frameBackdrop(themed)}` : "relative"}${stretch ? " min-h-0 flex-1" : ""}`}
    >
      <SandboxedFrame
        key={run}
        frameRef={frameRef}
        title={title}
        srcDoc={srcDoc}
        fill={filled}
        reads={reads}
        themed={themed}
        height={fits ? fitHeight : undefined}
        onLoad={() => {
          // The srcdoc's own load is the first; any later one is the frame
          // leaving for another address.
          loads.current += 1;
          if (loads.current > 1) setLeft(true);
        }}
      />
      {linkDoor}
      <KeptMark state={kept} quiet={fits} onRun={runAgain} />
    </div>
  );
}

/**
 * Where a page drawn from kept answers stands, as a mark in the corner of its
 * box: updating, couldn't refresh (Retry), or newer data waiting (Show).
 * Nothing when the page is fresh. A fitted card (`quiet`) says only what
 * needs the reader: its updates are not marked.
 */
export function KeptMark({
  state,
  quiet = false,
  onRun,
}: {
  state: KeptPageState;
  quiet?: boolean;
  onRun: () => void;
}) {
  if (state.state === "fresh" || state.state === "refused") return null;
  if (state.state === "refreshing" && quiet) return null;
  const t = frameT();
  // The console's time-of-day door: the reader's own clock style, as the
  // console's timestamps and backup times read (22 Dec 2026 dogfood: "10:10 PM"
  // beside a page reading "22:11").
  const time = "since" in state ? formatTimeOfDay(new Date(state.since)) : "";
  return (
    <div
      role="status"
      data-kept-state={state.state}
      className="absolute bottom-3 right-3 flex items-center gap-2 rounded-lg bg-content1/95 px-2 py-1 ring-1 ring-foreground/10"
    >
      {state.state === "refreshing" && (
        <StatusPill kind="unknown" label={t("kept.refreshing", { time })} />
      )}
      {state.state === "failed" && (
        <>
          <StatusPill kind="stale" label={t("kept.failed", { time })} />
          <Button size="sm" variant="light" onPress={onRun}>
            {t("kept.retry")}
          </Button>
        </>
      )}
      {state.state === "changed" && (
        <>
          <StatusPill kind="unknown" label={t("kept.changed")} />
          <Button size="sm" variant="light" onPress={onRun}>
            {t("kept.show")}
          </Button>
        </>
      )}
    </div>
  );
}

/** The frame's box and whether it is the screen's full-screen element now. */
export type FullSize = {
  boxRef: RefObject<HTMLDivElement | null>;
  isFull: boolean;
};

/**
 * Full size for a running page: the browser's own full screen (Esc leaves
 * it), on the box around the frame. `isFull` follows the browser, so leaving
 * by Esc or by the browser's own control puts the frame back inline.
 */
export function useFullSize(): FullSize & { enter: () => void } {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const onChange = () =>
      setIsFull(
        boxRef.current !== null && document.fullscreenElement === boxRef.current
      );
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  const enter = useCallback(() => {
    const box = boxRef.current;
    if (!box || typeof box.requestFullscreen !== "function") return;
    void box.requestFullscreen().catch(() => {
      // Refused (no full screen in this browser or frame): the page stays inline.
    });
  }, []);
  return { boxRef, isFull, enter };
}

export type HtmlPageView = "page" | "source";

/** The page or its source, as the toggle chose. */
export function HtmlPageBody({
  view,
  html,
  bytes,
  tooLarge,
  workspaceId,
  source,
  title,
  sourceBody,
  onShowSource,
  fullSize,
  fill,
  bridge,
  anchor,
  surface,
  fit,
}: (
  | {
      view: "source";
      source: PreparedContent;
      /** How the console draws escaped source (`ContentBody`). */
      sourceBody: (prepared: PreparedContent) => ReactNode;
    }
  | {
      /** The page: it needs no source (its "View source" asks the host). */
      view: "page";
      source?: PreparedContent;
      sourceBody?: (prepared: PreparedContent) => ReactNode;
    }
) & {
  html: string;
  bytes: number;
  tooLarge: boolean;
  workspaceId: string | null;
  title: string;
  onShowSource?: () => void;
  fullSize?: FullSize;
  /** `HtmlFrame`'s `fill`: the page is its own page's body, full size. */
  fill?: boolean;
  /** `HtmlFrame`'s `bridge`: `false` for a page nobody has approved yet. */
  bridge?: boolean;
  /** `HtmlFrame`'s `anchor`: what the page is about. */
  anchor?: FrameAnchor | null;
  /** `HtmlFrame`'s `surface`: what its reads are asked as. */
  surface?: FrameSurface | null;
  /** `HtmlFrame`'s `fit`: the frame takes its page's height. */
  fit?: boolean | FitSize;
}) {
  if (view === "source") return <>{sourceBody(source)}</>;
  const t = frameT();
  const viewSource = onShowSource && (
    <Button size="sm" variant="flat" radius="md" onPress={onShowSource}>
      {t("viewSource")}
    </Button>
  );
  if (tooLarge) {
    return (
      <NotRun
        mark={t("tooLarge.mark")}
        line={t("tooLarge.line", {
          size: humanizeBytes(bytes),
          max: humanizeBytes(CELL_FRAME_MAX_BYTES),
        })}
        action={viewSource}
      />
    );
  }
  return (
    <HtmlFrame
      html={html}
      workspaceId={workspaceId}
      title={title}
      refusedAction={viewSource}
      fullSize={fullSize}
      fill={fill}
      bridge={bridge}
      anchor={anchor}
      surface={surface}
      fit={fit}
    />
  );
}

/** A stored page as an object-page section: Page by default, Source a toggle away. */
export function HtmlPageSection({
  title,
  html,
  bytes,
  tooLarge,
  workspaceId,
  source,
  sourceBody,
  footer,
  initialView = "page",
  anchor,
  fit,
}: {
  title: string;
  html: string;
  bytes: number;
  tooLarge: boolean;
  workspaceId: string | null;
  source: PreparedContent;
  sourceBody: (prepared: PreparedContent) => ReactNode;
  /** Under the body (the "showing part of it" note for a cut source). */
  footer?: (view: HtmlPageView) => ReactNode;
  initialView?: HtmlPageView;
  /** What the page is about (its document): its context and brand. */
  anchor?: FrameAnchor | null;
  /** The frame takes its page's height (`HtmlFrame`'s `fit`). */
  fit?: boolean | FitSize;
}) {
  const [view, setView] = useState<HtmlPageView>(initialView);
  const t = frameT();
  const fullSize = useFullSize();
  // Full size is offered only where a page runs: not for its source, a page
  // too large to run, or one that loads code from the network.
  const runs = useMemo(
    () => !tooLarge && !frameNetworkCodeRefusal(html),
    [html, tooLarge]
  );
  const tabs = (
    <Tabs
      size="sm"
      aria-label={t("toggle.aria")}
      selectedKey={view}
      onSelectionChange={(key) => setView(key as HtmlPageView)}
      classNames={{
        tabList: "bg-foreground/[0.04] rounded-lg",
        tab: "type-meta",
      }}
    >
      <Tab key="page" title={t("toggle.page")} />
      <Tab key="source" title={t("toggle.source")} />
    </Tabs>
  );
  return (
    <SectionCard
      variant="flat"
      title={title}
      actions={
        <div className="flex items-center gap-2">
          {view === "page" && runs && (
            <Button
              size="sm"
              variant="light"
              radius="md"
              startContent={<Maximize2 aria-hidden size={14} />}
              onPress={fullSize.enter}
            >
              {t("fullSize")}
            </Button>
          )}
          {tabs}
        </div>
      }
    >
      <HtmlPageBody
        view={view}
        html={html}
        bytes={bytes}
        tooLarge={tooLarge}
        workspaceId={workspaceId}
        source={source}
        title={title}
        sourceBody={sourceBody}
        onShowSource={() => setView("source")}
        fullSize={fullSize}
        anchor={anchor}
        fit={fit}
        // The stored page IS the document it is anchored to: its reads go to
        // the frame read door as that page.
        surface={
          anchor?.kind === "document"
            ? { kind: "document", id: anchor.id }
            : null
        }
      />
      {footer?.(view)}
    </SectionCard>
  );
}
