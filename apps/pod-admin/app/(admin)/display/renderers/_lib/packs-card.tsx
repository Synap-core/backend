"use client";

/**
 * Display › Renderers › Packs: the pod's renderer packs (decision d69849d3)
 * and who draws what, from ONE pure view (`packsView`, `packs-model.ts`).
 *
 *   Packs           one row per installed pack: its name, the day its
 *                   version was installed (the version itself in a
 *                   tooltip), a "Default" mark on the default pack; ⋯ Make default,
 *                   Remove (a confirmation first: what it drew goes back to
 *                   the default pack)
 *   Who draws what  each content type another pack can draw, by group (a
 *                   Select's label is not drawn when it only repeats its
 *                   group's heading, "Documents" under "Documents"), with
 *                   a choice of pack ("Default pack (…)" or one that
 *                   declares it); Save sends only what changed
 *                   (`renderers.setChoices`). Save is filled only while a
 *                   choice waits to be saved: at rest the card has no
 *                   filled button.
 *
 * Shown with two packs or more (one pack: nothing to choose, Synap's card
 * names it). A failed read is a ResourceRowError with Retry; a refused act
 * stays on the card as an ErrorNote with the pod's words. Both writes are a
 * person's act (the doors refuse an agent); every change is in the pod's log.
 */

import { useState } from "react";
import { formatAbsoluteDate } from "@synap-core/types/value-format";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Select,
  SelectItem,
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
import {
  contentTypeKey,
  en as typeEn,
  fr as typeFr,
} from "../../../../_lib/object/content/local-pack/copy";
import type { ContentTypeGroup } from "../../../../_lib/object/content/local-pack/local-pack-model";
import { ConfirmModal } from "../../../components/confirm-modal";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { en, fr } from "./copy";
import {
  choicesPatch,
  packsView,
  type PackRowView,
  type PacksView,
} from "./packs-model";

const CATALOGS = { en, fr };
const TYPE_CATALOGS = { en: typeEn, fr: typeFr };

const GROUP_KEYS = {
  documents: "localPack.group.documents",
  views: "localPack.group.views",
  records: "localPack.group.records",
  engine: "localPack.group.engine",
  console: "localPack.group.console",
} as const satisfies Record<ContentTypeGroup, keyof typeof typeEn>;

/** The choice that means "the default pack draws it" in a Select. */
const DEFAULT_KEY = "__default";

type Last =
  | null
  | { kind: "saved" }
  | {
      kind: "failed";
      what: "save" | "remove" | "default";
      detail: string | null;
    };

export type PacksBodyState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | {
      kind: "ready";
      view: PacksView;
      dirty: boolean;
      pending: "save" | "remove" | "default" | null;
      last: Last;
      onPick: (type: string, slug: string | null) => void;
      onSave: () => void;
      onMakeDefault: (slug: string) => void;
      onRemove: (slug: string) => void;
    };

export function PacksCard() {
  const utils = trpc.useUtils();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const setChoices = trpc.renderers.setChoices.useMutation();
  const removePack = trpc.renderers.removePack.useMutation();
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const [pending, setPending] =
    useState<
      Exclude<PacksBodyState, { kind: "loading" | "failed" }>["pending"]
    >(null);
  const [last, setLast] = useState<Last>(null);

  const parsed: RenderersStatus | null = readRenderersStatus(status.data);

  async function act(
    which: "save" | "remove" | "default",
    run: () => Promise<unknown>
  ) {
    setLast(null);
    setPending(which);
    try {
      await run();
      if (which === "save") {
        setDraft({});
        setLast({ kind: "saved" });
      }
    } catch (err) {
      setLast({ kind: "failed", what: which, detail: errorDetail(err) });
    } finally {
      setPending(null);
      // Every frame redraws with the new choices.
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
  const view = packsView(parsed, draft);
  // One pack: nothing to choose (OMIT).
  if (!view.show) return null;
  const patch = choicesPatch(parsed, draft);
  return (
    <PacksBody
      state={{
        kind: "ready",
        view,
        dirty: Object.keys(patch).length > 0,
        pending,
        last,
        onPick: (type, slug) => {
          setLast(null);
          setDraft((d) => ({ ...d, [type]: slug }));
        },
        onSave: () =>
          void act("save", () => setChoices.mutateAsync({ types: patch })),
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
  const tt = useT(TYPE_CATALOGS);
  const locale = useConsoleLocale();
  const [removing, setRemoving] = useState<PackRowView | null>(null);
  const { view, pending, last } = state;
  const busy = pending !== null;
  const nameOf = (slug: string | null) =>
    slug === null
      ? ""
      : (view.packs.find((p) => p.slug === slug)?.synap ?? false)
        ? t("packs.synap")
        : slug;
  const typeLabel = (type: string) => {
    const k = contentTypeKey(type);
    return k.key === "localPack.type.view"
      ? tt(k.key, { name: k.name })
      : tt(k.key);
  };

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

      {view.groups.length > 0 && (
        <section
          aria-label={t("packs.who.title")}
          className="flex flex-col gap-3 px-3"
        >
          <div className="flex flex-col gap-0.5">
            <h3 className="text-[13px] font-semibold">
              {t("packs.who.title")}
            </h3>
            <p className="text-[12.5px] text-foreground/65">
              {t("packs.who.hint")}
            </p>
          </div>
          {view.groups.map(({ group, rows }) => (
            <div key={group} className="flex flex-col gap-2">
              <p className="text-[12px] font-medium text-foreground/70">
                {tt(GROUP_KEYS[group])}
              </p>
              {rows.map((row) => (
                <Select
                  key={row.type}
                  // The heading carries the structure: a label that only
                  // repeats it ("Documents" under "Documents") is dropped
                  // from view and kept for a screen reader.
                  label={
                    typeLabel(row.type) === tt(GROUP_KEYS[group])
                      ? undefined
                      : typeLabel(row.type)
                  }
                  aria-label={typeLabel(row.type)}
                  size="sm"
                  radius="md"
                  variant="bordered"
                  isDisabled={busy}
                  selectedKeys={[row.chosen ?? DEFAULT_KEY]}
                  disallowEmptySelection
                  onSelectionChange={(keys) => {
                    const key = Array.from(keys as Set<string>)[0];
                    if (!key) return;
                    state.onPick(row.type, key === DEFAULT_KEY ? null : key);
                  }}
                >
                  {[
                    <SelectItem key={DEFAULT_KEY}>
                      {t("packs.who.default", {
                        name: nameOf(view.defaultSlug),
                      })}
                    </SelectItem>,
                    ...row.options.map((slug) => (
                      <SelectItem key={slug}>{nameOf(slug)}</SelectItem>
                    )),
                  ]}
                </Select>
              ))}
            </div>
          ))}
          <div className="flex items-center justify-end gap-3">
            {last?.kind === "saved" && !state.dirty && (
              <p className="text-[12.5px] text-foreground/75">
                {t("packs.who.saved")}
              </p>
            )}
            <Button
              size="sm"
              radius="md"
              // Filled only while a choice waits to be saved.
              color={state.dirty ? "primary" : "default"}
              variant={state.dirty ? "solid" : "flat"}
              isDisabled={!state.dirty || (busy && pending !== "save")}
              isLoading={pending === "save"}
              onPress={state.onSave}
            >
              {t("packs.who.save")}
            </Button>
          </div>
        </section>
      )}

      {last?.kind === "failed" && (
        <div className="px-3">
          <ErrorNote
            message={t(
              last.what === "save"
                ? "packs.who.failed"
                : last.what === "remove"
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
