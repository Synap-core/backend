"use client";

/**
 * Pod apps (spec 17 PB4) as the pod admin sees them: apps that members
 * connected at this pod's sign-in door, grouped by app across members
 * (`apps.adminPodApps`), and the pod's policy for them (`apps.adminPolicy`):
 * which apps members may connect (`mode`: any app, Synap apps, or only the
 * apps the admin approved; founder decision 15a58e96, a managed pod starts
 * in the last) and the apps approved for EVERYONE, which members connect
 * with no consent screen, within their own spaces
 * (`apps.adminApprovePodApp` / `apps.adminRevokePodApproval`). An approval
 * whose app changed its description since is flagged: members see the
 * screen again until the admin approves it once more.
 *
 * One member's connection opens on its own app page (`/applications/key/…`,
 * the same `adminGet` / `adminRevoke` door as any App Connect app); "Revoke
 * for everyone" ends every member's connection of that app
 * (`apps.adminRevokeClient`). The mode gates NEW connections only, so the
 * card says how many unverified connections stay live under a stricter one.
 */

import {
  Button,
  Input,
  Radio,
  RadioGroup,
  Switch,
  addToast,
} from "@heroui/react";
import Link from "next/link";
import { useState } from "react";
import { SquareCode } from "lucide-react";
import { permissionLabel } from "@synap-core/types/grants";
import { trpc } from "../../../../lib/trpc";
import {
  useApprovePodApp,
  useTrustPodApp,
} from "../../../_lib/presence/use-request-doors";
import { formatRelative, readableError } from "../../../../lib/format";
import { ConfirmModal } from "../../components/confirm-modal";
import { FormModal } from "../../components/form-modal";
import { HostName } from "../../../_lib/host-name";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill } from "../../components/status-pill";
import { approvalSentence, tierLabel } from "../../../apps/_lib/pod-app-view";
import { appHref } from "./app-inventory";
import { APP_DECIDES_ANCHOR } from "./app-decides-section";
import { applicationsT } from "./copy";
import {
  podApprovalKey,
  podApprovalName,
  podApprovalTarget,
  sortPodApprovals,
  type PodApprovalRow,
} from "./pod-approval-model";

type PodAppsMode = "all" | "synap_only" | "approved_only";

/**
 * The pod setting's three values, in the order the card offers them. A
 * setting, not a filter: each is a radio with what it lets in under it, as
 * Settings › Security draws the pod's other access choices.
 */
const POD_APPS_MODES: readonly PodAppsMode[] = [
  "all",
  "synap_only",
  "approved_only",
];

function isPodAppsMode(v: string): v is PodAppsMode {
  return (POD_APPS_MODES as readonly string[]).includes(v);
}

