"use client";

/**
 * REFUSE, one trigger and one sheet for every request (founder D2, 16 Nov
 * 2026; UX review M2 / S8): an agent's ask of any mode and a proposal. The
 * request closes, the reason goes to whoever asked, the agent picks its next
 * step. THE VERB FOLLOWS THE OBJECT (one UX across surfaces, D3): an ask is
 * refused, a proposal rejected ({@link refuseVerb}), as desktop and phone
 * say it and as the proposal status vocabulary says "Rejected". The verb
 * comes from the vocabulary door at render (in the reader's language, never
 * a module-load English copy), the rest from the request catalog; the
 * reasons fit the kind of request.
 *
 * The reason sent keeps what the person saw: a picked reason travels as
 * "<reason>: <its hint>", then their own words.
 */

import { useEffect, useId, useRef, useState } from "react";
import { Button, Radio, RadioGroup, Textarea } from "@heroui/react";
import { X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useT } from "../../../lib/i18n/locale-provider";
import { REQUEST_CATALOGS } from "./copy";

/** Which reasons fit: a secret ask, any other ask, a proposal. */
export type RefuseKind = "secret" | "ask" | "proposal";

const REASONS = {
  secret: [
    "refuse.reason.notThisSecret",
    "refuse.reason.otherWay",
    "refuse.reason.notThisWork",
  ],
  ask: [
    "refuse.reason.notNow",
    "refuse.reason.otherWay",
    "refuse.reason.notThisWork",
  ],
  proposal: [
    "refuse.reason.notThisChange",
    "refuse.reason.otherWay",
    "refuse.reason.notThisWork",
  ],
} as const;

type ReasonKey = (typeof REASONS)[RefuseKind][number];

/** The verb a request of this kind is turned down with: an ask is refused, a proposal rejected. */
export function refuseVerb(kind: RefuseKind): "refuse" | "reject" {
  return kind === "proposal" ? "reject" : "refuse";
}

/** The reason as the agent reads it: the picked reason with its hint, then the person's words. */
export function refuseReason(
  picked: { label: string; hint: string } | null,
  words: string
): string | undefined {
  const parts = [
    picked ? `${picked.label}: ${picked.hint}` : "",
    words.trim(),
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(". ") : undefined;
}

export const RADIO_CARD = {
  base: "m-0 w-full max-w-full items-start rounded-lg px-3 py-2.5 ring-1 ring-inset ring-foreground/10 data-[selected=true]:bg-primary/[0.06] data-[selected=true]:ring-primary/50",
  labelWrapper: "ml-2 min-w-0",
  description: "type-meta text-foreground/75",
};

/**
 * "Refuse…" (an ask) or "Reject…" (a proposal): the same size beside every
 * primary verb. `tone="quiet"` is the way out drawn on an answer's own row
 * ("Not now…"): a neutral bordered button, no glyph; the danger tone stays
 * on the decision bar's Refuse and on the sheet's confirm.
 */
export function RefuseTrigger({
  kind,
  label,
  tone = "refuse",
  className = "",
  isDisabled,
  autoFocus = false,
  onPress,
}: {
  kind: RefuseKind;
  /**
   * The trigger's own words, when the card says Refuse another way ("Not
   * now"). Absent: the refuse verb.
   */
  label?: string;
  tone?: "refuse" | "quiet";
  /** The host's placement (a row's shrink, for one). */
  className?: string;
  isDisabled?: boolean;
  /**
   * Take the focus when drawn: the sheet it opened was closed with "Keep it
   * open" or Esc, and the keyboard comes back to where it was.
   */
  autoFocus?: boolean;
  onPress: () => void;
}) {
  const quiet = tone === "quiet";
  // Moved by hand: HeroUI's Button never focuses on `autoFocus` (2.8).
  const self = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (autoFocus) self.current?.focus();
  }, [autoFocus]);
  return (
    <Button
      variant="bordered"
      className={`${quiet ? "" : "rq-refuse "}min-h-11 px-3 sm:px-4 ${className}`}
      startContent={
        quiet ? undefined : (
          <X aria-hidden size={16} className="rq-lead hidden sm:block" />
        )
      }
      ref={self}
      isDisabled={isDisabled}
      onPress={onPress}
      data-refuse-trigger={tone}
    >
      {`${label ?? resolveActionLabel(refuseVerb(kind), "imperative")}…`}
    </Button>
  );
}

