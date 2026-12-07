"use client";

/**
 * One cell as its own page (`/display/blocks/cells/<key>`). Canvas: Preview (the cell drawn as its own
 * page draws it, `CellPreview`) and Code (its stored source, read-only; only
 * a custom cell has one here). Inspector: Settings (what it is, where it
 * lives), Props & reads (its declared reads and writes, the settings it
 * takes), Used by (every place it is bound, the cell page's own list, and
 * "Apply to a kind" for a cell made for a kind's card or detail: the same
 * one write as a look's Change, `ChangeLook`).
 *
 * ⋯ holds Retire (a custom cell of one space, as before); the cell's own
 * page is the small icon at the end of the canvas's switch row. A cell made
 * for a subject (a card, a view, a document) has nothing to show in Preview:
 * its invite opens Used by, where it is placed or applied to a kind. Not
 * here yet: editing, versions, the AI beside it (later lanes), and
 * applying a cell to one record, a space or a project (no pod admin door).
 */
import { useState } from "react";
import { Button } from "@heroui/react";
import {
  humanizeToken,
  resolveActionLabel,
} from "@synap-core/types/vocabulary";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { CATALOGS as DISPLAY } from "../../../_lib/copy";
import { trpc } from "../../../../../../lib/trpc";
import {
  builtInCell,
  builtInReads,
  declaredWords,
  type DeclaredWords,
} from "../../../../../open/_views/cell-page-model";
import { CellPlacements } from "../../../../../open/_views/cell-view";
import { openT } from "../../../../../open/copy";
import { objectMark } from "../../../../../_lib/object/kind-icon";
import { ResourceRowError } from "../../../../components/resource-row";
import { CellPreview } from "../../../_lib/console/cell-preview";
import {
  InspectorFact,
  InspectorSection,
  ObjectConsole,
  type ConsoleBack,
  type ConsoleCanvasApi,
  type ConsoleMenuItem,
} from "../../../_lib/console/object-console";
import { ChangeLook } from "../../../_lib/kind-looks/change-look";
import { kindLooksT } from "../../../_lib/kind-looks/copy";
import type { LookPart } from "../../../_lib/kind-looks/kind-looks-model";
import { useKindLooks } from "../../../_lib/kind-looks/use-kind-looks";
import { CATALOGS } from "./copy";
import { cellHref, lookPartOf, schemaProps, type CellRow } from "./cells-model";

type CellView = "preview" | "code";

