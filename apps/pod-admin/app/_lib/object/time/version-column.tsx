"use client";

/**
 * A document's version column, at the right edge of its page (design
 * 7147a6ac, variant D; a made page is a document, so it has the same one).
 * It replaces the version chip on the title row. The versions read through the
 * ONE list door (`use-document-versions.ts`) and stand as vertical circles at
 * the column's foot, oldest above, newest below:
 *
 *   filled circle    a release
 *   hollow circle    a draft
 *   small AI dot     a draft an agent saved (the only mark here in `--synap-ai`)
 *   pulsing ring     a change waits on the person (`WaitingGlyph`)
 *   a ring around    the version the page reads
 *
 * A label shows BESIDE a circle on hover and on focus: one floating element
 * (the tooltip), never a child of the small button. A press opens the drawer
 * (`DetailDrawer`, the console's one side panel) holding the versions with
 * Compare, Open and the release door (`version-history.tsx`, a column, newest
 * first, each row opening to its details). Six or more versions show five and
 * "All N". While the versions load the column is skeleton circles; when the read failed it is one retry
 * mark, never an empty column. One version is one circle, and its label
 * invites a release only when the pod says this reader may make one. Under
 * 640 px the column is one chip that opens the same drawer as a sheet.
 *
 * The drawer's foot opens the requests and comments feed (`time-panel.tsx`)
 * beside the page, or in a sheet where nothing opens beside: the feed is not
 * versions, so it keeps its door.
 *
 * THE STRUCTURE HALF: the column's top holds one tick per part of the document
 * (`structure` on `DocumentColumn`). It needs the renderer frame to send its
 * parts up through the cell bridge (an app-bases contract change, not here),
 * so nothing is drawn there until a host passes it.
 */

import { useState, type ReactNode } from "react";
import { Button, Tooltip } from "@heroui/react";
import { History, RotateCw } from "lucide-react";
import { formatRelative } from "@synap-core/types/value-format";
import { trpc } from "../../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { SM_UP, useMediaQuery } from "../../../../lib/use-media-query";
import { DetailDrawer } from "../../../(admin)/components/detail-drawer";
import { useBeside } from "../../beside/beside-host";
import { CATALOGS as BESIDE_CATALOGS } from "../../beside/copy";
import { pendingChangesInput } from "../proposed/proposed-changes-model";
import { TIME_CATALOGS } from "./copy";
import { TimePanel } from "./time-panel";
import { useDocumentVersions } from "./use-document-versions";
import { useVersionAddress } from "./use-version-address";
import { VersionHistory } from "./version-history";
import {
  columnMarks,
  columnTone,
  type ColumnTone,
  type ColumnVersion,
} from "./version-column-model";
import { WaitingGlyph, actorName, releaseTitle } from "./version-marks";
import { chipState, readingOn } from "./versions-model";
import { waitingOf } from "./waiting-facts";

const FOCUS =
  "rounded-full focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus";

/** The circle itself: the version being read wears a ring. */
function Glyph({ tone, current }: { tone: ColumnTone; current: boolean }) {
  const ring = current
    ? "ring-2 ring-primary ring-offset-1 ring-offset-background"
    : "";
  if (tone === "agent")
    return (
      <span
        aria-hidden
        className={`h-2 w-2 rounded-full bg-[var(--synap-ai)] ${ring}`}
      />
    );
  return (
    <span
      aria-hidden
      className={`h-3 w-3 rounded-full ${ring} ${
        tone === "release"
          ? "bg-foreground"
          : "border-2 border-solid border-foreground/60"
      }`}
    />
  );
}

/**
 * One mark: a button of at least 24 px, its label floating beside it. The
 * label is the tooltip's own element, so the button never clips it.
 */
function Mark({
  label,
  current = false,
  onPress,
  children,
}: {
  label: string;
  current?: boolean;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip placement="left" delay={150} closeDelay={100} content={label}>
      <span className="inline-flex">
        <button
          type="button"
          aria-label={label}
          aria-current={current ? "true" : undefined}
          onClick={onPress}
          className={`flex h-6 w-6 items-center justify-center ${FOCUS}`}
        >
          {children}
        </button>
      </span>
    </Tooltip>
  );
}

