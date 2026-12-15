"use client";

/**
 * Display › Renderers › Who draws what: the page's second tab (founder,
 * 14 Dec 2026: a tab of the page, not a section under the packs). Each
 * content type a pack other than the default can draw, by group (a Select's
 * label is not drawn when it only repeats its group's heading, "Documents"
 * under "Documents"), with a choice of pack ("Default pack (…)" or one that
 * declares it); Save sends only what changed (`renderers.setChoices`). Save
 * is filled only while a choice waits to be saved: at rest the tab has no
 * filled button. From ONE pure view (`packsView`, `packs-model.ts`).
 *
 * The tab is always there; what it answers:
 *   one pack or none   INVITE: one sentence and the door to the catalog,
 *                      where a second pack is found (never an empty picker)
 *   two packs or more  the choices; none to make (no other pack declares a
 *                      type): EXPLAIN, one line
 *   a failed read      a ResourceRowError with Retry
 *
 * The tab's label is the heading: the tab draws no second "Who draws what".
 * The write is a person's act (the door refuses an agent).
 */

import { useState } from "react";
import { Button, Select, SelectItem } from "@heroui/react";
import Link from "next/link";
import { trpc } from "../../../../../lib/trpc";
import { navHref } from "../../../../../lib/console-nav";
import { useT } from "../../../../../lib/i18n/locale-provider";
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
import {
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { CATALOGS, packName } from "./packs-card";
import { choicesPatch, packsView, type PacksView } from "./packs-model";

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
  null | { kind: "saved" } | { kind: "failed"; detail: string | null };

export type WhoDrawsBodyState =
  | { kind: "loading" }
  | { kind: "failed"; onRetry: () => void }
  | { kind: "invite" }
  | {
      kind: "ready";
      view: PacksView;
      dirty: boolean;
      pending: boolean;
      last: Last;
      onPick: (type: string, slug: string | null) => void;
      onSave: () => void;
    };

export function WhoDrawsCard() {
  const utils = trpc.useUtils();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const setChoices = trpc.renderers.setChoices.useMutation();
  const [draft, setDraft] = useState<Record<string, string | null>>({});
  const [pending, setPending] = useState(false);
  const [last, setLast] = useState<Last>(null);

  const parsed: RenderersStatus | null = readRenderersStatus(status.data);

  if (status.isLoading) return <WhoDrawsBody state={{ kind: "loading" }} />;
  if (status.isError || !parsed)
    return (
      <WhoDrawsBody
        state={{ kind: "failed", onRetry: () => void status.refetch() }}
      />
    );
  const view = packsView(parsed, draft);
  // One pack: nothing to choose yet, and the person can change that.
  if (!view.show) return <WhoDrawsBody state={{ kind: "invite" }} />;
  const patch = choicesPatch(parsed, draft);

  async function save() {
    setLast(null);
    setPending(true);
    try {
      await setChoices.mutateAsync({ types: patch });
      setDraft({});
      setLast({ kind: "saved" });
    } catch (err) {
      setLast({ kind: "failed", detail: errorDetail(err) });
    } finally {
      setPending(false);
      // Every frame redraws with the new choices.
      void utils.renderers.invalidate();
    }
  }

  return (
    <WhoDrawsBody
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
        onSave: () => void save(),
      }}
    />
  );
}

/** The tab in each state it answers (rendered by the tests as-is). */
export function WhoDrawsBody({ state }: { state: WhoDrawsBodyState }) {
  const t = useT(CATALOGS);
  return (
    <section aria-label={t("packs.who.title")} className="flex flex-col gap-3">
      {state.kind === "loading" ? (
        <div aria-busy="true">
          <ResourceRowSkeleton count={3} />
        </div>
      ) : state.kind === "failed" ? (
        <ResourceRowError
          message={t("packs.read.failed")}
          onRetry={state.onRetry}
        />
      ) : state.kind === "invite" ? (
        <div className="flex flex-col items-start gap-3">
          <p className="text-[12.5px] text-foreground/75">
            {t("packs.who.invite")}
          </p>
          <Button
            as={Link}
            href={navHref("marketplace")}
            size="sm"
            radius="md"
            color="primary"
          >
            {t("packs.who.invite.action")}
          </Button>
        </div>
      ) : (
        <Ready state={state} />
      )}
    </section>
  );
}

function Ready({
  state,
}: {
  state: Extract<WhoDrawsBodyState, { kind: "ready" }>;
}) {
  const t = useT(CATALOGS);
  const tt = useT(TYPE_CATALOGS);
  const { view, pending, last } = state;
  const nameOf = (slug: string | null) => packName(view, slug, t);
  const typeLabel = (type: string) => {
    const k = contentTypeKey(type);
    return k.key === "localPack.type.view"
      ? tt(k.key, { name: k.name })
      : tt(k.key);
  };

  if (view.groups.length === 0) {
    return (
      <p className="text-[12.5px] text-foreground/75">
        {t("packs.who.nothing")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3" aria-busy={pending || undefined}>
      <p className="text-[12.5px] text-foreground/65">{t("packs.who.hint")}</p>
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
              isDisabled={pending}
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
          isDisabled={!state.dirty}
          isLoading={pending}
          onPress={state.onSave}
        >
          {t("packs.who.save")}
        </Button>
      </div>
      {last?.kind === "failed" && (
        <ErrorNote message={t("packs.who.failed")} detail={last.detail} />
      )}
    </div>
  );
}