export function PodAppsCard() {
  const t = applicationsT();
  const utils = trpc.useUtils();
  const groups = trpc.apps.adminPodApps.useQuery(undefined, {
    staleTime: 30_000,
  });
  const policy = trpc.apps.adminPolicy.useQuery(undefined, {
    staleTime: 30_000,
  });
  const setPolicy = trpc.apps.adminSetPolicy.useMutation({
    onSuccess: (next) => {
      utils.apps.adminPolicy.setData(undefined, next);
    },
    onError: (err) =>
      addToast({
        title: t("podApps.approved.failed"),
        description: readableError(err.message),
        color: "danger",
      }),
  });
  const setRenewal = trpc.apps.setManagerMayRenew.useMutation({
    onSuccess: (next) => {
      utils.apps.adminPolicy.setData(undefined, next);
    },
    onError: (err) =>
      addToast({
        title: t("podApps.approved.failed"),
        description: readableError(err.message),
        color: "danger",
      }),
  });
  // Approve an app for everyone (from a member's connection, a lapsed
  // approval, or the "Approve an app" form), and end an approval.
  const [adding, setAdding] = useState<string | null>(null);
  const [addError, setAddError] = useState<string | null>(null);
  // With the admin's proof of presence: members then connect it with no
  // screen and no proof of their own (`pod_app_approval`).
  const approve = useApprovePodApp(t("podApps.add.title"), {
    onSuccess: (next) => {
      utils.apps.adminPolicy.setData(undefined, next);
      void utils.apps.podApproved.invalidate();
      setAdding(null);
      setAddError(null);
      addToast({ title: t("podApps.approved.done"), color: "default" });
    },
    onError: (err) => {
      if (adding !== null) {
        setAddError(readableError(err.message) ?? t("podApps.approved.failed"));
        return;
      }
      addToast({
        title: t("podApps.approved.failed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });
  // Trust an app (a proof of presence, `pod_app_trust`) or end its trust.
  const trust = useTrustPodApp(
    (input) =>
      t("podApps.trust.title", {
        name: URL.canParse(input.clientId)
          ? new URL(input.clientId).host
          : input.clientId,
      }),
    {
      onSuccess: (next) => {
        utils.apps.adminPolicy.setData(undefined, next);
        addToast({ title: t("podApps.trust.done"), color: "default" });
      },
      onError: (err) =>
        addToast({
          title: t("podApps.approved.failed"),
          description: readableError(err.message),
          color: "danger",
        }),
    }
  );
  const untrust = trpc.apps.adminUntrustApp.useMutation({
    onSuccess: (next) => {
      utils.apps.adminPolicy.setData(undefined, next);
      addToast({ title: t("podApps.trust.ended"), color: "default" });
    },
    onError: (err) =>
      addToast({
        title: t("podApps.approved.failed"),
        description: readableError(err.message),
        color: "danger",
      }),
  });
  const [endingApproval, setEndingApproval] = useState<PodApprovalRow | null>(
    null
  );
  const endApproval = trpc.apps.adminRevokePodApproval.useMutation({
    onSuccess: (next) => {
      utils.apps.adminPolicy.setData(undefined, next);
      void utils.apps.podApproved.invalidate();
      setEndingApproval(null);
      addToast({ title: t("podApps.approved.ended"), color: "default" });
    },
    onError: (err) => {
      setEndingApproval(null);
      addToast({
        title: t("podApps.approved.failed"),
        description: readableError(err.message),
        color: "danger",
      });
    },
  });
  const [ending, setEnding] = useState<{
    clientId: string;
    domain: string;
    verified: boolean;
    live: number;
  } | null>(null);
  const revokeAll = trpc.apps.adminRevokeClient.useMutation({
    onSuccess: async ({ revoked }) => {
      setEnding(null);
      addToast({
        title: `Revoked for ${revoked} member${revoked === 1 ? "" : "s"}`,
        color: "default",
      });
      await Promise.all([
        utils.apps.adminPodApps.invalidate(),
        utils.apps.adminList.invalidate(),
        utils.apps.adminPolicy.invalidate(),
      ]);
    },
    onError: (err) => {
      setEnding(null);
      addToast({
        title: "Couldn't revoke",
        description: readableError(err.message),
        color: "danger",
      });
    },
  });

  const mode: PodAppsMode | null = policy.data?.mode ?? null;
  const allow = mode === "all";
  const stillLive = policy.data?.unverifiedLive ?? 0;
  const approvals = sortPodApprovals(policy.data?.approved ?? []);
  const approvedIds = new Set(
    approvals.flatMap((a) => (a.clientId ? [a.clientId] : []))
  );
  const trustOf = new Map(
    (policy.data?.trusted ?? []).map((tr) => [tr.clientId, tr])
  );
  const trustBusy = trust.isPending || untrust.isPending;
  const addTarget = adding === null ? null : podApprovalTarget(adding);
  // A managed pod's owner only (the server sends null to everyone else).
  const renewal = policy.data?.managedRenewal ?? null;
  const managerName = renewal?.managerName ?? t("podApps.renewal.manager");
  // Under the radios: why the mode is what it is, and what it leaves live.
  const modeNotes = [
    ...(policy.data?.modeIsDefault && policy.data.managed
      ? [t("podApps.mode.managed")]
      : []),
    ...(mode !== null && mode !== "all"
      ? [t("podApps.mode.stillLive", { n: stillLive })]
      : []),
  ];

  return (
    <SectionCard
      title="Pod apps"
      hint="Apps your members connected to this pod by signing in. Each acts only in the spaces its member approved, and asks before changing anything unless that member turned on Apply automatically."
    >
      <div className="flex flex-col gap-2 px-1 pb-3">
        <p className="text-sm text-foreground/85">{t("podApps.mode.label")}</p>
        {policy.isLoading ? (
          <ResourceRowSkeleton count={1} />
        ) : policy.error || !mode ? (
          <ResourceRowError
            message={t("podApps.mode.failed")}
            onRetry={() => void policy.refetch()}
          />
        ) : (
          <>
            <RadioGroup
              aria-label={t("podApps.mode.label")}
              value={mode}
              isDisabled={setPolicy.isPending}
              onValueChange={(next) => {
                if (isPodAppsMode(next) && next !== mode) {
                  setPolicy.mutate({ mode: next });
                }
              }}
            >
              {POD_APPS_MODES.map((m) => (
                <Radio
                  key={m}
                  value={m}
                  description={t(`podApps.mode.${m}.hint`)}
                >
                  {t(`podApps.mode.${m}`)}
                </Radio>
              ))}
            </RadioGroup>
            {modeNotes.length > 0 ? (
              <p className="max-w-2xl text-pretty text-xs leading-5 text-foreground/65">
                {modeNotes.join(" ")}
              </p>
            ) : null}
          </>
        )}
      </div>

      {renewal ? (
        <div className="flex flex-col gap-1 border-t border-foreground/[0.06] px-1 py-3">
          <Switch
            size="sm"
            isSelected={renewal.allowed}
            isDisabled={setRenewal.isPending}
            onValueChange={(allowed) => setRenewal.mutate({ allowed })}
          >
            {t("podApps.renewal.label", { name: managerName })}
          </Switch>
          <p className="max-w-2xl text-pretty text-xs leading-5 text-foreground/65">
            {t("podApps.renewal.hint", { name: managerName })}
          </p>
        </div>
      ) : null}

      <div className="flex flex-col gap-2 border-t border-foreground/[0.06] px-1 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-foreground/85">
              {t("podApps.approved.title")}
            </p>
            <p className="mt-0.5 max-w-2xl text-pretty text-xs leading-5 text-foreground/65">
              {t("podApps.approved.hint")}
            </p>
          </div>
          <Button
            size="sm"
            variant="flat"
            radius="md"
            className="min-h-10"
            isDisabled={!policy.data}
            onPress={() => {
              setAddError(null);
              setAdding("");
            }}
          >
            {t("podApps.approved.add")}
          </Button>
        </div>
        {policy.data && approvals.length === 0 ? (
          <ResourceRowEmpty message={t("podApps.approved.empty")} />
        ) : (
          <ul className="flex flex-col divide-y divide-foreground/[0.06]">
            {approvals.map((a) => (
              <li
                key={a.clientId ?? `host:${a.redirectHost}`}
                className="flex flex-wrap items-center justify-between gap-2 py-2.5"
              >
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <HostName
                      host={podApprovalName(a)}
                      className="min-w-0 text-sm font-medium text-foreground"
                    />
                    <StatusPill
                      kind={a.lapsed ? "stale" : "healthy"}
                      label={
                        a.lapsed
                          ? t("podApps.approved.lapsed")
                          : t("podApps.approved.ok")
                      }
                    />
                    <span className="text-xs text-foreground/65">
                      {t("podApps.approved.when", {
                        when: formatRelative(a.approvedAt),
                      })}
                    </span>
                  </div>
                  <p className="text-xs leading-5 text-foreground/65">
                    {a.lapsed
                      ? t("podApps.approved.lapsedHint")
                      : a.template.permissions.map(permissionLabel).join(" · ")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {a.lapsed && a.clientId ? (
                    <Button
                      size="sm"
                      variant="flat"
                      color="primary"
                      radius="md"
                      className="min-h-10"
                      isLoading={
                        approve.isPending &&
                        approve.variables?.clientId === a.clientId
                      }
                      onPress={() => approve.mutate({ clientId: a.clientId! })}
                    >
                      {t("podApps.approved.again")}
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="light"
                    radius="md"
                    className="min-h-10"
                    onPress={() => setEndingApproval(a)}
                  >
                    {t("podApps.approved.end")}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {groups.isLoading ? (
        <ResourceRowSkeleton count={2} />
      ) : groups.error ? (
        <ResourceRowError
          message="Couldn't load pod apps."
          onRetry={() => void groups.refetch()}
        />
      ) : (groups.data ?? []).length === 0 ? (
        <ResourceRowEmpty message="No member has connected a pod app yet." />
      ) : (
        <ul className="flex flex-col divide-y divide-foreground/[0.06]">
          {(groups.data ?? []).map((g) => (
            <li key={g.client_id} className="flex flex-col gap-2 px-1 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <SquareCode
                    className="h-4 w-4 shrink-0 text-foreground/65"
                    aria-hidden
                  />
                  {/* Never truncated: the end of the domain is who it is. */}
                  <HostName
                    host={g.domain}
                    className="min-w-0 text-sm font-medium text-foreground"
                  />
                  <StatusPill
                    kind={g.verified ? "healthy" : "stale"}
                    label={tierLabel(g.verified)}
                  />
                  <span className="text-xs tabular-nums text-foreground/65">
                    {g.live} member{g.live === 1 ? "" : "s"}
                  </span>
                  {approvedIds.has(g.client_id) ? (
                    <span className="text-xs text-foreground/65">
                      · {t("podApps.approved.done")}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {!g.verified && policy.data ? (
                    <Switch
                      size="sm"
                      aria-label={t("podApps.trust.label")}
                      isSelected={
                        trustOf.has(g.client_id) &&
                        !trustOf.get(g.client_id)!.lapsed
                      }
                      isDisabled={trustBusy}
                      onValueChange={(on) =>
                        on
                          ? trust.mutate({ clientId: g.client_id })
                          : untrust.mutate({ clientId: g.client_id })
                      }
                    >
                      {t("podApps.trust.label")}
                    </Switch>
                  ) : null}
                  {trustOf.get(g.client_id)?.lapsed ? (
                    <Button
                      size="sm"
                      variant="light"
                      radius="md"
                      className="min-h-10"
                      isLoading={untrust.isPending}
                      onPress={() => untrust.mutate({ clientId: g.client_id })}
                    >
                      {t("podApps.trust.revoke")}
                    </Button>
                  ) : null}
                  {!approvedIds.has(g.client_id) && policy.data ? (
                    <Button
                      size="sm"
                      variant="flat"
                      radius="md"
                      className="min-h-10"
                      isLoading={
                        approve.isPending &&
                        approve.variables?.clientId === g.client_id
                      }
                      onPress={() => approve.mutate({ clientId: g.client_id })}
                    >
                      {t("podApps.approved.forEveryone")}
                    </Button>
                  ) : null}
                  {g.live > 0 ? (
                    <Button
                      size="sm"
                      variant="flat"
                      color="danger"
                      radius="md"
                      className="min-h-10"
                      onPress={() =>
                        setEnding({
                          clientId: g.client_id,
                          domain: g.domain,
                          verified: g.verified,
                          live: g.live,
                        })
                      }
                    >
                      Revoke for everyone
                    </Button>
                  ) : null}
                </div>
              </div>
              {trustOf.has(g.client_id) ? (
                <p className="pl-6 text-xs leading-5 text-foreground/65">
                  {trustOf.get(g.client_id)!.lapsed
                    ? `${t("podApps.trust.lapsed")}. ${t("podApps.trust.lapsedHint")}`
                    : t("podApps.trust.hint")}
                </p>
              ) : null}
              {trustOf.get(g.client_id) &&
              !trustOf.get(g.client_id)!.lapsed &&
              g.members.find((m) => !m.revoked_at) ? (
                <Link
                  href={`${appHref("key", g.members.find((m) => !m.revoked_at)!.public_id)}#${APP_DECIDES_ANCHOR}`}
                  className="inline-flex min-h-10 items-center pl-6 text-xs font-medium text-foreground/80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                >
                  {t("decides.link")}
                </Link>
              ) : null}
              <ul className="flex flex-col gap-1 pl-6">
                {g.members.map((m) => (
                  <li key={m.public_id} className="text-xs leading-5">
                    <Link
                      href={appHref("key", m.public_id)}
                      className="font-medium text-foreground/80 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
                    >
                      {m.owner?.name ?? m.owner?.email ?? "A former member"}
                    </Link>{" "}
                    <span className="text-foreground/65">
                      {m.revoked_at
                        ? `· revoked ${formatRelative(m.revoked_at)}`
                        : `· ${approvalSentence(m.approved)} · ${
                            m.last_used_at
                              ? `last used ${formatRelative(m.last_used_at)}`
                              : "never used"
                          }`}
                    </span>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}

      <ConfirmModal
        isOpen={ending !== null}
        onClose={() => setEnding(null)}
        onConfirm={() =>
          ending && revokeAll.mutate({ clientId: ending.clientId })
        }
        title={`Revoke ${ending?.domain ?? "this app"} for everyone?`}
        consequence={
          <p>
            {`Every member's connection of ${ending?.domain ?? "this app"} stops now (${ending?.live ?? 0} member${ending?.live === 1 ? "" : "s"}): its tokens, its sign-in renewals and its webhooks. A member can connect it again later${
              allow || ending?.verified
                ? ""
                : mode === "approved_only"
                  ? ", while it is approved for everyone"
                  : ", once you allow apps that are not Synap apps again"
            }.`}
          </p>
        }
        confirmLabel="Revoke for everyone"
        isPending={revokeAll.isPending}
      />

      <ConfirmModal
        isOpen={endingApproval !== null}
        onClose={() => setEndingApproval(null)}
        onConfirm={() =>
          endingApproval && endApproval.mutate(podApprovalKey(endingApproval))
        }
        title={t("podApps.approved.endTitle", {
          name: endingApproval ? podApprovalName(endingApproval) : "",
        })}
        consequence={
          <p>
            {t("podApps.approved.endConsequence", {
              mode: mode ?? "all",
            })}
          </p>
        }
        confirmLabel={t("podApps.approved.end")}
        isPending={endApproval.isPending}
      />

      {adding !== null ? (
        <FormModal
          title={t("podApps.add.title")}
          submitLabel={t("podApps.add.submit")}
          isPending={approve.isPending}
          canSubmit={addTarget !== null}
          error={addError}
          onClose={() => {
            setAdding(null);
            setAddError(null);
          }}
          onSubmit={() => addTarget && approve.mutate(addTarget)}
        >
          <Input
            autoFocus
            size="sm"
            label={t("podApps.add.field")}
            description={t("podApps.add.fieldHint")}
            value={adding}
            onValueChange={(v) => {
              setAdding(v);
              setAddError(null);
            }}
          />
        </FormModal>
      ) : null}
    </SectionCard>
  );
}
