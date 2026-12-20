"use client";

/**
 * One kind's look, as its own page (`/building-blocks/looks/kinds/<slug>`): the canvas draws what each part of
 * the look draws (Preview: the cell of each part, as its own page draws it;
 * Real data: the kind's latest record drawn as every surface draws it, by
 * the one renderer resolution), and the inspector says which cell draws
 * each part and who chose it (What it draws), and which records it reaches
 * (Applies to); each part's cell is a door to that cell's page. The one
 * move, "Change its look…", opens the "Use it for…" sheet with this kind
 * chosen (pick a part, then a cell): the same sheet a cell's page opens
 * (`use-it-for.tsx`, design f1979d03). Resetting a part is in the ⋯ menu,
 * confirmed.
 *
 * A part Synap's default draws is said as such (founder, 7 Dec 2026): the
 * app draws it with its default look and pod admin cannot, with ONE action,
 * Choose a cell (the inspector's Change, opened on that part). A part drawn
 * by a cell made for a record has nothing to show without one: its invite
 * is Show on real data. No "create a cell" door: pod admin has none.
 *
 * Not here yet: drawing a look on sample data (pod admin has no sample
 * records) and the history of a look's changes (no read of it exists).
 */
import { Button } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { navHref } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { objectMark } from "../../../../_lib/object/kind-icon";
import { objectPage } from "../../../../_lib/object/content/markdown-model";
import { RenderedObject } from "../../../../_lib/object/content/rendered-object";
import { ConfirmModal } from "../../../components/confirm-modal";
import { ResourceRowError } from "../../../components/resource-row";
import { CATALOGS } from "../copy";
import { CellPreview } from "../console/cell-preview";
import { IdentityMark } from "../console/cell-thumb";
import {
  InspectorFact,
  InspectorSection,
  ObjectConsole,
  type ConsoleBack,
  type ConsoleCanvasApi,
  type ConsoleMenuItem,
} from "../console/object-console";
import { PreviewState } from "../console/preview-state";
import { useKeptFilters } from "../console/use-console-query";
import { consoleItemHref } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { kindLooksT } from "./copy";
import {
  LOOK_PARTS,
  canResetFrom,
  isDefaultPart,
  resetScopeOf,
  type KindLookRow,
  type LookPart,
  type LookSource,
  type PartLook,
} from "./kind-looks-model";
import { lookBadge } from "./look-badge";
import { UseItForSheet, useItForTitle } from "./use-it-for";
import { useLookStates, useLookWrite } from "./use-look-write";

export type LookView = "preview" | "real";

/**
 * The look page's summary: what draws this kind now ("Card: Company card ·
 * Detail: Synap default"), never the Looks list's hint again. None while the
 * look is unread or could not be read (the canvas says which).
 */
export function lookSummary(
  look: KindLookRow["look"],
  t: ReturnType<typeof kindLooksT>
): string | undefined {
  return look && look !== "failed"
    ? t("row.parts", { card: look.card.name, detail: look.detail.name })
    : undefined;
}

