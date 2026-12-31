"use client";

/**
 * Pod › Pod health (pod health W3, brief ecb66f6a lane C): ONE pod's health,
 * so its owner sees what needs a look and acts on it. Owner and admins only
 * (plan Q4): the route is an admin path (route-policy), and every read below
 * is a pod-admin door. A Hub on one column:
 *
 *   header    "Analyze with AI", the page's one filled button (or "Review
 *             the pack" when one waits, or "Analyzing… · Open run" while the
 *             viewer's run is live): `AnalyzeHeader`, `podHealth.analysis`,
 *             `playbooks.run`. Omitted on a pod without the playbook.
 *   delivery  whether what happened is being handled on time, and what waits
 *             (`podHealth.delivery`, `DeliveryCard`): one sentence first.
 *   sections  Work and Reactions: the bundle's `health-section` cell in a
 *             frame (decision c91d26dc), never drawn here; a failed or absent
 *             placement says why in its place, never "all good".
 *   machine   the pod's machine against its thresholds (`podHealth.get`, the
 *             same dry run the 2-min check makes, so this page and the bell
 *             agree), its readings, host actions and thresholds behind a
 *             disclosure. Host actions write a request the host engine takes
 *             (`requestAction`); the console never runs a host command.
 *   paused    the old check of paused work (`holdResumeEvaluation`): one
 *             switch, the pod's own judgement under it (`HoldResumeCard`).
 *   needs-you the projection's switch and its last comparison
 *             (`NeedsYouProjectionCard`).
 *
 * No bento is created or drawn here (decision 544dfb81).
 */

import { addToast } from "@heroui/react";
import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { usePodUpdates } from "../updates/_lib/use-pod-updates";
import { trpc } from "../../../lib/trpc";
import { bundleCellPlacement } from "../../_lib/bundle-cell/placement";
import { PageHeader, PageShell } from "../components/page-header";
import { AnalyzeHeader } from "./_lib/analyze-header";
import { HEALTH_CATALOGS } from "./_lib/copy";
import { DeliveryCard } from "./_lib/delivery";
import {
  HEALTH_SECTION_CELL,
  machineState,
  sectionsRegion,
} from "./_lib/health-page-model";
import { HealthSections } from "./_lib/health-sections";
import { MachineSection } from "./_lib/health-view";
import { HoldResumeCard } from "./_lib/hold-resume";
import { NeedsYouProjectionCard } from "./_lib/needs-you-projection";
import { useHostActions } from "./_lib/use-host-actions";

export default function PodHealthPage() {
  const t = useT(HEALTH_CATALOGS);
  const utils = trpc.useUtils();
  const status = trpc.renderers.status.useQuery(undefined, { retry: false });
  const machine = trpc.podHealth.get.useQuery(undefined, {
    // The host samples every 2 min; a minute keeps an open page current.
    refetchInterval: 60_000,
    staleTime: 30_000,
    retry: false,
  });
  useEffect(() => {
    if (machine.isError) redirectToLoginIfUnauthorized(machine.error);
  }, [machine.isError, machine.error]);

  const hostActions = useHostActions();
  // Whether the pod has a Control Plane link (its operator is told by the CP).
  const updates = usePodUpdates();
  const save = trpc.podHealth.setThresholds.useMutation({
    onSuccess: () => {
      addToast({ title: t("thresholds.saved"), color: "success" });
      void utils.podHealth.get.invalidate();
    },
    onError: () => addToast({ title: t("thresholds.failed"), color: "danger" }),
  });

  return (
    <PageShell>
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={<AnalyzeHeader />}
      />
      <div className="flex flex-col gap-4">
        <DeliveryCard />
        <HealthSections
          region={sectionsRegion(
            bundleCellPlacement(status, HEALTH_SECTION_CELL)
          )}
          onRetry={() => void status.refetch()}
        />
        <MachineSection
          state={machineState(machine, () => void machine.refetch())}
          handlers={{
            ...hostActions,
            cpLinked: updates.data?.cpLinked === true,
            savingThresholds: save.isPending,
            onSaveThresholds: (patch) => save.mutate(patch),
          }}
        />
        <HoldResumeCard />
        <NeedsYouProjectionCard />
      </div>
    </PageShell>
  );
}
