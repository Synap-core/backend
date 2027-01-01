"use client";

/**
 * Settings › Renderers › Packs: the pod's renderer packs (decision d69849d3),
 * from ONE pure view (`packsView`, `packs-model.ts`). One row per installed
 * pack: its name (Synap's own pack by the one name the page gives it,
 * "Synap’s renderers"), the day its version was installed (the version
 * itself in a tooltip), a "Default" mark on the default pack; ⋯ Make
 * default, Remove (a confirmation first: what it drew goes back to the
 * default pack). Who draws what is the page's last section (`who-draws-card.tsx`).
 *
 * Shown with two packs or more (one pack: nothing to manage, Synap's card
 * names it). A failed read is a ResourceRowError with Retry; a refused act
 * stays on the card as an ErrorNote with the pod's words. Both writes are a
 * person's act (the doors refuse an agent); every change is in the pod's log.
 */

import { useState } from "react";
import type { TFunction } from "@synap-core/types/i18n";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Tooltip,
} from "@heroui/react";
import { MoreHorizontal, Shapes } from "lucide-react";
import { trpc } from "../../../../../lib/trpc";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { ErrorNote, errorDetail } from "../../../../_lib/copy-button";
import {
  readRenderersStatus,
  type RenderersStatus,
} from "../../../../_lib/object/content/use-object-renderer";
import { ConfirmModal } from "../../../components/confirm-modal";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { en, fr } from "../../../display/renderers/_lib/copy";
import { rendererPackName } from "../../../display/renderers/_lib/renderers-model";
import {
  packsView,
  type PackRowView,
  type PacksView,
} from "../../../display/renderers/_lib/packs-model";

export const CATALOGS = { en, fr };

/**
 * A pack's name as a person reads it: Synap's own pack by the ONE name the
 * page gives it everywhere (`renderers.name`), any other by its slug. Shared
 * with Who draws what ("Default pack (Synap’s renderers)").
 */
export function packName(slug: string | null, t: TFunction<typeof en>): string {
  return slug === null ? "" : rendererPackName(slug, t);
}

type Last = null | {
  kind: "failed";
  what: "remove" | "default";
  detail: string | null;
};

export type PacksBodyState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | {
      kind: "ready";
      view: PacksView;
      pending: "remove" | "default" | null;
      last: Last;
      onMakeDefault: (slug: string) => void;
      onRemove: (slug: string) => void;
    };

export function PacksCard() {
  const utils = trpc.useUtils();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const setChoices = trpc.renderers.setChoices.useMutation();
  const removePack = trpc.renderers.removePack.useMutation();
  const [pending, setPending] =
    useState<
      Exclude<PacksBodyState, { kind: "loading" | "failed" }>["pending"]
    >(null);
  const [last, setLast] = useState<Last>(null);

  const parsed: RenderersStatus | null = readRenderersStatus(status.data);

  async function act(which: "remove" | "default", run: () => Promise<unknown>) {
    setLast(null);
    setPending(which);
    try {
      await run();
    } catch (err) {
      setLast({ kind: "failed", what: which, detail: errorDetail(err) });
    } finally {
      setPending(null);
      // Every frame redraws with the new packs.
      void utils.renderers.invalidate();
    }
  }

  if (status.isLoading) return <PacksBody state={{ kind: "loading" }} />;
  if (status.isError || !parsed)
    return (
      <PacksBody
        state={{ kind: "failed", onRetry: () => void status.refetch() }}
      />
    );
  const view = packsView(parsed);
  // One pack: nothing to manage (OMIT).
  if (!view.show) return null;
  return (
    <PacksBody
      state={{
        kind: "ready",
        view,
        pending,
        last,
        onMakeDefault: (slug) =>
          void act("default", () => setChoices.mutateAsync({ default: slug })),
        onRemove: (slug) =>
          void act("remove", () => removePack.mutateAsync({ slug })),
      }}
    />
  );
}

/** The card in each state it answers (rendered by the tests as-is). */
export function PacksBody({ state }: { state: PacksBodyState }) {
  const t = useT(CATALOGS);
  return (
    <SectionCard title={t("packs.title")} hint={t("packs.hint")}>
      {state.kind === "loading" ? (
        <div aria-busy="true">
          <ResourceRowSkeleton count={2} />
        </div>
      ) : state.kind === "failed" ? (
        <ResourceRowError
          message={t("packs.read.failed")}
          onRetry={state.onRetry}
        />
      ) : (
        <Ready state={state} />
      )}
    </SectionCard>
  );
}

function Ready({
  state,
}: {
  state: Extract<PacksBodyState, { kind: "ready" }>;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const [removing, setRemoving] = useState<PackRowView | null>(null);
  const { view, pending, last } = state;
  const busy = pending !== null;
  const nameOf = (slug: string | null) => packName(slug, t);

  return (
    <div className="flex flex-col gap-4" aria-busy={busy || undefined}>
      <div className="flex flex-col gap-1">
        {view.packs.map((p) => (
          <ResourceRow
            key={p.slug}
            Icon={Shapes}
            primary={nameOf(p.slug)}
            secondary={
              // A pack's version reads as the day it was installed; the
              // machine version (`h-<hash>`) is on demand.
              <Tooltip
                content={t("packs.version", { version: p.version })}
                delay={400}
              >
                <span tabIndex={0} className="rounded-sm">
                  {p.versionInstalledAt
                    ? t("packs.installed", {
                        date: formatAbsoluteDate(
                          p.versionInstalledAt,
                          Date.now(),
                          { locale }
                        ),
                      })
                    : t("packs.installed.undated")}
                </span>
              </Tooltip>
            }
            status={
              p.isDefault
                ? { kind: "healthy", label: t("packs.default") }
                : undefined
            }
            actions={
              p.menu.length > 0 ? (
                <Dropdown>
                  <DropdownTrigger>
                    <Button
                      isIconOnly
                      size="sm"
                      variant="light"
                      radius="full"
                      isDisabled={busy}
                      aria-label={t("packs.action.more", {
                        name: nameOf(p.slug),
                      })}
                      className="text-foreground/55"
                    >
                      <MoreHorizontal className="h-3.5 w-3.5" />
                    </Button>
                  </DropdownTrigger>
                  <DropdownMenu
                    aria-label={t("packs.action.more", {
                      name: nameOf(p.slug),
                    })}
                  >
                    {p.menu.map((item) => (
                      <DropdownItem
                        key={item}
                        className={
                          item === "remove" ? "text-danger" : undefined
                        }
                        onPress={() =>
                          item === "remove"
                            ? setRemoving(p)
                            : state.onMakeDefault(p.slug)
                        }
                      >
                        {t(
                          item === "remove"
                            ? "packs.action.remove"
                            : "packs.action.makeDefault"
                        )}
                      </DropdownItem>
                    ))}
                  </DropdownMenu>
                </Dropdown>
              ) : undefined
            }
          />
        ))}
      </div>

      {last?.kind === "failed" && (
        <div className="px-3">
          <ErrorNote
            message={t(
              last.what === "remove"
                ? "packs.remove.failed"
                : "packs.default.failed"
            )}
            detail={last.detail}
          />
        </div>
      )}

      <ConfirmModal
        isOpen={removing !== null}
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) state.onRemove(removing.slug);
          setRemoving(null);
        }}
        title={t("packs.remove.title", {
          name: nameOf(removing?.slug ?? null),
        })}
        consequence={t("packs.remove.consequence")}
        confirmLabel={t("packs.action.remove")}
        confirmColor="danger"
        isPending={pending === "remove"}
      />
    </div>
  );
}