export function RefuseSheet({
  kind,
  busy,
  pending,
  consequence,
  deferral = false,
  onRefuse,
  onCancel,
}: {
  kind: RefuseKind;
  busy: boolean;
  pending: boolean;
  /**
   * What turning THIS request down does, said where the person decides.
   * Absent: the sheet's general reassurance.
   */
  consequence?: string | null;
  /**
   * Opened from "Not now…" (an ask): "Not now" is the reason already picked,
   * and the confirm says so. The person can pick another.
   */
  deferral?: boolean;
  onRefuse: (reason: string | undefined) => void;
  onCancel: () => void;
}) {
  const t = useT(REQUEST_CATALOGS);
  const legendId = useId();
  const [picked, setPicked] = useState<ReasonKey | "">(
    deferral && kind === "ask" ? "refuse.reason.notNow" : ""
  );
  const [words_, setWords] = useState("");
  const pickedReason = picked
    ? { label: t(picked), hint: t(`${picked}.hint`) }
    : null;
  // The sheet takes the place of the verb that opened it: the focus moves
  // into it (never left on a button that is gone), and Esc keeps the
  // request open, as "Keep it open" does (rule keyboard-and-focus §3: every
  // mode has a keyboard exit).
  const sheet = useRef<HTMLFieldSetElement>(null);
  useEffect(() => sheet.current?.focus(), []);
  return (
    <fieldset
      ref={sheet}
      tabIndex={-1}
      data-refuse-sheet={kind}
      className="flex flex-col gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary/60"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || pending) return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <legend id={legendId} className="mb-1 type-caption font-medium">
        {t("refuse.reasons")}
      </legend>
      <RadioGroup
        aria-labelledby={legendId}
        value={picked}
        onValueChange={(v) => setPicked(v as ReasonKey)}
        isDisabled={busy}
        classNames={{ wrapper: "gap-2" }}
      >
        {REASONS[kind].map((key) => (
          <Radio
            key={key}
            value={key}
            description={t(`${key}.hint`)}
            classNames={RADIO_CARD}
          >
            <span className="type-caption text-foreground">{t(key)}</span>
          </Radio>
        ))}
      </RadioGroup>
      <Textarea
        minRows={2}
        label={t("refuse.reasonLabel")}
        value={words_}
        onValueChange={setWords}
        isDisabled={busy}
      />
      <p data-refuse-consequence="" className="type-meta text-foreground/80">
        {consequence ?? t("refuse.reassure", { verb: refuseVerb(kind) })}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="bordered"
          className="rq-refuse min-h-11"
          isLoading={pending}
          isDisabled={busy}
          onPress={() => onRefuse(refuseReason(pickedReason, words_))}
        >
          {deferral && picked === "refuse.reason.notNow"
            ? t("refuse.confirmNotNow")
            : t("refuse.confirm", { verb: refuseVerb(kind) })}
        </Button>
        <Button
          variant="light"
          className="min-h-11"
          isDisabled={pending}
          onPress={onCancel}
        >
          {t("refuse.cancel")}
        </Button>
      </div>
    </fieldset>
  );
}

/**
 * "Ask for a change…": what should differ, in the person's words, which are
 * the reason the request is rejected with. No words, nothing to send.
 */
export function AskChangeSheet({
  busy,
  pending,
  onSend,
  onCancel,
}: {
  busy: boolean;
  pending: boolean;
  onSend: (words: string) => void;
  onCancel: () => void;
}) {
  const t = useT(REQUEST_CATALOGS);
  const [words, setWords] = useState("");
  // As the Refuse sheet: the focus moves in, and Esc goes back.
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus(), []);
  return (
    <div
      data-ask-change=""
      className="flex flex-col gap-3"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || pending) return;
        e.stopPropagation();
        onCancel();
      }}
    >
      <Textarea
        ref={field}
        minRows={2}
        label={t("change.label")}
        value={words}
        onValueChange={setWords}
        isDisabled={busy}
      />
      <p className="type-meta text-foreground/80">{t("change.consequence")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          color="primary"
          className="min-h-11"
          isLoading={pending}
          isDisabled={busy || words.trim().length === 0}
          onPress={() => onSend(words.trim())}
        >
          {t("change.send")}
        </Button>
        <Button
          variant="light"
          className="min-h-11"
          isDisabled={busy}
          onPress={onCancel}
        >
          {t("refuse.cancel")}
        </Button>
      </div>
    </div>
  );
}
