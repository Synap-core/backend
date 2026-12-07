"use client";

/**
 * One cell as its own page (`/display/blocks/cells/<key>`). Canvas: Preview
 * and Code. Inspector: Settings (what this cell should do, its name, its
 * versions, where it lives), Props & reads (the permission list a reviewer
 * sees, what it may change, the props it takes; the JSON behind them under
 * Advanced), Used by (every place it is bound, and "Apply to a kind" for a
 * cell made for a kind's card or detail: the same one write as a look's
 * Change, `ChangeLook`).
 *
 * A CUSTOM cell is worked in VERSIONS (slice 1 of the cell page; design
 * 05df194d "Edit a cell", "Review a proposed cell"), on the pod's version
 * doors only (`cells.versions.*`, `use-cell-versions.ts`):
 *   - the header carries the selected version's state (Live v2, Draft v3,
 *     In review v3) and ONE next move (`cellMoves`): Save draft → Send for
 *     review → Approve vN (an owner or admin of its space only; a pod admin
 *     for a pod-wide cell) → Apply to a kind. The rest is in ⋯. Someone who
 *     cannot take the next step reads who can, never a button that fails;
 *   - the settings and the code are a form over the selected version: saving
 *     keeps a NEW draft from it (`saveDraft`), never a live change;
 *   - the version list (Settings › Versions) opens any kept version and
 *     revises one into a new draft (`revise`);
 *   - Preview draws the SELECTED version in review mode, on sample data
 *     unless the person runs it with their own (`CellVersionPreview`).
 * A cell that keeps no version yet (written before versions were kept) is
 * drawn as it stands; its first save keeps its first draft.
 *
 * A BUILT-IN cell is host code: read only, no versions. "Duplicate" is not
 * offered: no door makes a cell from a built-in (it has no source here).
 *
 * ⋯ also holds Retire (a custom cell of one space, as before); the cell's own
 * page is the small icon at the end of the canvas's switch row.
 */
import { addToast, Button, Textarea } from "@heroui/react";
import type { TFunction } from "@synap-core/types/i18n";
import { Box } from "lucide-react";
import { useState } from "react";
import {
  humanizeToken,
  resolveActionLabel,
} from "@synap-core/types/vocabulary";
import {
  useConsoleLocale,
  useT,
} from "../../../../../../lib/i18n/locale-provider";
import { CATALOGS as DISPLAY } from "../../../_lib/copy";
import { trpc } from "../../../../../../lib/trpc";
import { errorDetail } from "../../../../../_lib/copy-button";
import { readApproveAnswer } from "../../../../../_lib/receipt/decision-receipt";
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
import { PreviewState } from "../../../_lib/console/preview-state";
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
import { CellVersionPreview } from "./cell-version-preview";
import {
  cellMoves,
  draftChanges,
  formDirty,
  formOf,
  versionMark,
  type CellDraftForm,
  type CellMove,
  type FormProblems,
} from "./cell-versions-model";
import { JsonField, SettingsForm, VersionList } from "./cell-version-inspector";
import { CATALOGS, type en } from "./copy";
import { cellHref, lookPartOf, schemaProps, type CellRow } from "./cells-model";
import { useCellVersions } from "./use-cell-versions";

type CellView = "preview" | "code";
type Words = TFunction<typeof en>;

