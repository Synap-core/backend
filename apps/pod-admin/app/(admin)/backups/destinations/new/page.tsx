"use client";

/**
 * Backups › Add a destination (ui-design 59dd5907 variant A rev. 2; W2b):
 * the draft lives here, the doors are `backups.testDestination` (nothing
 * saved), then `backups.addDestination` and `backups.copyNow` ("Make the
 * first copy"); step 4 reads the first copy's result from `backups.getPlan`
 * (results.json) every 10 s until it is there.
 */
import { useEffect, useMemo, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { AddFlowView, type FlowState } from "./_lib/add-flow-view";
import {
  EMPTY_DRAFT,
  canTest,
  chooseKind,
  chooseProvider,
  copyStateOf,
  inputOf,
  type Draft,
} from "./_lib/add-flow-model";
import { ADD_DESTINATION_CATALOGS } from "./_lib/copy";

type Unauth = Parameters<typeof redirectToLoginIfUnauthorized>[0];

export default function AddDestinationPage() {
  const t = useT(ADD_DESTINATION_CATALOGS);
  const plan = trpc.backups.getPlan.useQuery(undefined, { retry: 1 });
  const test = trpc.backups.testDestination.useMutation();
  const add = trpc.backups.addDestination.useMutation();
  const copyNow = trpc.backups.copyNow.useMutation();
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [flow, setFlow] = useState<FlowState>({ step: "where", vault: false });
  const [added, setAdded] = useState<{
    id: string;
    askedAt: string;
    requestFailed: boolean;
  } | null>(null);

  const vault = useMemo(
    () => (plan.data?.base?.destinations ?? []).some((d) => d.kind === "synap"),
    [plan.data]
  );

  // Step 4: the first copy's result, until it is there.
  const copy = added
    ? copyStateOf(plan.data?.results, added.id, added.askedAt)
    : "running";
  useEffect(() => {
    if (!added || copy !== "running") return;
    const timer = setInterval(() => void plan.refetch(), 10_000);
    return () => clearInterval(timer);
  }, [added, copy, plan]);

  const runTest = async () => {
    const input = inputOf(draft);
    if (!input) return;
    setFlow({
      step: "test",
      test: { kind: "running" },
      adding: false,
      addFailed: false,
    });
    try {
      const answer = await test.mutateAsync(input);
      setFlow({
        step: "test",
        test: { kind: "done", answer },
        adding: false,
        addFailed: false,
      });
    } catch (err) {
      redirectToLoginIfUnauthorized(err as Unauth);
      setFlow({
        step: "test",
        test: { kind: "error" },
        adding: false,
        addFailed: false,
      });
    }
  };

  const makeFirstCopy = async () => {
    const input = inputOf(draft);
    if (!input || flow.step !== "test") return;
    setFlow({ ...flow, adding: true, addFailed: false });
    let id: string;
    try {
      id = (
        await add.mutateAsync({ name: draft.name.trim(), destination: input })
      ).id;
    } catch (err) {
      redirectToLoginIfUnauthorized(err as Unauth);
      setFlow({ ...flow, adding: false, addFailed: true });
      return;
    }
    let askedAt = new Date().toISOString();
    let requestFailed = false;
    try {
      askedAt = (await copyNow.mutateAsync()).requestedAt;
    } catch {
      requestFailed = true;
    }
    setAdded({ id, askedAt, requestFailed });
    void plan.refetch();
  };

  const state: FlowState = added
    ? {
        step: "copy",
        copy,
        detail: plan.data?.results?.[added.id]?.detail ?? null,
        requestFailed: added.requestFailed,
      }
    : flow.step === "where"
      ? { step: "where", vault }
      : flow;

  return (
    <AddFlowView
      state={state}
      draft={draft}
      canTest={canTest(draft)}
      handlers={{
        onKind: (kind) =>
          setDraft((d) => chooseKind(d, kind, t("rest.defaultName"))),
        onContinue: () => {
          if (draft.kind) setFlow({ step: "details" });
        },
        onBack: () =>
          setFlow(
            flow.step === "test"
              ? { step: "details" }
              : { step: "where", vault }
          ),
        onDraft: (patch) => setDraft((d) => ({ ...d, ...patch })),
        onProvider: (p) => setDraft((d) => chooseProvider(d, p)),
        onTest: () => void runTest(),
        onCopy: () => void makeFirstCopy(),
      }}
    />
  );
}
