"use client";

/**
 * The step rail of a guided install or update (design b6e873ea §3): the steps
 * this package needs, in order, beside the one step the main column shows.
 * A step done folds into its answer and, when its answer is a choice, stays a
 * door ("The whole pod · Change"); the current step is filled; a step not
 * reached shows only its name; a setup need is marked in the warning wash.
 * Every mark carries its word (ui-composition §10). One reassurance line at
 * the foot says what has not happened yet.
 *
 * On a narrow screen the rail follows the step (ObjectPage's rail); the step
 * itself opens with `StepPosition` ("Step 2 of 4: Review and add").
 */

import { Button } from "@heroui/react";
import { CircleAlert, Check } from "lucide-react";
import type { StepState } from "./install-flow-model";

export interface RailStep {
  key: string;
  label: string;
  state: StepState;
  answer: string | null;
  /** Reopens a done step whose answer is a choice. */
  onChange?: () => void;
}

export interface RailWords {
  title: string;
  change: string;
  done: string;
  attention: string;
  /** What has not happened yet; null once it has (the last step). */
  reassure: string | null;
}

function Mark({
  state,
  n,
  words,
}: {
  state: StepState;
  n: number;
  words: RailWords;
}) {
  const base =
    "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[11.5px] font-medium tabular-nums";
  switch (state) {
    case "done":
      return (
        <span
          className={`${base} bg-status-healthy/15 text-status-healthy`}
          aria-label={words.done}
          role="img"
        >
          <Check size={13} aria-hidden />
        </span>
      );
    case "attention":
      return (
        <span
          className={`${base} bg-status-stale/15 text-status-stale`}
          aria-label={words.attention}
          role="img"
        >
          <CircleAlert size={13} aria-hidden />
        </span>
      );
    case "current":
      return (
        <span className={`${base} bg-primary text-primary-foreground`}>
          {n}
        </span>
      );
    default:
      return (
        <span
          className={`${base} text-foreground/55 ring-1 ring-inset ring-foreground/20`}
        >
          {n}
        </span>
      );
  }
}

export function StepRail({
  steps,
  words,
}: {
  steps: readonly RailStep[];
  words: RailWords;
}) {
  return (
    <nav aria-label={words.title} className="flex flex-col gap-4">
      <p className="text-[12px] font-medium uppercase tracking-wide text-foreground/55">
        {words.title}
      </p>
      <ol className="flex flex-col gap-3">
        {steps.map((step, i) => (
          <li
            key={step.key}
            data-step={step.key}
            data-state={step.state}
            aria-current={
              step.state === "current" || step.state === "attention"
                ? "step"
                : undefined
            }
            className="flex items-start gap-2.5"
          >
            <Mark state={step.state} n={i + 1} words={words} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5 pt-0.5">
              <span
                className={`text-[13px] ${
                  step.state === "upcoming"
                    ? "text-foreground/60"
                    : "font-medium text-foreground"
                }`}
              >
                {step.label}
              </span>
              {step.answer && (
                <span className="flex flex-wrap items-center gap-x-1.5 text-[12px] text-foreground/65">
                  <span className="min-w-0 break-words">{step.answer}</span>
                  {step.onChange && (
                    <Button
                      size="sm"
                      variant="light"
                      radius="sm"
                      className="h-auto min-h-0 min-w-0 px-1 py-0 text-[12px] text-primary"
                      onPress={step.onChange}
                    >
                      {words.change}
                    </Button>
                  )}
                </span>
              )}
            </div>
          </li>
        ))}
      </ol>
      {words.reassure && (
        <p className="border-t border-foreground/[0.07] pt-3 text-[12px] leading-relaxed text-foreground/60">
          {words.reassure}
        </p>
      )}
    </nav>
  );
}

/** "Step 2 of 4: Review and add" — the rail in one line, on a narrow screen. */
export function StepPosition({ text }: { text: string }) {
  return <p className="text-[12px] text-foreground/60 lg:hidden">{text}</p>;
}