interface CellData {
  id?: unknown;
  workspaceId?: unknown;
  rendererSource?: unknown;
  reads?: unknown;
  writes?: unknown;
  configSchema?: unknown;
  name?: unknown;
  description?: unknown;
}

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
  const locale = useConsoleLocale();
  const utils = trpc.useUtils();
  const [view, setView] = useState<CellView>("preview");
  const [applying, setApplying] = useState(false);
  const custom = row.origin === "custom";
  const query = trpc.widgetDefinitions.get.useQuery(
    { typeKey: row.key },
    { enabled: custom, retry: false, staleTime: 60_000 }
  );
  const data = query.data as CellData | null | undefined;
  const cellId = custom && typeof data?.id === "string" ? data.id : null;
  const cellSpace =
    typeof data?.workspaceId === "string" ? data.workspaceId : row.workspaceId;
  const versions = useCellVersions({ id: cellId, workspaceId: cellSpace });
  const builtIn = custom ? null : builtInCell(row.key);
  // The cell kind's mark from the vocabulary door; Custom / Built-in is
  // its origin, said in Settings and on its tile, never its state.
  const cellMark = objectMark("cell");
  const part = custom ? lookPartOf(contentKind) : null;
  const page = cellHref(row);

  // The form: the selected version as kept (or the row, with no version
  // yet), and the person's edits over it. Another version is another base:
  // its edits never carry over (the version list is locked while dirty).
  const versioned = versions.selected !== null;
  const definition = versioned
    ? (versions.get.data?.definition as CellData | undefined)
    : data;
  // The versions are read first: a form over the row would be swapped for
  // the selected version's the moment they arrive.
  const listSettled =
    cellId === null || versions.list.isSuccess || versions.list.isError;
  const formReady =
    listSettled && (versioned ? versions.get.isSuccess : query.isSuccess);
  const baseKey = versioned ? `v${versions.selected}` : "row";
  const base = formOf(formReady ? definition : null);
  const [edits, setEdits] = useState<{
    key: string;
    form: CellDraftForm;
  } | null>(null);
  const [problems, setProblems] = useState<FormProblems>({});
  const form = edits?.key === baseKey ? edits.form : base;
  const dirty = formReady && formDirty(form, base);
  const set = (field: keyof CellDraftForm) => (value: string) => {
    setEdits({ key: baseKey, form: { ...form, [field]: value } });
    if (problems[field]) setProblems({ ...problems, [field]: undefined });
  };
  const discard = () => {
    setEdits(null);
    setProblems({});
  };
  const editable =
    custom && cellId !== null && versions.authority.draft === "yes";

  const unused = row.usage.kind === "counted" && row.usage.uses.length === 0;
  const moves = custom
    ? cellMoves({
        selected: versions.selectedRow,
        dirty,
        authority: versions.authority,
        appliesToKind: part !== null && unused,
      })
    : { primary: null, menu: [], waits: null };

  async function act(move: CellMove, api?: ConsoleCanvasApi) {
    if (!cellId) return;
    switch (move.kind) {
      case "save": {
        const checked = draftChanges(form, base);
        if (!checked.ok) {
          setProblems(checked.problems);
          if (checked.problems.source) setView("code");
          return;
        }
        if (!checked.changed) return discard();
        try {
          const out = await versions.saveDraft.mutateAsync({
            cellId,
            ...(versions.selected !== null
              ? { baseVersion: versions.selected }
              : {}),
            changes: checked.changes,
          });
          discard();
          await versions.refresh(out.version);
          addToast({
            title: t("cells.done.saved", { n: out.version }),
            color: "success",
          });
        } catch (err) {
          addToast({
            title: t("cells.failed.save"),
            description: errorDetail(err),
            color: "danger",
          });
        }
        return;
      }
      case "send": {
        try {
          const out = await versions.sendForReview.mutateAsync({
            cellId,
            version: move.version,
          });
          await versions.refresh();
          addToast({
            title: t(
              out.deduped ? "cells.done.alreadySent" : "cells.done.sent",
              {
                n: move.version,
              }
            ),
            color: "success",
          });
        } catch (err) {
          addToast({
            title: t("cells.failed.send", { n: move.version }),
            description: errorDetail(err),
            color: "danger",
          });
        }
        return;
      }
      case "approve-now":
      case "approve-review": {
        try {
          if (move.kind === "approve-now") {
            await versions.approve.mutateAsync({
              cellId,
              version: move.version,
            });
          } else {
            const answer = readApproveAnswer(
              await versions.approveReview.mutateAsync({
                proposalId: move.proposalId,
              })
            );
            if (answer.state === "no_effect") {
              await versions.refresh();
              addToast({
                title: t("cells.done.noEffect", { n: move.version }),
              });
              return;
            }
            if (answer.state !== "applied") {
              throw new Error(
                "detail" in answer && answer.detail ? answer.detail : ""
              );
            }
          }
          await versions.refresh();
          void utils.widgetDefinitions.invalidate();
          void utils.surfaces.usageHealth.invalidate();
          addToast({
            title: t("cells.done.live", { n: move.version }),
            color: "success",
          });
        } catch (err) {
          const detail = errorDetail(err);
          addToast({
            title: t("cells.failed.approve", { n: move.version }),
            ...(detail ? { description: detail } : {}),
            color: "danger",
          });
        }
        return;
      }
      case "apply":
        setApplying(true);
        api?.openInspector("used");
        return;
      case "open-review":
        return;
    }
  }

  async function revise(version: number) {
    if (!cellId) return;
    try {
      const out = await versions.revise.mutateAsync({ cellId, version });
      discard();
      await versions.refresh(out.version);
      addToast({
        title: t("cells.done.revised", { n: out.version, from: version }),
        color: "success",
      });
    } catch (err) {
      addToast({
        title: t("cells.failed.revise", { n: version }),
        description: errorDetail(err),
        color: "danger",
      });
    }
  }

  const primary = moves.primary
    ? (api: ConsoleCanvasApi) => (
        <Button
          size="sm"
          radius="md"
          color="primary"
          isLoading={versions.busy}
          onPress={() => void act(moves.primary!, api)}
        >
          {moveLabel(moves.primary!, t)}
        </Button>
      )
    : null;

  const menu: ConsoleMenuItem[] = [
    ...moves.menu.map((m) =>
      m.kind === "open-review"
        ? {
            key: "open-review",
            label: t("cells.move.openReview"),
            href: `/proposal/${encodeURIComponent(m.proposalId)}`,
          }
        : {
            key: m.kind,
            label: moveLabel(m, t),
            onPress: () => void act(m),
          }
    ),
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

  const source = form.source.trim() ? form.source : null;
  const views = [
    { key: "preview" as const, label: t("cells.view.preview") },
    ...(source || editable
      ? [{ key: "code" as const, label: t("cells.view.code") }]
      : []),
  ];
  const showing: CellView = views.some((v) => v.key === view)
    ? view
    : "preview";

  const invite = (openInspector: (tab: string) => void) => ({
    label: part ? t("cells.apply.open") : shell("action.whereUsed"),
    onPress: () => {
      if (part) setApplying(true);
      openInspector("used");
    },
  });

  const canvas = ({ openInspector }: ConsoleCanvasApi) => {
    if (showing === "code") {
      return editable ? (
        <Textarea
          label={t("cells.form.source")}
          labelPlacement="outside"
          value={form.source}
          onValueChange={set("source")}
          minRows={16}
          maxRows={40}
          isInvalid={problems.source !== undefined}
          errorMessage={
            problems.source ? t("cells.form.required.source") : undefined
          }
          classNames={{ input: "font-mono text-[12px] leading-5" }}
          spellCheck={false}
        />
      ) : (
        <pre
          aria-label={t("cells.view.code")}
          className="max-h-[70vh] overflow-auto whitespace-pre rounded-lg bg-foreground/[0.04] p-4 font-mono text-[12px] leading-5 text-foreground"
        >
          {form.source}
        </pre>
      );
    }
    if (!listSettled) {
      return (
        <div className="h-40 rounded-xl bg-foreground/[0.04] shimmer-pulse" />
      );
    }
    if (!versioned || !cellId) {
      return (
        <CellPreview
          cellKey={row.key}
          title={row.name}
          invite={invite(openInspector)}
        />
      );
    }
    if (versions.get.isError) {
      return (
        <PreviewState
          kind="failed"
          Icon={Box}
          title={t("cells.versions.readFailed", { n: versions.selected ?? 0 })}
          body={shell("state.failed.body")}
          onRetry={() => void versions.get.refetch()}
        />
      );
    }
    if (!versions.get.data) {
      return (
        <div className="h-40 rounded-xl bg-foreground/[0.04] shimmer-pulse" />
      );
    }
    return (
      <div className="flex flex-col gap-3">
        {dirty && (
          <p className="text-[12px] text-foreground/65">
            {t("cells.form.unsavedPreview", { n: versions.selected ?? 0 })}
          </p>
        )}
        <CellVersionPreview
          cellId={cellId}
          cellKey={row.key}
          workspaceId={cellSpace}
          version={versions.get.data.version}
          definition={versions.get.data.definition as Record<string, unknown>}
          title={row.name}
          invite={invite(openInspector)}
        />
      </div>
    );
  };

  const shownReads = parsedOr(form.reads, definition?.reads);
  const propsList = schemaProps(parsedOr(form.props, definition?.configSchema));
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

  // The ONE state mark: the selected version's (Live v2, Draft v3, In
  // review v3); a cell with no version says whether it is used.
  const selectedRow = versions.selectedRow;
  const stateMark = selectedRow ? versionMark(selectedRow.state) : null;
  const badge =
    selectedRow && stateMark
      ? {
          kind: stateMark.kind,
          label: t(stateMark.key, { n: selectedRow.version }),
        }
      : usageBadge(row, t);

  const summary = (
    <>
      {row.description}
      {moves.waits && (
        <span className="block pt-1 text-foreground/75">
          {moves.waits === "unknown" ? (
            <>
              {t("cells.waits.unknown")}{" "}
              <Button
                size="sm"
                variant="light"
                radius="md"
                onPress={() => void versions.spaces.refetch()}
              >
                {t("cells.waits.retry")}
              </Button>
            </>
          ) : versions.authority.approver === "pod" ? (
            t("cells.waits.pod")
          ) : (
            t("cells.waits.space", { space: spaceName(cellSpace) })
          )}
        </span>
      )}
    </>
  );

  return (
    <ObjectConsole<CellView>
      back={back}
      Icon={cellMark.Icon}
      color={cellMark.color}
      title={row.name}
      badge={badge}
      summary={summary}
      primary={primary}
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
            <>
              {custom && (
                <InspectorSection
                  title={t("cells.form.instructions")}
                  defaultOpen
                >
                  <SettingsForm
                    form={form}
                    set={set}
                    problems={problems}
                    editable={editable}
                    ready={formReady}
                    failed={versioned ? versions.get.isError : query.isError}
                    onRetry={() =>
                      void (versioned
                        ? versions.get.refetch()
                        : query.refetch())
                    }
                    selected={versions.selected}
                    dirty={dirty}
                    onDiscard={discard}
                  />
                </InspectorSection>
              )}
              {custom && cellId && (
                <InspectorSection
                  title={t("cells.versions.title")}
                  count={versions.rows.length || null}
                >
                  <VersionList
                    versions={versions}
                    dirty={dirty}
                    locale={locale}
                    onRevise={(v) => void revise(v)}
                  />
                </InspectorSection>
              )}
              <InspectorSection
                title={t("cells.settings.about")}
                defaultOpen={!custom}
              >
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
            </>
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
            ) : custom && !formReady ? (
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
                      : readWords(declaredWords(shownReads))}
                  </div>
                </InspectorSection>
                {custom && (
                  <InspectorSection title={t("cells.props.writes")}>
                    <div className="text-[12.5px] text-foreground">
                      {readWords(declaredWords(definition?.writes))}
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
                {editable && (
                  <InspectorSection title={t("cells.form.advanced")}>
                    <div className="flex flex-col gap-3">
                      <JsonField
                        label={t("cells.form.propsJson")}
                        value={form.props}
                        onChange={set("props")}
                        problem={problems.props}
                        t={t}
                      />
                      <JsonField
                        label={t("cells.form.readsJson")}
                        value={form.reads}
                        onChange={set("reads")}
                        problem={problems.reads}
                        t={t}
                      />
                    </div>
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
              {part && (
                <ApplyToKind
                  cellKey={row.key}
                  part={part}
                  open={applying}
                  onOpenChange={setApplying}
                />
              )}
            </>
          ),
        },
      ]}
    />
  );
}

