"use client";

/**
 * THE approval verdict mark: how an action runs (goes ahead · asks first ·
 * never), drawn one way on every screen. One tone, one icon and one word per
 * mode; `mixed` is the matrix's "they differ". A surface never draws a verdict
 * pill, dot or glyph of its own (`__tripwires__/one-verdict-mark.test.ts`).
 *
 *   <VerdictMark mode="ask" />   the pill: icon + word
 *   <VerdictIcon mode="ask" />   the icon alone, for a dense cell whose words
 *                                are said elsewhere (aria-hidden)
 */

import {
  Ban,
  CheckCircle2,
  Clock,
  Contrast,
  type LucideIcon,
} from "lucide-react";
import type { ActionRunMode } from "@synap-core/types/governance-rules";
import type { UnitTone } from "@synap-core/types/units";
import {
  resolveActionRunModeLabel,
  resolveMatrixMarkLabel,
} from "@synap-core/types/vocabulary";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { toneTextClass } from "../../_lib/tone";
import { StatusPill, type StatusKind, type StatusMark } from "./status-pill";

export type VerdictMode = ActionRunMode | "mixed";

export const VERDICT_STYLE: Record<
  VerdictMode,
  { kind: StatusKind; tone: UnitTone; icon: LucideIcon }
> = {
  auto: { kind: "healthy", tone: "success", icon: CheckCircle2 },
  ask: { kind: "stale", tone: "warning", icon: Clock },
  never: { kind: "down", tone: "error", icon: Ban },
  mixed: { kind: "unknown", tone: "info", icon: Contrast },
};

export function verdictWords(
  mode: VerdictMode,
  locale?: Parameters<typeof resolveActionRunModeLabel>[1]
): string {
  return mode === "mixed"
    ? resolveMatrixMarkLabel("mixed", locale)
    : resolveActionRunModeLabel(mode, locale);
}

/** The same mark as a `ResourceRow` status. */
export function verdictStatus(
  mode: VerdictMode,
  locale?: Parameters<typeof verdictWords>[1]
): StatusMark {
  const { kind, icon } = VERDICT_STYLE[mode];
  return { kind, icon, label: verdictWords(mode, locale) };
}

export function VerdictMark({
  mode,
  className,
}: {
  mode: VerdictMode;
  className?: string;
}) {
  const locale = useConsoleLocale();
  return (
    <StatusPill {...verdictStatus(mode, locale)} className={className} />
  );
}

export function VerdictIcon({
  mode,
  className = "h-4 w-4",
}: {
  mode: VerdictMode;
  className?: string;
}) {
  const { icon: Icon, tone } = VERDICT_STYLE[mode];
  return (
    <Icon
      aria-hidden
      data-verdict={mode}
      className={`shrink-0 ${className} ${toneTextClass(tone)}`}
    />
  );
}
