"use client";

/**
 * A session update drawn as what it changes (`sessionUpdateView`, the shared
 * reading in `@synap-core/types/proposals/readings`): the step, the outputs
 * marked done or withdrawn, the outputs and criteria added, rewritten or
 * dropped, the agent it hands the session to or takes off it. On the page's
 * own surface (no box: page-grammar §8),
 * one line per change, each change a MARK (+ added, ✎ rewritten, − dropped),
 * never a word to read first (ui-composition §1).
 */

import type { ReactNode } from "react";
import { Check, Minus, Pencil, Plus, type LucideIcon } from "lucide-react";
import { kindIcon } from "../../_lib/object/kind-icon";
import { toneMarkClass, toneTextClass } from "../../_lib/tone";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import type { UnitTone } from "@synap-core/types/units";
import { proposalPageT } from "./copy";
import type {
  SessionCriterionRow,
  SessionUpdateView as View,
} from "@synap-core/types/proposals/readings";

const CHANGE_MARK: Record<
  SessionCriterionRow["change"],
  {
    Icon: LucideIcon;
    tone: UnitTone;
    key: "session.added" | "session.changed" | "session.removed";
  }
> = {
  added: { Icon: Plus, tone: "success", key: "session.added" },
  changed: { Icon: Pencil, tone: "textSecondary", key: "session.changed" },
  removed: { Icon: Minus, tone: "warning", key: "session.removed" },
};

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span className="text-[12.5px] font-medium text-foreground/70">
        {label}
      </span>
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        {children}
      </span>
    </div>
  );
}

function Tag({ tone, children }: { tone: UnitTone; children: ReactNode }) {
  return (
    <span
      className={`inline-flex h-7 max-w-full items-center gap-1.5 rounded-full px-2.5 text-[12.5px] ring-1 ring-inset ${toneMarkClass(tone)}`}
    >
      {children}
    </span>
  );
}

function ChangeMark({ change }: { change: SessionCriterionRow["change"] }) {
  const t = proposalPageT();
  const { Icon, tone, key } = CHANGE_MARK[change];
  return (
    <span
      title={t(key)}
      className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center ${toneTextClass(tone)}`}
    >
      <Icon aria-hidden className="h-3.5 w-3.5" strokeWidth={2.4} />
      <span className="sr-only">{t(key)}</span>
    </span>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-1.5">
      <h3 className="text-[12.5px] font-medium text-foreground/70">{label}</h3>
      <ul className="flex flex-col gap-1.5">{children}</ul>
    </section>
  );
}

/** What the agent said about withdrawing: its words, as plain text. */
export function WithdrawReason({ reason }: { reason: string }) {
  const t = proposalPageT();
  return (
    <div data-withdraw-reason="">
      <Line label={t("session.withdrawReason")}>
        <span className="break-words text-[13px] text-foreground/85">
          {reason}
        </span>
      </Line>
    </div>
  );
}

export function SessionUpdateView({ view }: { view: View }) {
  const t = proposalPageT();
  return (
    <div data-session-update="" className="flex flex-col gap-4">
      {view.stage && (
        <Line label={t("session.stage")}>
          <Tag tone="primary">{view.stage}</Tag>
        </Line>
      )}
      {view.completes.length > 0 && (
        <Line label={t("session.completes")}>
          {view.completes.map((label) => (
            <Tag key={label} tone="success">
              <Check aria-hidden className="h-3.5 w-3.5" strokeWidth={2.4} />
              {label}
            </Tag>
          ))}
        </Line>
      )}
      {view.withdraws.length > 0 && (
        <Line label={t("session.withdraws")}>
          {view.withdraws.map((label) => (
            <Tag key={label} tone="textMuted">
              <span className="line-through">{label}</span>
            </Tag>
          ))}
        </Line>
      )}
      {view.withdraws.length > 0 && view.withdrawReason && (
        <WithdrawReason reason={view.withdrawReason} />
      )}
      {view.goal && (
        <Line label={t("session.goal")}>
          <Tag tone="textSecondary">{view.goal}</Tag>
        </Line>
      )}
      {view.progress !== null && (
        <Line label={t("session.progress")}>
          <span className="text-[13px] tabular-nums text-foreground/85">
            {t("session.progressValue", { n: view.progress })}
          </span>
        </Line>
      )}
      {view.roster && (
        <div data-session-roster={view.roster.change}>
          <Line
            label={t(
              view.roster.change === "added"
                ? "session.handTo"
                : "session.takeOff"
            )}
          >
            <Tag tone={view.roster.change === "added" ? "primary" : "warning"}>
              {view.roster.agentName ?? resolveObjectNoun("agent")}
            </Tag>
          </Line>
        </div>
      )}
      {view.outputs.length > 0 && (
        <Group label={t("session.outputs")}>
          {view.outputs.map((o) => {
            const Glyph = kindIcon(o.kind ?? "output");
            return (
              <li
                key={o.key}
                data-session-output={o.key}
                className="flex min-w-0 items-start gap-2 text-[13px]"
              >
                <ChangeMark change={o.change} />
                <Glyph
                  aria-hidden
                  className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground/55"
                />
                {o.href ? (
                  <a
                    href={o.href}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="min-w-0 break-words rq-ink underline decoration-current/40 underline-offset-2 hover:decoration-current"
                  >
                    {o.label}
                  </a>
                ) : (
                  <span className="min-w-0 break-words text-foreground/90">
                    {o.label}
                  </span>
                )}
              </li>
            );
          })}
        </Group>
      )}
      {(view.criteria.length > 0 || view.criteriaUnchanged > 0) && (
        <Group label={t("session.criteria")}>
          {view.criteria.map((c) => (
            <li
              key={c.key}
              data-session-criterion={c.key}
              data-change={c.change}
              className="flex min-w-0 items-start gap-2 text-[13px]"
            >
              <ChangeMark change={c.change} />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span
                  className={`break-words ${
                    c.change === "removed"
                      ? "text-foreground/60 line-through decoration-foreground/30"
                      : "text-foreground/90"
                  }`}
                >
                  {c.statement}
                </span>
                {c.was && (
                  <span className="break-words text-[12px] text-foreground/55">
                    {t("session.was", { text: c.was })}
                  </span>
                )}
              </span>
            </li>
          ))}
          {view.criteriaUnchanged > 0 && (
            <li className="pl-6 text-[12px] text-foreground/55">
              {t("session.unchanged", { n: view.criteriaUnchanged })}
            </li>
          )}
        </Group>
      )}
    </div>
  );
}