export function LookConsole({
  row,
  back,
}: {
  row: KindLookRow;
  back: ConsoleBack;
}) {
  const t = kindLooksT();
  // A link to a cell keeps the scope Display was opened in.
  const keep = useKeptFilters();
  const [view, setView] = useState<LookView>("preview");
  /** The sheet is open (on a part, when one was chosen from the canvas). */
  const [changing, setChanging] = useState<{ part: LookPart | null } | null>(
    null
  );
  const [resetting, setResetting] = useState<{
    part: LookPart;
    source: LookSource;
  } | null>(null);
  const state = useLookStates().get(row.slug);
  const { send, isPending } = useLookWrite();
  // The kind's latest record: what Real data draws, and how many it reaches.
  const records = trpc.entities.adminList.useQuery(
    { profileSlug: row.slug, limit: 1 },
    { staleTime: 60_000, retry: false }
  );
  const spaces = trpc.workspaces.adminListAll.useQuery(undefined, {
    staleTime: 60_000,
  });
  const mark = objectMark(row.slug);
  const look = row.look;
  const latest = records.data?.items?.[0] ?? null;
  const partWord = (part: LookPart) =>
    part === "card" ? t("change.part.card") : t("change.part.detail");

  const resets =
    look && look !== "failed" && state?.kind !== "proposed"
      ? (["card", "detail"] as const).flatMap((part) => {
          const source = look[part].source;
          return source && canResetFrom(source) ? [{ part, source }] : [];
        })
      : [];
  const menu: ConsoleMenuItem[] = resets.map(({ part, source }) => ({
    key: `reset-${part}`,
    label: part === "card" ? t("action.resetCard") : t("action.resetDetail"),
    onPress: () => setResetting({ part, source }),
  }));

  const cellLink = (p: PartLook) =>
    p.cellKey ? (
      <Link
        href={consoleItemHref("cells", p.cellKey, keep)}
        className={`rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
      >
        {p.name}
      </Link>
    ) : (
      p.name
    );

  const canvas = ({ openInspector }: ConsoleCanvasApi) => (
    <LookCanvas
      row={row}
      view={view}
      records={{
        isLoading: records.isLoading,
        isError: records.isError,
        refetch: () => void records.refetch(),
        latest,
      }}
      onShowReal={() => setView("real")}
      // Sent for review: the parts wait on the request, nothing to choose.
      onChoose={
        state?.kind === "proposed"
          ? undefined
          : (part) => {
              openInspector("draws");
              setChanging({ part });
            }
      }
    />
  );

  const latestName = latest?.title?.trim() || t("real.untitled");
  const latestHref = latest ? objectPage("entity", latest.id) : null;
  const homeName =
    row.workspaceId === null
      ? t("applies.podWide")
      : ((spaces.data ?? []).find((s) => s.id === row.workspaceId)?.name ??
        null);
  const homeHref = row.workspaceId
    ? objectPage("workspace", row.workspaceId)
    : null;
  const total = (records.data as { total?: number } | undefined)?.total;
  const entry = {
    from: "kind" as const,
    kind: row,
    part: changing?.part ?? null,
  };
  // The one move: change its look (not while a change waits for review).
  const primary =
    state?.kind === "proposed" || !look || look === "failed" ? null : (
      <Button
        size="sm"
        radius="md"
        color={changing ? "default" : "primary"}
        variant={changing ? "flat" : "solid"}
        aria-pressed={changing !== null}
        onPress={() => setChanging(changing ? null : { part: null })}
      >
        {t("use.open.kind")}
      </Button>
    );

  return (
    <>
      <ObjectConsole<LookView>
        back={back}
        Icon={mark.Icon}
        color={mark.color}
        title={row.name}
        badge={lookBadge(row, state, t)}
        summary={lookSummary(look, t)}
        primary={primary}
        menu={menu}
        sheet={
          changing
            ? {
                title: useItForTitle(entry, t),
                onClose: () => setChanging(null),
                content: (
                  <UseItForSheet
                    // A part chosen from the canvas starts a fresh sheet.
                    key={changing.part ?? "-"}
                    entry={entry}
                    onClose={() => setChanging(null)}
                  />
                ),
              }
            : null
        }
        views={[
          { key: "preview", label: t("view.preview") },
          { key: "real", label: t("view.real") },
        ]}
        view={view}
        onView={setView}
        canvasCaption={
          view === "real" && latest ? (
            latestHref ? (
              <Link
                href={latestHref}
                className="rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
              >
                {t("real.caption", { name: latestName, kind: row.name })}
              </Link>
            ) : (
              t("real.caption", { name: latestName, kind: row.name })
            )
          ) : undefined
        }
        canvas={canvas}
        inspector={[
          {
            key: "draws",
            label: t("tab.draws"),
            content: (
              <>
                <InspectorSection title={t("draws.cells")} defaultOpen>
                  {look && look !== "failed" ? (
                    <div className="flex flex-col gap-1">
                      {(["card", "detail"] as const).map((part) => (
                        <div
                          key={part}
                          className="flex items-center justify-between gap-2 py-1 text-[12.5px]"
                        >
                          <span className="w-14 shrink-0 text-foreground/65">
                            {partWord(part)}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-right text-foreground">
                            {cellLink(look[part])}
                          </span>
                        </div>
                      ))}
                      {state?.kind === "proposed" && (
                        <Button
                          as={Link}
                          href={
                            state.proposalId
                              ? navHref("review", { focus: state.proposalId })
                              : navHref("review")
                          }
                          size="sm"
                          variant="light"
                          radius="md"
                          className="self-start"
                        >
                          {t("action.openRequest")}
                        </Button>
                      )}
                      <p className="pt-1 text-[11.5px] text-foreground/65">
                        {t("explain")}
                      </p>
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-foreground/65">
                      {look === "failed" ? t("row.failed") : t("row.loading")}
                    </p>
                  )}
                </InspectorSection>
                {look && look !== "failed" && (
                  <InspectorSection title={t("draws.chosen")}>
                    {(["card", "detail"] as const).map((part) => (
                      <InspectorFact key={part} label={partWord(part)}>
                        {chosenWord(look[part], t)}
                      </InspectorFact>
                    ))}
                  </InspectorSection>
                )}
              </>
            ),
          },
          {
            key: "applies",
            label: t("tab.applies"),
            content: (
              <>
                <InspectorSection title={t("applies.records")} defaultOpen>
                  {records.isError ? (
                    <ResourceRowError
                      message={t("applies.failed")}
                      onRetry={() => void records.refetch()}
                    />
                  ) : (
                    <>
                      <InspectorFact label={t("applies.records")}>
                        {typeof total === "number"
                          ? t("applies.count", { n: total })
                          : "…"}
                      </InspectorFact>
                      {latest && (
                        <InspectorFact label={t("applies.latest")}>
                          {latestHref ? (
                            <Link
                              href={latestHref}
                              className="rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                            >
                              {latestName}
                            </Link>
                          ) : (
                            latestName
                          )}
                        </InspectorFact>
                      )}
                    </>
                  )}
                </InspectorSection>
                <InspectorSection title={t("applies.home")}>
                  <InspectorFact label={t("applies.home")}>
                    {homeHref && homeName ? (
                      <Link
                        href={homeHref}
                        className="rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                      >
                        {homeName}
                      </Link>
                    ) : (
                      (homeName ?? (spaces.isError ? t("state.failed") : "…"))
                    )}
                  </InspectorFact>
                </InspectorSection>
              </>
            ),
          },
        ]}
      />
      <ConfirmModal
        isOpen={resetting !== null}
        onClose={() => setResetting(null)}
        onConfirm={() => {
          if (!resetting) return;
          const scope = resetScopeOf(resetting.source);
          if (!scope) return;
          send(
            {
              kind: {
                slug: row.slug,
                name: row.name,
                workspaceId: row.workspaceId,
              },
              part: resetting.part,
              cellKey: null,
              scope,
            },
            () => setResetting(null)
          );
        }}
        title={t("reset.title", {
          part: resetting ? partWord(resetting.part) : "",
          name: row.name,
        })}
        consequence={t("reset.consequence", {
          name: row.name,
          who: t(
            `reset.who.${resetScopeOf(resetting?.source ?? null) ?? "pod"}`
          ),
        })}
        confirmLabel={t("reset.confirm")}
        isPending={resetting !== null && isPending}
      />
    </>
  );
}

/**
 * The look's canvas. Preview: each part's cell, as its own page draws it
 * (Synap's default has no cell: its mark). Real data: the kind's latest
 * record drawn as its card and its detail by the one renderer resolution,
 * the two frames mounted only on this view (the content-renderer tripwire
 * lists this site).
 */
export function LookCanvas({
  row,
  view,
  records,
  onShowReal,
  onChoose,
}: {
  row: KindLookRow;
  view: LookView;
  /** A cell made for a record: show it on the kind's latest record. */
  onShowReal?: () => void;
  /** A part Synap's default draws: choose a cell for it. */
  onChoose?: (part: LookPart) => void;
  records: {
    isLoading: boolean;
    isError: boolean;
    refetch: () => void;
    latest: {
      id: string;
      title?: string | null;
      workspaceId?: string | null;
    } | null;
  };
}) {
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const { Icon, color } = objectMark(row.slug);
  const look = row.look;
  const latest = records.latest;
  const partWord = (part: LookPart) =>
    part === "card" ? t("change.part.card") : t("change.part.detail");
  return look === null ? (
    <div className="h-40 shimmer-pulse rounded-xl bg-foreground/[0.04]" />
  ) : look === "failed" ? (
    <p className="text-[12.5px] text-status-down">{t("row.failed")}</p>
  ) : view === "preview" ? (
    <LookPreview
      look={look}
      Icon={Icon}
      color={color}
      partWord={partWord}
      onShowReal={onShowReal}
      onChoose={onChoose}
    />
  ) : records.isLoading ? (
    <div className="h-40 shimmer-pulse rounded-xl bg-foreground/[0.04]" />
  ) : records.isError ? (
    <PreviewState
      kind="failed"
      Icon={Icon}
      title={t("real.failed")}
      onRetry={records.refetch}
    />
  ) : !latest ? (
    <PreviewState
      kind="empty"
      Icon={Icon}
      color={color}
      title={shell("state.empty.title")}
      body={t("real.none", { kind: row.name })}
    />
  ) : (
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      {(["entity-card", "entity-detail"] as const).map((slot) => {
        // Pod admin draws a module cell or an HTML page cell; a chosen cell
        // it cannot draw (no source, a page too large to run) is named,
        // never passed off as Synap's default look.
        const part = slot === "entity-card" ? look.card : look.detail;
        return (
          <figure key={slot} className="flex flex-col gap-2">
            <figcaption className="text-center text-[12px] text-foreground/65">
              {partWord(slot === "entity-card" ? "card" : "detail")}
            </figcaption>
            <RenderedObject
              subject={{
                kind: "entity",
                slot,
                entityId: latest.id,
                profileSlug: row.slug,
              }}
              workspaceId={latest.workspaceId ?? null}
              title={latest.title?.trim() || t("real.untitled")}
              // An editor checks the look here: a page too large to run says so.
              sayTooLarge
              fallback={
                <div className="h-28">
                  <IdentityMark
                    Icon={Icon}
                    color={color}
                    label={
                      // Only a part someone CHOSE names its cell: Synap's
                      // default also answers a cell key (its built-in
                      // cell, `__entity-block`), and that part is drawn
                      // by Synap's default look, not by "a cell pod admin
                      // can't draw" (founder dogfood, 8 Dec 2026).
                      part.cellKey && !isDefaultPart(part)
                        ? t("preview.appDraws", { name: part.name })
                        : t("preview.default")
                    }
                  />
                </div>
              }
            />
          </figure>
        );
      })}
    </div>
  );
}

/**
 * The look's Preview: each part a cell draws, as its own page draws it, and
 * the parts Synap's default draws said ONCE, with Choose a cell.
 */
function LookPreview({
  look,
  Icon,
  color,
  partWord,
  onShowReal,
  onChoose,
}: {
  look: { card: PartLook; detail: PartLook };
  Icon: ReturnType<typeof objectMark>["Icon"];
  color?: string;
  partWord: (part: LookPart) => string;
  onShowReal?: () => void;
  onChoose?: (part: LookPart) => void;
}) {
  const t = kindLooksT();
  const shell = useT(CATALOGS);
  const defaults = LOOK_PARTS.filter((p) => isDefaultPart(look[p]));
  const drawn = LOOK_PARTS.filter((p) => !isDefaultPart(look[p]));
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      {drawn.map((part) => (
        <figure key={part} className="flex flex-col gap-2">
          <figcaption className="text-center text-[12px] text-foreground/65">
            {t("preview.part", { part: partWord(part), name: look[part].name })}
          </figcaption>
          {look[part].cellKey ? (
            <CellPreview
              cellKey={look[part].cellKey!}
              title={look[part].name}
              invite={
                onShowReal
                  ? { label: shell("action.showReal"), onPress: onShowReal }
                  : null
              }
            />
          ) : (
            // A renderer that is not a cell (a view, an app's own): the app
            // draws it.
            <PreviewState
              kind="app"
              Icon={Icon}
              color={color}
              title={shell("state.app.title")}
              body={shell("state.app.body")}
            />
          )}
        </figure>
      ))}
      {defaults.length > 0 && (
        <PreviewState
          kind="app"
          Icon={Icon}
          color={color}
          title={t("default.title")}
          body={t("default.body", {
            parts: defaults.length === 2 ? "both" : defaults[0]!,
          })}
          action={
            onChoose
              ? {
                  label: t("default.choose"),
                  onPress: () => onChoose(defaults[0]!),
                }
              : null
          }
        />
      )}
    </div>
  );
}

function chosenWord(p: PartLook, t: ReturnType<typeof kindLooksT>): string {
  switch (p.chosenBy) {
    case "you":
      return t("chosen.you");
    case "space":
      return t("chosen.space");
    case "pod":
      return t("chosen.pod");
    default:
      return t("chosen.builtIn");
  }
}
