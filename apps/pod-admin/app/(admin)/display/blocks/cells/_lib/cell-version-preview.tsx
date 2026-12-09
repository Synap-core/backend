"use client";

/**
 * The Preview of ONE kept version of a cell (a draft, the version in review,
 * the live one, an earlier one), on the cell's Display page. It runs in
 * REVIEW MODE (`review-mode.ts` in `@synap-core/types/cell-bridge`): the
 * review sandbox (no dialogs), no network grant, no write, no link, and
 * SAMPLE DATA by default (founder, 7 Dec 2026). Its reads are checked by the
 * pod as THAT version (`{kind: "cell-version", cellId, version}`,
 * backend#1676), never as the live cell.
 *
 * "Run with my data" is a person's step, offered only when the version
 * declares reads, and only after the permissions card says what it will
 * read. Then the frame reads through the pod's door with the person's
 * opt-in, only what the version declares, read only.
 *
 * A module cell runs in its module frame, an HTML page in the page frame,
 * both in review mode. A cell made for a subject (a record, a view, a
 * document) has nothing to draw without one: it says so (`PreviewState`
 * empty), never "couldn't draw".
 */
import { Button } from "@heroui/react";
import { Box, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import type { CellFrameReview } from "@synap-core/types/cell-bridge";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { HtmlFrame } from "../../../../../_lib/object/content/html-frame";
import {
  cellEmbedRead,
  moduleCellSource,
} from "../../../../../_lib/object/content/markdown-model";
import { ModuleCell } from "../../../../../_lib/object/content/rendered-object";
import {
  declaredWords,
  type DeclaredWords,
} from "../../../../../open/_views/cell-page-model";
import { openT } from "../../../../../open/copy";
import { CATALOGS as DISPLAY } from "../../../_lib/copy";
import { cellSubjectOf } from "../../../_lib/console/cell-subject";
import { PreviewState } from "../../../_lib/console/preview-state";
import { SAMPLE_READ } from "./cell-sample-read";
import { CATALOGS } from "./copy";

/** Review mode on sample data: one stable object for every frame. */
const ON_SAMPLE: CellFrameReview = { source: "pod", sample: SAMPLE_READ };
const ON_MY_DATA: CellFrameReview = {
  source: "pod",
  sample: SAMPLE_READ,
  withMyData: true,
};

export function CellVersionPreview({
  cellId,
  cellKey,
  workspaceId,
  version,
  definition,
  title,
  invite,
  asking,
  onAsking,
}: {
  cellId: string;
  cellKey: string;
  /** The cell's own space (null = pod-wide): its reads' lens. */
  workspaceId: string | null;
  version: number;
  /** The version's definition (`cells.versions.get`). */
  definition: Record<string, unknown>;
  title: string;
  /** Nothing to show (a cell made for a subject): the action that gives it one. */
  invite?: { label: string; onPress: () => void } | null;
  /**
   * The permissions card is open (the page's: its header's move turns flat
   * while the card's Run is the filled button).
   */
  asking: boolean;
  onAsking: (asking: boolean) => void;
}) {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const [mine, setMine] = useState(false);
  const setAsking = onAsking;
  // Another version, or leaving the preview, closes the card.
  useEffect(() => () => onAsking(false), [version, onAsking]);
  const def = { ...definition, workspaceId };
  const subject = cellSubjectOf(definition.contentKind);
  if (subject) {
    return (
      <PreviewState
        kind="empty"
        Icon={Box}
        title={shell("state.empty.title")}
        body={shell("state.empty.body", { what: subject })}
        action={invite}
      />
    );
  }
  const source = moduleCellSource(def);
  const page = source
    ? null
    : cellEmbedRead({ isLoading: false, error: null, data: def });
  const html = page?.state === "page" && !page.tooLarge ? page.html : null;
  if (!source && html === null) {
    return (
      <PreviewState
        kind="app"
        Icon={Box}
        title={shell("state.app.title")}
        body={shell("state.app.body")}
      />
    );
  }
  const review = mine ? ON_MY_DATA : ON_SAMPLE;
  const readSurface = { kind: "cell-version" as const, cellId, version };
  // Another version, or the other data, is another frame run.
  const run = `${version}:${mine ? "mine" : "sample"}`;
  const reads = declaredWords(definition.reads);
  // A version that reads nothing has no "my data" to run on.
  const canOptIn = reads.kind !== "none";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <PreviewCaption>
          {mine
            ? t("cells.preview.mine", { n: version })
            : t("cells.preview.sample", { n: version })}
        </PreviewCaption>
        {canOptIn && !asking && (
          <Button
            size="sm"
            variant="light"
            radius="md"
            onPress={() => (mine ? setMine(false) : setAsking(true))}
          >
            {mine ? t("cells.preview.backToSample") : t("cells.preview.optIn")}
          </Button>
        )}
      </div>
      {asking && (
        <PermissionsCard
          version={version}
          reads={reads}
          onRun={() => {
            setAsking(false);
            setMine(true);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
      {source ? (
        <ModuleCell
          key={run}
          source={source}
          identity={{ typeKey: cellKey }}
          workspaceId={workspaceId}
          title={title}
          review={review}
          readSurface={readSurface}
        />
      ) : (
        <HtmlFrame
          key={run}
          html={html ?? ""}
          workspaceId={workspaceId}
          title={title}
          surface={readSurface}
          review={review}
        />
      )}
    </div>
  );
}

function PreviewCaption({ children }: { children: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] text-foreground/65">
      <ShieldCheck className="h-3.5 w-3.5" aria-hidden />
      {children}
    </span>
  );
}

/**
 * What the version will read before it reads the person's own data: the
 * permission list a reviewer sees, read only, and the one step that runs it.
 */
function PermissionsCard({
  version,
  reads,
  onRun,
  onCancel,
}: {
  version: number;
  reads: DeclaredWords;
  onRun: () => void;
  onCancel: () => void;
}) {
  const t = useT(CATALOGS);
  const open = openT();
  return (
    <section
      aria-label={t("cells.preview.permissions.title", { n: version })}
      className="flex flex-col gap-2 rounded-xl border border-foreground/10 p-4"
    >
      <h3 className="text-[13px] font-medium text-foreground">
        {t("cells.preview.permissions.title", { n: version })}
      </h3>
      <p className="text-[12px] text-foreground/65">
        {t("cells.preview.permissions.reads")}
      </p>
      {reads.kind === "ops" ? (
        <ul className="flex list-disc flex-col gap-0.5 pl-5 text-[12.5px] text-foreground">
          {reads.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : (
        <p className="text-[12.5px] text-foreground">
          {open("cell.reads.any")}
        </p>
      )}
      <p className="text-[12px] text-foreground/65">
        {t("cells.preview.permissions.readOnly")}
      </p>
      <div className="flex flex-wrap items-center gap-2 pt-1">
        <Button size="sm" radius="md" color="primary" onPress={onRun}>
          {t("cells.preview.permissions.run")}
        </Button>
        <Button size="sm" radius="md" variant="light" onPress={onCancel}>
          {t("cells.preview.permissions.cancel")}
        </Button>
      </div>
    </section>
  );
}
