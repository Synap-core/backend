"use client";

/**
 * What Share's steps are made of: a step's head (Back, its name, Close in a
 * sheet), a row that leads one step further, a row that says why it does not,
 * the note over something that changed, and the step's one filled button.
 */

import type { ReactNode, Ref } from "react";
import { Button, Input } from "@heroui/react";
import {
  ChevronLeft,
  ChevronRight,
  CircleSlash,
  X,
  type LucideIcon,
} from "lucide-react";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { CopyButton } from "../../copy-button";
import { exportT } from "../export/copy";

export const LINE = "type-meta leading-relaxed text-foreground/65";

export function StepHead({
  title,
  headingRef,
  onBack,
  onClose,
}: {
  title: string;
  headingRef: Ref<HTMLHeadingElement>;
  /** Absent on the first step, unless a panel leads to it. */
  onBack?: () => void;
  /** In a sheet only: beside its button, the panel closes as any other. */
  onClose?: () => void;
}) {
  const t = exportT();
  return (
    <div className="flex min-h-10 shrink-0 items-center gap-1">
      {onBack && (
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={t("share.back")}
          onPress={onBack}
        >
          <ChevronLeft className="h-4 w-4" aria-hidden />
        </Button>
      )}
      <h2
        ref={headingRef}
        tabIndex={-1}
        className="type-row-title min-w-0 flex-1 truncate px-2 font-medium text-foreground outline-none"
      >
        {title}
      </h2>
      {onClose && (
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={resolveActionLabel(
            "close",
            "imperative",
            ambientCatalogLocale()
          )}
          onPress={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      )}
    </div>
  );
}

/** A row's mark: an icon, or a person's initials. */
function RowMark({
  icon: Icon,
  initials,
  person,
  live,
}: {
  icon: LucideIcon;
  initials?: string;
  person?: boolean;
  live?: boolean;
}) {
  return (
    <span
      aria-hidden
      className={`grid h-8 w-8 shrink-0 place-items-center text-foreground ${
        person ? "rounded-full" : "rounded-xl"
      } ${live ? "bg-status-healthy/10 text-status-healthy" : "bg-foreground/[0.06]"}`}
    >
      {initials ? (
        <span className="type-meta font-medium">{initials}</span>
      ) : (
        <Icon className="h-4 w-4" />
      )}
    </span>
  );
}

function RowText({
  title,
  line,
  warns,
  wraps,
}: {
  title: string;
  line?: ReactNode;
  /** The line asks to be looked at. */
  warns?: boolean;
  /** A reason is read whole. */
  wraps?: boolean;
}) {
  return (
    <span className="flex min-w-0 flex-1 flex-col text-start">
      <span className="type-body truncate text-foreground">{title}</span>
      {line && (
        <span
          className={`type-meta ${wraps ? "whitespace-normal" : "truncate"} ${
            warns ? "text-status-stale" : "text-foreground/65"
          }`}
        >
          {line}
        </span>
      )}
    </span>
  );
}

interface RowProps {
  icon: LucideIcon;
  title: string;
  line?: ReactNode;
}

/** A row that opens a step, or does its one thing. */
export function StepRow({
  row,
  onPress,
  href,
  initials,
  person,
  live,
  warns,
  leads = true,
  wraps,
  beside,
  ...text
}: RowProps & {
  /** Its name in the list: where focus comes back to (`data-share-row`). */
  row: string;
  onPress?: () => void;
  /** It is a link, rather than a press. */
  href?: string;
  initials?: string;
  /** It is somebody: a round mark. */
  person?: boolean;
  live?: boolean;
  warns?: boolean;
  /** It opens a step, rather than doing something at once. */
  leads?: boolean;
  /** Its line says what the press does: read whole. */
  wraps?: boolean;
  /** One more act, on the same line. */
  beside?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-1">
      <Button
        variant="light"
        radius="lg"
        className="h-auto min-h-12 min-w-0 flex-1 justify-start gap-3 px-2 py-1.5"
        data-share-row={row}
        {...(href ? { as: "a" as const, href } : {})}
        onPress={onPress}
      >
        <RowMark
          icon={text.icon}
          initials={initials}
          person={person}
          live={live}
        />
        <RowText
          title={text.title}
          line={text.line}
          warns={warns}
          wraps={wraps}
        />
        {leads && !beside && <Leads />}
      </Button>
      {beside}
      {leads && beside && (
        <span className="pe-2">
          <Leads />
        </span>
      )}
    </div>
  );
}

const Leads = () => (
  <ChevronRight className="h-4 w-4 shrink-0 text-foreground/40" aria-hidden />
);

/** Not a door: what it would be, and why it is not one here. */
export function StillRow({
  live,
  beside,
  row,
  ...text
}: RowProps & { row: string; live?: boolean; beside?: ReactNode }) {
  return (
    <div
      className="flex min-h-12 items-center gap-3 px-2 py-1.5"
      data-share-still={row}
    >
      <RowMark icon={text.icon} live={live} />
      <RowText title={text.title} line={text.line} wraps />
      {beside}
    </div>
  );
}

/** Something changed since it was shared, and the one press that sends it. */
export function ChangedNote({
  words,
  act,
}: {
  words: string;
  act?: ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-3 rounded-xl bg-status-stale/10 py-2 pe-2 ps-3"
      data-share-changed=""
    >
      <p className="type-meta min-w-0 flex-1 text-foreground">{words}</p>
      {act}
    </div>
  );
}

/** The step's one filled button. */
export function StepAction({
  label,
  busy,
  onPress,
  submit = false,
  ends = false,
  isDisabled = false,
}: {
  label: string;
  busy: boolean;
  onPress?: () => void;
  submit?: boolean;
  /** It takes something away for good. */
  ends?: boolean;
  isDisabled?: boolean;
}) {
  return (
    <Button
      type={submit ? "submit" : "button"}
      color={ends ? "danger" : "primary"}
      radius="md"
      fullWidth
      isLoading={busy}
      isDisabled={isDisabled}
      onPress={onPress}
    >
      {label}
    </Button>
  );
}

/** Why an act did not land. */
export function StepFailure({ words }: { words: string | null }) {
  return words ? (
    <p className="type-meta leading-relaxed text-danger" role="alert">
      {words}
    </p>
  ) : null;
}

/** To the step that asks before it stops. */
export function StopButton({ onPress }: { onPress: () => void }) {
  return (
    <Button
      size="sm"
      color="danger"
      variant="light"
      radius="md"
      className="-ms-3 self-start"
      startContent={<CircleSlash className="h-4 w-4" aria-hidden />}
      data-share-stop=""
      onPress={onPress}
    >
      {exportT()("share.public.stop")}
    </Button>
  );
}

/** For good: said, then the one press. Back is the way out. */
export function StopStep({
  consequence,
  failure,
  busy,
  onStop,
}: {
  consequence: string;
  failure: string | null;
  busy: boolean;
  onStop: () => void;
}) {
  return (
    <>
      <p className={LINE}>{consequence}</p>
      <StepFailure words={failure} />
      <StepAction
        label={exportT()("share.public.stop.confirm")}
        ends
        busy={busy}
        onPress={onStop}
      />
    </>
  );
}

/** Where somebody who joined opens what was shared: only they do. */
export const theirPage = (shareId: string): string =>
  new URL(
    `/shared/${encodeURIComponent(shareId)}`,
    window.location.origin
  ).toString();

/** The link to give one person again, or that it is gone. */
export function TheirLink({
  link,
  email,
  mustCopy,
  gone,
  copyFailed,
  onCopyResult,
}: {
  link: string | null;
  email: string;
  /** It is asked of the sender: no email is known to have gone. */
  mustCopy: boolean;
  /** With no link: they had one, shown once. */
  gone: boolean;
  copyFailed: boolean;
  onCopyResult: (ok: boolean) => void;
}) {
  const t = exportT();
  if (!link)
    return gone ? (
      <p className={LINE} data-share-no-link="">
        {t("share.person.linkGone")}
      </p>
    ) : null;
  return (
    <>
      <CopyButton
        text={link}
        label={t("share.person.copyTheirs")}
        copiedLabel={t("share.link.copied")}
        size={mustCopy ? "md" : "sm"}
        variant={mustCopy ? "solid" : "light"}
        color={mustCopy ? "primary" : "default"}
        className={mustCopy ? "w-full" : "-ms-3 self-start"}
        onResult={onCopyResult}
      />
      {copyFailed && (
        <>
          <StepFailure words={t("share.page.link.copyFailed")} />
          <Input
            size="sm"
            isReadOnly
            aria-label={t("share.page.link.field", { email })}
            value={link}
            onFocus={(event) => (event.target as HTMLInputElement).select()}
          />
        </>
      )}
    </>
  );
}