export function VersionColumn({ documentId }: { documentId: string }) {
  const door = useBeside();
  const t = useT(TIME_CATALOGS);
  const panelT = useT(BESIDE_CATALOGS);
  const locale = useConsoleLocale();
  const fits = useMediaQuery(SM_UP);
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  // The object door's own read: one cache answers the page and this column.
  const waitingRead = trpc.proposals.list.useQuery(
    pendingChangesInput(documentId),
    { staleTime: 30_000 }
  );
  const versions = useDocumentVersions(documentId, me.data?.id ?? null);
  const { address, go } = useVersionAddress();
  const [drawer, setDrawer] = useState(false);
  const [feed, setFeed] = useState(false);

  const { model } = versions;
  const waiting = waitingOf(waitingRead.data);
  const waits = waiting.length > 0;

  if (model.status === "loading")
    return (
      <div
        data-version-column="loading"
        aria-busy="true"
        aria-label={t("versions.loading")}
        className="flex flex-col items-center"
      >
        {[0, 1, 2].map((i) => (
          <span key={i} className="flex h-6 w-6 items-center justify-center">
            <span className="h-3 w-3 rounded-full bg-foreground/[0.08] motion-safe:animate-pulse" />
          </span>
        ))}
      </div>
    );
  if (model.status === "failed")
    return (
      <Mark
        label={`${t("versions.failed")} ${t("retry")}`}
        onPress={() => model.retry?.()}
      >
        <RotateCw aria-hidden className="h-3.5 w-3.5 text-status-stale" />
      </Mark>
    );

  const now = Date.now();
  const ago = (at: string) => formatRelative(at, now, { locale });
  // The version read, by its own id: the address may name it by its number.
  const on = readingOn(model, address.at);
  const readId = on?.id ?? address.at;
  const isRead = (id: string) => readId === id && address.compare === null;
  const { shown, total, capped } = columnMarks(
    model.line,
    address.compare === null ? readId : null
  );

  const lastSaved = model.lastSaved;
  const releasable =
    versions.canRelease &&
    lastSaved !== null &&
    !model.releases.some((r) => r.id === lastSaved.id);

  const labelOf = (mark: ColumnVersion): string => {
    if (mark.kind === "release") {
      const { release } = mark;
      return t("line.release.aria", {
        title: releaseTitle(release, t),
        who: actorName(release.by, t, "object"),
        when: ago(release.at),
      });
    }
    const when = ago(mark.at);
    if (mark.actor.kind === "pod") return t("line.version.pod", { when });
    return t(
      mark.actor.kind === "agent" ? "line.version.agent" : "line.version",
      { who: actorName(mark.actor, t, "object"), when }
    );
  };

  const drawerNodes = (
    <>
      <DetailDrawer
        isOpen={drawer}
        onClose={() => setDrawer(false)}
        title={t("column.label")}
        size={fits ? "md" : "full"}
        footer={
          <Button
            size="sm"
            variant="light"
            radius="full"
            startContent={<History aria-hidden className="h-3.5 w-3.5" />}
            onPress={() => {
              setDrawer(false);
              if (!door?.open("time", documentId)) setFeed(true);
            }}
          >
            {t("door.title")}
          </Button>
        }
      >
        <VersionHistory
          documentId={documentId}
          model={model}
          waiting={waiting}
          t={t}
          locale={locale}
          // Offered only to who the pod lets release, never to every editor.
          canRelease={versions.canRelease}
          reading={address}
          onOpen={(next) => {
            go(next);
            setDrawer(false);
          }}
          loadMore={versions.loadMore}
          loadingMore={versions.loadingMore}
        />
      </DetailDrawer>
      <DetailDrawer
        isOpen={feed}
        onClose={() => setFeed(false)}
        title={panelT("panel.time")}
        size={fits ? "sm" : "full"}
      >
        <TimePanel documentId={documentId} onLeave={() => setFeed(false)} />
      </DetailDrawer>
    </>
  );

  if (!fits) {
    // One chip: where the versions stand, and the door to them.
    const state = chipState(model, versions.canRelease);
    const word =
      state.kind === "unread"
        ? null
        : state.kind === "release"
          ? t("chip.release", { n: (on?.release ?? state.release).number })
          : t(`chip.${state.kind}`);
    const name = [word, waits ? t("door.waits") : null, t("column.label")]
      .filter(Boolean)
      .map((said) => said!.replace(/\.$/, ""))
      .join(". ");
    return (
      <>
        <Button
          size="sm"
          variant="light"
          radius="full"
          disableRipple
          data-version-column="chip"
          data-version-waits={waits ? "" : undefined}
          aria-label={name}
          className="min-w-0 gap-1.5 overflow-visible"
          startContent={
            <History aria-hidden className="h-3.5 w-3.5 text-foreground/65" />
          }
          endContent={waits ? <WaitingGlyph /> : undefined}
          onPress={() => setDrawer(true)}
        >
          {word}
        </Button>
        {drawerNodes}
      </>
    );
  }

  // Nothing saved and nothing waiting: the column has nothing to say.
  if (shown.length === 0 && !waits) return null;

  const single = shown.length === 1 && !waits;
  return (
    <>
      <nav
        data-version-column={single ? "first" : "ok"}
        aria-label={t("column.label")}
        className="flex flex-col items-center"
      >
        {capped && (
          <button
            type="button"
            data-version-column-part="all"
            aria-label={t("column.all.aria", { n: total })}
            onClick={() => setDrawer(true)}
            className={`flex h-6 min-w-6 items-center justify-center px-1 type-label text-foreground/65 hover:text-foreground ${FOCUS}`}
          >
            {t("column.all", { n: total })}
          </button>
        )}
        <ol className="flex flex-col items-center">
          {shown.map((mark) => {
            const label = labelOf(mark);
            return (
              <li key={mark.id} data-version-mark={mark.kind}>
                <Mark
                  label={
                    single && releasable
                      ? t("column.invite", { what: label })
                      : label
                  }
                  current={isRead(mark.id)}
                  onPress={() => setDrawer(true)}
                >
                  <Glyph tone={columnTone(mark)} current={isRead(mark.id)} />
                </Mark>
              </li>
            );
          })}
          {waits && (
            <li data-version-mark="waiting">
              <Mark
                label={t("line.waiting", {
                  who: actorName(waiting[0]!.actor, t, "object"),
                })}
                onPress={() => setDrawer(true)}
              >
                <WaitingGlyph />
              </Mark>
            </li>
          )}
        </ol>
      </nav>
      {drawerNodes}
    </>
  );
}

/**
 * The column on a document's page. `structure` is the column's top half: one
 * tick per part of the document. It is the named place for the structure half
 * (see the head of this file) and draws nothing until a host passes it parts
 * the renderer frame sent.
 */
export function DocumentColumn({
  documentId,
  structure,
}: {
  documentId: string;
  structure?: ReactNode;
}) {
  return (
    <aside
      data-document-column=""
      className="flex shrink-0 flex-col items-end sm:items-center sm:self-stretch"
    >
      {structure}
      <div className="sticky bottom-3 mt-auto py-1">
        <VersionColumn documentId={documentId} />
      </div>
    </aside>
  );
}