export function CellConsole({
  row,
  back,
  spaceName,
  contentKind,
  onRetire,
}: {
  row: CellRow;
  back: ConsoleBack;
  spaceName: (id: string | null) => string;
  contentKind: string | null;
  onRetire: () => void;
}) {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const open = openT();
  const [view, setView] = useState<CellView>("preview");
  const custom = row.origin === "custom";
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: row.key },
    { enabled: custom, retry: false, staleTime: 60_000 }
  );
  const data = query.data as
    | {
        rendererSource?: unknown;
        reads?: unknown;
        writes?: unknown;
        configSchema?: unknown;
      }
    | null
    | undefined;
  const source =
    typeof data?.rendererSource === "string" && data.rendererSource.trim()
      ? data.rendererSource
      : null;
  const builtIn = custom ? null : builtInCell(row.key);
  // The cell kind's mark from the vocabulary door; Custom / Built-in is
  // its origin, said in Settings and on its tile, never its state.
  const mark = objectMark("cell");
  const part = custom ? lookPartOf(contentKind) : null;
  const page = cellHref(row);

  const menu: ConsoleMenuItem[] = [
    ...(row.retirable
      ? [
          {
            key: "retire",
            label: resolveActionLabel("retire", "imperative"),
            onPress: onRetire,
            danger: true,
          },
        ]
      : []),
  ];

  const views = [
    { key: "preview" as const, label: t("cells.view.preview") },
    ...(source ? [{ key: "code" as const, label: t("cells.view.code") }] : []),
  ];
  const showing: CellView = source ? view : "preview";

  const canvas = ({ openInspector }: ConsoleCanvasApi) =>
    showing === "code" && source ? (
      <pre
        aria-label={t("cells.view.code")}
        className="max-h-[70vh] overflow-auto whitespace-pre rounded-lg bg-foreground/[0.04] p-4 font-mono text-[12px] leading-5 text-foreground"
      >
        {source}
      </pre>
    ) : (
      <CellPreview
        cellKey={row.key}
        title={row.name}
        invite={{
          label: part ? t("cells.apply.open") : shell("action.whereUsed"),
          onPress: () => openInspector("used"),
        }}
      />
    );

  const propsList = schemaProps(data?.configSchema);
  const readWords = (words: DeclaredWords) =>
    words.kind === "none" ? (
      t("cells.props.none")
    ) : words.kind === "any" ? (
      open("cell.reads.any")
    ) : (
      <ul className="flex flex-col gap-0.5">
        {words.lines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    );

  return (
    <ObjectConsole<CellView>
      back={back}
      Icon={mark.Icon}
      color={mark.color}
      title={row.name}
      badge={usageBadge(row, t)}
      summary={row.description}
      menu={menu}
      views={views}
      view={showing}
      onView={setView}
      pageHref={page}
      canvas={canvas}
      inspector={[
        {
          key: "settings",
          label: t("cells.tab.settings"),
          content: (
            <InspectorSection title={t("cells.settings.about")} defaultOpen>
              <InspectorFact label={t("cells.settings.origin")}>
                {t(`cells.origin.${row.origin}`)}
              </InspectorFact>
              <InspectorFact label={t("cells.settings.space")}>
                {spaceName(row.workspaceId)}
              </InspectorFact>
              <InspectorFact label={t("cells.settings.key")}>
                <code className="break-all font-mono text-[11.5px]">
                  {row.key}
                </code>
              </InspectorFact>
            </InspectorSection>
          ),
        },
        {
          key: "props",
          label: t("cells.tab.props"),
          content:
            custom && query.isError ? (
              <ResourceRowError
                message={t("cells.props.failed")}
                onRetry={() => void query.refetch()}
              />
            ) : custom && query.isLoading ? (
              <div className="h-16 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
            ) : (
              <>
                <InspectorSection title={t("cells.props.reads")} defaultOpen>
                  <div className="text-[12.5px] text-foreground">
                    {builtIn
                      ? open(
                          builtInReads(builtIn) === "live"
                            ? "cell.reads.live"
                            : builtInReads(builtIn) === "inline"
                              ? "cell.reads.inline"
                              : "cell.reads.none"
                        )
                      : readWords(declaredWords(data?.reads))}
                  </div>
                </InspectorSection>
                {custom && (
                  <InspectorSection title={t("cells.props.writes")}>
                    <div className="text-[12.5px] text-foreground">
                      {readWords(declaredWords(data?.writes))}
                    </div>
                  </InspectorSection>
                )}
                {propsList.length > 0 && (
                  <InspectorSection
                    title={t("cells.props.props")}
                    count={propsList.length}
                  >
                    <ul className="flex flex-col gap-0.5 text-[12.5px] text-foreground">
                      {propsList.map((p) => (
                        <li key={p}>{humanizeToken(p)}</li>
                      ))}
                    </ul>
                  </InspectorSection>
                )}
              </>
            ),
        },
        {
          key: "used",
          label: t("cells.tab.usedBy"),
          content: (
            <>
              <CellPlacements cellKey={row.key} flat />
              {part && <ApplyToKind cellKey={row.key} part={part} />}
            </>
          ),
        },
      ]}
    />
  );
}

/**
 * The header's ONE state mark: whether the cell is used anywhere (its
 * origin, Custom or Built-in, is a fact, not a state). None while where it
 * is used is unknown.
 */
function usageBadge(
  row: CellRow,
  t: (
    key: "cells.mark.used" | "cells.unused" | "cells.unused.partial"
  ) => string
): { kind: "healthy" | "unknown"; label: string } | null {
  if (row.usage.kind === "unknown") return null;
  if (row.usage.uses.length > 0) {
    return { kind: "healthy", label: t("cells.mark.used") };
  }
  // Some places could not be checked: "not used" is only a floor.
  return {
    kind: "unknown",
    label: t(row.usage.partial ? "cells.unused.partial" : "cells.unused"),
  };
}

/** "Apply to a kind…": the door, then the step-by-step change once opened. */
function ApplyToKind({ cellKey, part }: { cellKey: string; part: LookPart }) {
  const t = useT(CATALOGS);
  const looks = kindLooksT();
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-3 border-t border-foreground/[0.06] pt-3">
      {open ? (
        <>
          <p className="pb-2 text-[12px] text-foreground/65">
            {t("cells.apply.hint", {
              part:
                part === "card"
                  ? looks("change.part.card")
                  : looks("change.part.detail"),
            })}
          </p>
          <KindPicker
            cellKey={cellKey}
            part={part}
            onDone={() => setOpen(false)}
          />
        </>
      ) : (
        <Button
          size="sm"
          radius="md"
          variant="flat"
          onPress={() => setOpen(true)}
        >
          {t("cells.apply.open")}
        </Button>
      )}
    </div>
  );
}

/** The kinds a cell may be applied to: read only once the door is opened. */
function KindPicker({
  cellKey,
  part,
  onDone,
}: {
  cellKey: string;
  part: LookPart;
  onDone: () => void;
}) {
  const t = useT(CATALOGS);
  const looks = useKindLooks();
  if (looks.profiles.isError) {
    return (
      <ResourceRowError
        message={t("cells.apply.kindsFailed")}
        onRetry={() => void looks.profiles.refetch()}
      />
    );
  }
  return (
    <ChangeLook
      part={part}
      kinds={looks.rows}
      cellKey={cellKey}
      onDone={onDone}
    />
  );
}