/** A move's words: the vocabulary's verb where it is one, else the page's. */
function moveLabel(move: CellMove, t: Words): string {
  switch (move.kind) {
    case "save":
      return t("cells.move.save");
    case "send":
      return t("cells.move.send");
    case "approve-review":
      return t("cells.move.approve", { n: move.version });
    case "approve-now":
      return t("cells.move.approveNow", { n: move.version });
    case "open-review":
      return t("cells.move.openReview");
    case "apply":
      return t("cells.apply.open");
  }
}

/** The person's JSON when it parses, else what the version keeps. */
function parsedOr(text: string, kept: unknown): unknown {
  if (text.trim() === "") return null;
  try {
    return JSON.parse(text);
  } catch {
    return kept;
  }
}

/**
 * The header's state mark of a cell with no version (a built-in, or a custom
 * cell read before its versions): whether it is used anywhere. None while
 * where it is used is unknown.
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
function ApplyToKind({
  cellKey,
  part,
  open,
  onOpenChange,
}: {
  cellKey: string;
  part: LookPart;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useT(CATALOGS);
  const looks = kindLooksT();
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
            onDone={() => onOpenChange(false)}
          />
        </>
      ) : (
        <Button
          size="sm"
          radius="md"
          variant="flat"
          onPress={() => onOpenChange(true)}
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
