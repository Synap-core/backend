"use client";

/**
 * Backups › Settings (ui-design 86437b76 variant B, founder 8 Dec 2026):
 * `backups.getPlan` read, every change saved at once through
 * `backups.setPlan`. A weakening change comes back `confirm_required`: the
 * confirm states its consequence; confirmed, it applies, or comes back
 * `reauth_required` and the page sends the person to sign in again, keeping
 * the change in this tab and applying it once on return (design: "After the
 * sign-in the change applies at once").
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import {
  BackupSettingsView,
  type ConfirmState,
  type SettingsState,
} from "./_lib/settings-view";
import {
  PENDING_PLAN_KEY,
  SETTINGS_PATH,
  addPlace,
  decodePending,
  encodePending,
  removePlace,
  setDrill,
  setEvery,
  setScopeOn,
  type Plan,
} from "./_lib/settings-model";
import { signInHref } from "../../../../lib/sign-in-href";

function reasonOf(err: unknown): string | null {
  const data = (err as { data?: { reasonCode?: unknown } } | null)?.data;
  return typeof data?.reasonCode === "string" ? data.reasonCode : null;
}

export default function BackupSettingsPage() {
  const utils = trpc.useUtils();
  const q = trpc.backups.getPlan.useQuery(undefined, { retry: 1 });
  const save = trpc.backups.setPlan.useMutation();
  const [confirm, setConfirm] = useState<ConfirmState | null>(null);
  const [drillOpen, setDrillOpen] = useState(false);
  const [saveError, setSaveError] = useState<string | null | undefined>(
    undefined
  );
  const asked = useRef<{ plan: Plan; confirmed: boolean } | null>(null);
  const resumed = useRef(false);

  useEffect(() => {
    if (q.error) redirectToLoginIfUnauthorized(q.error);
  }, [q.error]);

  const send = useCallback(
    async (plan: Plan, confirmed: boolean) => {
      asked.current = { plan, confirmed };
      setSaveError(undefined);
      try {
        const r = await save.mutateAsync({ plan, confirmed });
        if (r.status === "confirm_required") {
          setConfirm({ moves: r.moves, reauth: r.reauth });
          return;
        }
        if (r.status === "reauth_required") {
          window.sessionStorage.setItem(
            PENDING_PLAN_KEY,
            encodePending(plan, new Date())
          );
          window.location.assign(signInHref(SETTINGS_PATH, { refresh: true }));
          return;
        }
        setConfirm(null);
        utils.backups.getPlan.setData(undefined, {
          plan: r.plan,
          source: r.source,
          base: r.base,
          placesKnown: r.placesKnown,
          added: r.added,
          results: r.results,
        });
      } catch (err) {
        redirectToLoginIfUnauthorized(
          err as Parameters<typeof redirectToLoginIfUnauthorized>[0]
        );
        setConfirm(null);
        setSaveError(reasonOf(err));
      }
    },
    [save, utils]
  );

  // Back from the sign-in: apply the confirmed change once, if still recent.
  useEffect(() => {
    if (resumed.current || !q.data) return;
    resumed.current = true;
    const pending = decodePending(
      window.sessionStorage.getItem(PENDING_PLAN_KEY),
      new Date()
    );
    window.sessionStorage.removeItem(PENDING_PLAN_KEY);
    if (pending) void send(pending, true);
  }, [q.data, send]);

  const plan = q.data?.plan;
  const change = (next: Plan) => void send(next, false);

  const state: SettingsState = q.isLoading
    ? { kind: "loading" }
    : q.error || !q.data
      ? { kind: "failed", reasonCode: reasonOf(q.error) }
      : {
          kind: "ready",
          view: q.data,
          saving: save.isPending,
          saveError,
          confirm,
          drillOpen,
        };

  return (
    <BackupSettingsView
      state={state}
      handlers={{
        onRetryRead: () => void q.refetch(),
        onRetrySave: () => {
          if (asked.current)
            void send(asked.current.plan, asked.current.confirmed);
        },
        onConfirm: () => {
          if (asked.current) void send(asked.current.plan, true);
        },
        onCancelConfirm: () => setConfirm(null),
        onOpenDrill: () => setDrillOpen(true),
        onCloseDrill: () => setDrillOpen(false),
        onPickDrill: (days) => {
          setDrillOpen(false);
          if (plan) change(setDrill(plan, days));
        },
        onSetScope: (scope, on) => {
          if (plan) change(setScopeOn(plan, scope, on));
        },
        onSetEvery: (m) => {
          if (plan) change(setEvery(plan, m));
        },
        onRemovePlace: (scope, id) => {
          if (plan) change(removePlace(plan, scope, id));
        },
        onAddPlace: (scope, id) => {
          if (plan) change(addPlace(plan, scope, id));
        },
      }}
    />
  );
}
