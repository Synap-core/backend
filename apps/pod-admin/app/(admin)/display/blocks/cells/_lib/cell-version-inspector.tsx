"use client";

/**
 * The cell page's inspector parts for a custom cell's versions: its
 * description and its name (the form over the selected version), the
 * JSON behind its props and reads (Advanced), and the version list. Drawn by
 * `cell-console.tsx`; every rule they draw is `cell-versions-model.ts`.
 */
import { Button, Input, Textarea } from "@heroui/react";
import { useState } from "react";
import type { TFunction } from "@synap-core/types/i18n";
import { formatRelative } from "@synap-core/types/value-format";
import {
  useConsoleLocale,
  useT,
} from "../../../../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../../../components/resource-row";
import { StatusPill } from "../../../../components/status-pill";
import {
  mayRevise,
  versionMark,
  type CellDraftForm,
  type FormProblems,
} from "./cell-versions-model";
import { CATALOGS, type en } from "./copy";
import type { CellVersions } from "./use-cell-versions";

type Words = TFunction<typeof en>;

/**
 * Its description and its name: the form over the selected version. The
 * description describes the cell; nothing generates code from it, so it is
 * labelled for what it is (review round, 8 Dec 2026).
 */
export function SettingsForm({
  form,
  set,
  problems,
  editable,
  ready,
  failed,
  onRetry,
  selected,
  dirty,
  onDiscard,
}: {
  form: CellDraftForm;
  set: (field: keyof CellDraftForm) => (value: string) => void;
  problems: FormProblems;
  editable: boolean;
  ready: boolean;
  failed: boolean;
  onRetry: () => void;
  selected: number | null;
  dirty: boolean;
  onDiscard: () => void;
}) {
  const t = useT(CATALOGS);
  if (failed) {
    return (
      <ResourceRowError message={t("cells.props.failed")} onRetry={onRetry} />
    );
  }
  if (!ready) {
    return (
      <div className="h-24 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
    );
  }
  if (!editable) {
    return (
      <div className="flex flex-col gap-2 text-[12.5px] text-foreground">
        <p className="whitespace-pre-wrap">
          {form.description || t("cells.noDescription")}
        </p>
        <p className="text-[12px] text-foreground/65">
          {t("cells.form.readOnly")}
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <Textarea
        label={t("cells.form.description")}
        labelPlacement="outside"
        placeholder={t("cells.form.descriptionHint")}
        description={t("cells.form.descriptionNote")}
        value={form.description}
        onValueChange={set("description")}
        minRows={3}
        maxRows={10}
      />
      <Input
        label={t("cells.form.name")}
        labelPlacement="outside"
        value={form.name}
        onValueChange={set("name")}
        isInvalid={problems.name !== undefined}
        errorMessage={problems.name ? t("cells.form.required.name") : undefined}
        autoComplete="off"
      />
      <p className="text-[12px] text-foreground/65">
        {selected !== null
          ? t("cells.form.fromVersion", { n: selected })
          : t("cells.form.first")}
      </p>
      {dirty && (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="self-start"
          onPress={onDiscard}
        >
          {t("cells.form.discard")}
        </Button>
      )}
    </div>
  );
}

export function JsonField({
  label,
  value,
  onChange,
  problem,
  t,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  problem: FormProblems[keyof FormProblems];
  t: Words;
}) {
  return (
    <Textarea
      label={label}
      labelPlacement="outside"
      value={value}
      onValueChange={onChange}
      minRows={4}
      maxRows={16}
      spellCheck="false"
      isInvalid={problem !== undefined}
      errorMessage={
        problem === "json"
          ? t("cells.form.json")
          : problem === "object"
            ? t("cells.form.object")
            : undefined
      }
      classNames={{ input: "font-mono text-[12px] leading-5" }}
    />
  );
}

/**
 * Every kept version, newest first: its state as a mark, when it was kept,
 * and "Revise as new draft". Pressing one opens it (the canvas, the form and
 * the header follow); locked while the form holds unsaved changes.
 */
export function VersionList({
  versions,
  dirty,
  locale,
  onRevise,
}: {
  versions: CellVersions;
  dirty: boolean;
  locale: ReturnType<typeof useConsoleLocale>;
  onRevise: (version: number) => void;
}) {
  const t = useT(CATALOGS);
  const [all, setAll] = useState(false);
  if (versions.list.isError) {
    return (
      <ResourceRowError
        message={t("cells.versions.failed")}
        onRetry={() => void versions.list.refetch()}
      />
    );
  }
  if (versions.list.isLoading) {
    return (
      <div className="h-16 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
    );
  }
  if (versions.rows.length === 0) {
    return (
      <p className="text-[12px] text-foreground/65">
        {t("cells.versions.none")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      {dirty && (
        <p className="text-[12px] text-foreground/65">
          {t("cells.versions.unsaved")}
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {shownVersions(versions.rows, versions.selected, all).map((r) => {
          const mark = versionMark(r.state);
          const current = r.version === versions.selected;
          return (
            <li key={r.version} className="flex items-center gap-1">
              <Button
                size="sm"
                radius="md"
                variant={current ? "flat" : "light"}
                aria-current={current ? "true" : undefined}
                isDisabled={dirty && !current}
                onPress={() => versions.pick(r.version)}
                className="min-w-0 flex-1 justify-start"
              >
                <StatusPill
                  kind={mark.kind}
                  label={t(mark.key, { n: r.version })}
                />
                <span className="truncate text-[11.5px] text-foreground/60">
                  {formatRelative(r.createdAt, Date.now(), { locale })}
                </span>
              </Button>
              {mayRevise(r, versions.authority) && current && !dirty && (
                <Button
                  size="sm"
                  radius="md"
                  variant="light"
                  isDisabled={versions.busy}
                  onPress={() => onRevise(r.version)}
                >
                  {t("cells.versions.revise")}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {!all && versions.rows.length > VERSIONS_SHOWN && (
        <Button
          size="sm"
          radius="md"
          variant="light"
          className="self-start"
          onPress={() => setAll(true)}
        >
          {t("cells.versions.showAll", { n: versions.rows.length })}
        </Button>
      )}
    </div>
  );
}

/** The newest versions shown before "Show all N" (ui-composition §4). */
const VERSIONS_SHOWN = 5;

/** The capped list, which always keeps the opened version in it. */
function shownVersions<R extends { version: number }>(
  rows: readonly R[],
  selected: number | null,
  all: boolean
): R[] {
  if (all || rows.length <= VERSIONS_SHOWN) return [...rows];
  const head = rows.slice(0, VERSIONS_SHOWN);
  const opened = rows.find((r) => r.version === selected);
  return opened && !head.includes(opened) ? [...head, opened] : head;
}
