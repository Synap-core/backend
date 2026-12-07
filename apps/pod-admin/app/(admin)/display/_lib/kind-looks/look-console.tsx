"use client";

/**
 * One kind's look, as its own page (`/display/looks/kinds/<slug>`): the canvas draws what each part of
 * the look draws (Preview: the cell of each part, as its own page draws it;
 * Real data: the kind's latest record drawn as every surface draws it, by
 * the one renderer resolution), and the inspector says which cell draws
 * each part and who chose it (What it draws), and which records it reaches
 * (Applies to). Changing a part happens in the inspector, step by step
 * (`ChangeLook`); resetting one is in the ⋯ menu, confirmed.
 *
 * Not here yet: drawing a look on sample data (pod admin has no sample
 * records) and the history of a look's changes (no read of it exists).
 */
import { Button } from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { navHref } from "../../../../../lib/console-nav";
import { trpc } from "../../../../../lib/trpc";
import { objectMark } from "../../../../_lib/object/kind-icon";
import { objectPage } from "../../../../_lib/object/content/markdown-model";
import { RenderedObject } from "../../../../_lib/object/content/rendered-object";
import { ConfirmModal } from "../../../components/confirm-modal";
import { ResourceRowError } from "../../../components/resource-row";
import { CellPreview } from "../console/cell-preview";
import { IdentityMark } from "../console/cell-thumb";
import {
  InspectorFact,
  InspectorSection,
  ObjectConsole,
  type ConsoleBack,
  type ConsoleMenuItem,
} from "../console/object-console";
import { consoleItemHref } from "../display-tabs";
import { FOCUS_OUTLINE } from "../focus";
import { ChangeLook } from "./change-look";
import { kindLooksT } from "./copy";
import {
  canResetFrom,
  resetScopeOf,
  type CellMetaLike,
  type KindLookRow,
  type LookPart,
  type LookSource,
  type PartLook,
} from "./kind-looks-model";
import { lookBadge } from "./look-badge";
import { useLookStates, useLookWrite } from "./use-look-write";

export type LookView = "preview" | "real";

export function LookConsole({
  row,
  back,
  cells,
}: {
  row: KindLookRow;
  back: ConsoleBack;
  cells: {
    data?: readonly CellMetaLike[];
    isError: boolean;
    isLoading: boolean;
  };
}) {
  const t = kindLooksT();
  const [view, setView] = useState<LookView>("preview");
  const [changing, setChanging] = useState<LookPart | null>(null);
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
        href={consoleItemHref("cells", p.cellKey)}
        className={`rounded-sm underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground ${FOCUS_OUTLINE}`}
      >
        {p.name}
      </Link>
    ) : (
      p.name
    );

  const canvas = (
    <LookCanvas
      row={row}
      view={view}
      records={{
        isLoading: records.isLoading,
        isError: records.isError,
        refetch: () => void records.refetch(),
        latest,
      }}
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

  return (
    <>
      <ObjectConsole<LookView>
        back={back}
        Icon={mark.Icon}
        color={mark.color}
        title={row.name}
        badge={lookBadge(row, state, t)}
        summary={t("section.hint")}
        menu={menu}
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
                        <div key={part} className="flex flex-col">
                          <div className="flex items-center justify-between gap-2 py-1 text-[12.5px]">
                            <span className="w-14 shrink-0 text-foreground/65">
                              {partWord(part)}
                            </span>
                            <span className="min-w-0 flex-1 truncate text-foreground">
                              {cellLink(look[part])}
                            </span>
                            {state?.kind === "proposed" ? null : (
                              <Button
                                size="sm"
                                radius="md"
                                variant="flat"
                                aria-expanded={changing === part}
                                onPress={() =>
                                  setChanging(changing === part ? null : part)
                                }
                              >
                                {t("action.change")}
                              </Button>
                            )}
                          </div>
                          {changing === part && (
                            <ChangeLook
                              part={part}
                              kind={row}
                              cells={cells}
                              onDone={() => setChanging(null)}
                            />
                          )}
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
}: {
  row: KindLookRow;
  view: LookView;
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
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      {(["card", "detail"] as const).map((part) => (
        <figure key={part} className="flex flex-col gap-2">
          <figcaption className="text-center text-[12px] text-foreground/65">
            {t("preview.part", {
              part: partWord(part),
              name: look[part].name,
            })}
          </figcaption>
          {look[part].cellKey ? (
            <CellPreview
              cellKey={look[part].cellKey!}
              title={look[part].name}
            />
          ) : (
            <div className="h-28">
              <IdentityMark
                Icon={Icon}
                color={color}
                label={t("preview.default")}
              />
            </div>
          )}
        </figure>
      ))}
    </div>
  ) : records.isLoading ? (
    <div className="h-40 shimmer-pulse rounded-xl bg-foreground/[0.04]" />
  ) : records.isError ? (
    <ResourceRowError message={t("real.failed")} onRetry={records.refetch} />
  ) : !latest ? (
    <p className="py-10 text-center text-[12.5px] text-foreground/65">
      {t("real.none", { kind: row.name })}
    </p>
  ) : (
    <div className="mx-auto flex max-w-xl flex-col gap-5">
      {(["entity-card", "entity-detail"] as const).map((slot) => (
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
            fallback={
              <div className="h-28">
                <IdentityMark
                  Icon={Icon}
                  color={color}
                  label={t("preview.default")}
                />
              </div>
            }
          />
        </figure>
      ))}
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
