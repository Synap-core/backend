"use client";

/**
 * What Home's "Get set up" card shows, read from the pod, and its two writes:
 * "Later" and the close. Both go where they always went: an owner's to the
 * start journey (`/api/start`, `onboarding.recordStartStep`), a person's own to
 * their skips on this browser (`welcome-skips.ts`).
 */
import { useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

import { trpc } from "../../../lib/trpc";
import {
  useConsoleRole,
  useViewAs,
} from "../../(admin)/components/side-nav-role";
import type { StartState } from "../../start/_lib/start-model";
import { useMemberSetupFacts } from "../../welcome/_lib/use-member-setup-facts";
import {
  memberSetupSteps,
  PERSONAL_STEP_IDS,
  WELCOME_STEP_IDS,
  type WelcomeStepId,
} from "../../welcome/_lib/welcome-model";
import {
  setupAudience,
  setupView,
  type SetupStepId,
  type SetupView,
} from "./setup-model";

/** Tell the pod the owner went past a step. False when it did not record it. */
async function recordStart(step: SetupStepId): Promise<boolean> {
  // empty-ok: false is "not recorded", and the card says so (saveFailed)
  try {
    const res = await fetch("/api/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: step }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface Setup {
  view: SetupView;
  /** The owner's journey, or this person's own steps. */
  owner: boolean;
  /** The write in flight, and whether the last one was refused. */
  saving: boolean;
  saveFailed: boolean;
  retrying: boolean;
  /** The pod keeps this list (the owner's), not this browser. */
  keptOnPod: boolean;
  retry: () => void;
  /** The step was just installed (owner). */
  installed: (id: SetupStepId) => Promise<void>;
  /** "Later" on a step. */
  later: (id: SetupStepId) => Promise<void>;
  close: () => Promise<void>;
}

export function useSetup(): Setup {
  const role = useConsoleRole();
  // Who they are, whatever they view the console as.
  const { podRole } = useViewAs();
  const hint = useSearchParams().get("start");
  const start = trpc.onboarding.startState.useQuery(undefined, {
    enabled: role === "admin",
    retry: false,
    refetchOnMount: "always",
  });
  const audience = setupAudience({
    role,
    podRole,
    read: {
      data: start.data as StartState | undefined,
      answered: start.isFetchedAfterMount,
      isError: start.isError,
    },
    expected: hint === "setup",
  });
  const ids =
    audience.who === "member"
      ? WELCOME_STEP_IDS
      : audience.who === "admin"
        ? PERSONAL_STEP_IDS
        : [];
  const personal = useMemberSetupFacts(ids);

  const [seen, setSeen] = useState(false);
  const [aside, setAside] = useState<SetupStepId[]>([]);
  const [closed, setClosed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

  const view = setupView({
    audience,
    personal: memberSetupSteps(personal.facts, { ids }),
    seen,
    setAside: aside,
  });
  const drewSteps = view.kind === "steps";
  useEffect(() => {
    if (drewSteps) setSeen(true);
  }, [drewSteps]);

  // A set-aside step since done is no longer one: remembered past the journey,
  // when the pod lists no step at all.
  const doneIds =
    view.kind === "steps"
      ? view.steps.filter((s) => s.state === "done").map((s) => s.id)
      : [];
  const doneKey = doneIds.join();
  useEffect(() => {
    const done = doneKey.split(",");
    if (aside.some((id) => done.includes(id)))
      setAside(aside.filter((id) => !done.includes(id)));
  }, [doneKey, aside]);

  const owner = audience.who === "owner";
  const record = async (
    step: SetupStepId,
    saved?: () => void
  ): Promise<boolean> => {
    setSaving(true);
    setSaveFailed(false);
    const ok = await recordStart(step);
    // Before the read below, which may already close the journey.
    if (ok) saved?.();
    // Asked again even when refused: another tab may have moved the journey.
    await start.refetch();
    setSaveFailed(!ok);
    setSaving(false);
    return ok;
  };

  const installed = async (id: SetupStepId) => {
    setAside((ids) => ids.filter((x) => x !== id));
    // Past the steps (a set-aside one): nothing to record, the pod is asked.
    if (view.kind === "finished") {
      if (role === "admin") await start.refetch();
    } else if (owner) await record(id);
    else personal.skip(id as WelcomeStepId);
  };

  return {
    view: closed ? { kind: "none" } : view,
    owner,
    keptOnPod: podRole === "owner",
    saving,
    saveFailed,
    retrying: start.isFetching || personal.isFetching,
    retry: () => {
      if (role === "admin") void start.refetch();
      personal.refetch();
    },
    installed,
    later: async (id) => {
      // Kept here once saved: after the journey the pod lists no step at all.
      const already =
        view.kind === "steps"
          ? view.steps.filter((s) => s.state === "later").map((s) => s.id)
          : [];
      const keep = () =>
        setAside((ids) => [...new Set([...ids, ...already, id])]);
      if (owner) await record(id, keep);
      else {
        personal.skip(id as WelcomeStepId);
        keep();
      }
    },
    close: async () => {
      // Every step is settled by facts: one record lets the pod complete the
      // journey, so the card never comes back on another device either.
      if (view.kind === "finished" && view.record && !(await record("access")))
        return;
      setClosed(true);
    },
  };
}
