"use client";

/**
 * The foot of a one-flow step (tools, projects, apps): ONE filled button and
 * Back. The button reads "Continue" once the person did something on the
 * step (primary), and "Skip for now" before (quiet): both record the same
 * thing, that the owner went past the step (`POST /api/start`), and the SERVER
 * then sends them to the step the pod says is next, as the access step does.
 * A failed record is shown, never passed over: the step stays.
 */
import Link from "next/link";
import { useState } from "react";
import { Button } from "@heroui/react";

/** What the button does: the person acted on the step, or did not. */
export type StepAction = "continue" | "skip";

export function stepAction(acted: boolean): StepAction {
  return acted ? "continue" : "skip";
}

export type RecordableOneFlowStep = "tools" | "projects" | "apps";

/** Record going past the step. Throws when the pod did not record it. */
async function recordStep(step: RecordableOneFlowStep): Promise<void> {
  const res = await fetch("/api/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: step }),
  });
  if (!res.ok) throw new Error(`The pod answered ${res.status}.`);
}

export function StepActions({
  step,
  action,
  backHref,
  labels,
  hint,
}: {
  step: RecordableOneFlowStep;
  action: StepAction;
  backHref: string;
  labels: {
    continue: string;
    skip: string;
    back: string;
    recordFailed: string;
  };
  /** Under the button: what skipping leaves, in one line. */
  hint?: string;
}) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const onPress = async () => {
    setPending(true);
    setFailed(false);
    try {
      await recordStep(step);
    } catch {
      setFailed(true);
      setPending(false);
      return;
    }
    window.location.assign("/start");
  };

  return (
    <div className="flex flex-col gap-1.5">
      {failed && (
        <p role="alert" className="text-[12.5px] text-status-down">
          {labels.recordFailed}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          color={action === "continue" ? "primary" : "default"}
          variant={action === "continue" ? "solid" : "flat"}
          radius="md"
          isDisabled={pending}
          isLoading={pending}
          onPress={() => void onPress()}
        >
          {labels[action]}
        </Button>
        <Button
          as={Link}
          href={backHref}
          variant="light"
          radius="md"
          isDisabled={pending}
        >
          {labels.back}
        </Button>
      </div>
      {action === "skip" && hint && (
        <p className="text-[12px] text-foreground/60">{hint}</p>
      )}
    </div>
  );
}
