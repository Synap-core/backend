"use client";

/**
 * One computer, the one object page — drawn by `/devices/[id]` (pod admin,
 * any member's computer) and `/my-devices/[id]` (the person's own). The
 * route supplies the row (from `machines.adminList` or `machines.list`), the
 * frame, and what the viewer may follow (`links`); everything else is here.
 *
 * The acts — Rename, Change key lifetime, whose computer it is
 * (`setBelongsTo`), Revoke — go through `machines.*`,
 * which let the computer's owner or a pod admin act (`loadManageableMachine`)
 * and refuse a key. Revoke is governed (`checkPermissionOrPropose`): a
 * `proposed` answer means it waits for review and NOTHING was revoked yet,
 * and the page says exactly that.
 *
 * Rotation is not a button: a computer's new key can only reach the computer
 * through the device flow, so the page hands over the one line to run there.
 *
 * One focus (rule surfaces "One focus per screen"): the Overview is its
 * agents, whether it can start them, and its keys; the header's one primary
 * is the next move its state names (`computerNextMove`: Reconnect, Set it
 * up, or none). Configuration (rename, key lifetime, scripts, installs,
 * whose it is, what its agents may do) is one step away: the ⋯ menu and the
 * Settings tab. A switch's state is its mark; a refused change stays on its
 * card (`WriteRefusal`), never a toast that folds.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Radio,
  RadioGroup,
  Switch,
  addToast,
} from "@heroui/react";
import { ArrowRight, Bot, KeyRound, MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import {
  isComputerBelongsTo,
  seenLine,
  type ComputerBelongsTo,
} from "@synap-core/types/computers";
import { resolveServiceName } from "@synap-core/types/service-marks";
import { humanizeToken } from "@synap-core/types/vocabulary";
import type { WorkProtocol } from "@synap-core/types/agents";
import { OPEN_SESSION_STATUSES } from "@synap-core/types/focus-sessions";
import { trpc } from "../../../../lib/trpc";
import {
  formatDate,
  formatRelative,
  formatTimestamp,
  shortId,
} from "../../../../lib/format";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { writeModeLabel } from "../../../../lib/agent-writes/agent-writes";
import { useT } from "../../../../lib/i18n/locale-provider";
import { navHref } from "../../../../lib/console-nav";
import { CommandLine } from "../../../_lib/command-line";
import type { DangerAction } from "../../../_lib/object/danger-zone";
import {
  loadFailure,
  notFound,
  type FailureWording,
} from "../../../_lib/object/load-failure";
import { SubjectActivity } from "../../../_lib/object/subject-activity";
import {
  useSetMachineBelongsTo,
  useSetMachineHostsServices,
  useSetMachineRunsScripts,
  useSetMachineTakes,
  useSetMachineWakesAgents,
} from "../../../_lib/presence/use-sensitive-actions";
import {
  TAKES_ANCHOR,
  START_AGENTS_ANCHOR,
  runningByAgent,
  type LiveRun,
} from "../../../_lib/object/agent-runs";
import { RunMark } from "../../../_lib/object/views/session-run";
import { FixAnchor, focusAnchor } from "../../../_lib/object/fix-anchor";
import {
  WriteRefusal,
  writeRefusalDetail,
} from "../../../_lib/receipt/write-refusal";
import { failureReceipt } from "../../../_lib/receipt/decision-receipt";
import { showReceipt } from "../../../_lib/receipt/decision-receipt-toast";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import type { ObjectFrame } from "../../../_lib/object/views/object-frame";
import {
  ResourceRow,
  ResourceRowEmpty,
  ResourceRowError,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { StatusPill, type StatusKind } from "../../components/status-pill";
import { ConfirmModal } from "../../components/confirm-modal";
import {
  ComputerKeyLifetimeModal,
  RenameComputerModal,
} from "./computer-modals";
import { ComputerWrites, useAgentsOnComputer } from "./computer-writes-section";
import { ComputerAccessSection } from "./computer-access-section";
import { InstalledHere } from "../../../_lib/tool-install/installed-here";
import { agentModeOnComputer } from "./computer-writes";
import { computersT, en, fr } from "./copy";
import {
  INSTALLS_ANCHOR,
  RECONNECT_ANCHOR,
  RECONNECT_COMMAND,
  activityLine,
  belongsToChangeNeedsConfirm,
  belongsToChoices,
  belongsToMark,
  computerNextMove,
  computerSummary,
  installsKeyRefused,
  keyLifetimeLine,
  keyStatus,
  keysOnComputer,
  leaveAgentsConfirm,
  ownerSelect,
  ownerWords,
  platformLabel,
  revokeImpact,
  revokeLine,
  scriptsOwnerWords,
  seedsRevokedLine,
  startAgentsCard,
  takesChoice,
  takesChoices,
  takesInput,
  takesLine,
  takesSavedLine,
  type ComputerLike,
  type StartAgentsMark,
} from "./computer-model";

const CATALOGS = { en, fr };

/** Agents the Overview previews before "Show all N agents". */
const AGENTS_PREVIEW = 3;

/**
 * A computer has no page in the Synap app — this one is the only one — so a
 * failed read never offers to open it there.
 */
const NOT_IN_APP: FailureWording = { inApp: false };

/** What the viewer may follow from this page (admin pages link out more). */
export interface ComputerLinks {
  /** An agent's row on the Agents page. */
  agentHref?: (agentId: string) => string;
  /** A key's row on the Keys page. */
  keyHref?: (keyId: string) => string;
  /** The owner's row on the Members page. */
  ownerHref?: (userId: string) => string;
}

/**
 * Whether the page draws "What it can do" (each key's access and its Change
 * door). The pod admin's route does: it reads every key on the pod.
 */
export type ComputerAccessView = "keys" | "none";

export function ComputerObject({
  id,
  computer,
  isLoading,
  error,
  frame,
  viewerId,
  links,
  podDefaultDays,
  accessView = "none",
}: {
  id: string;
  /** The loaded row; undefined while loading, null when it is not there. */
  computer: ComputerLike | null | undefined;
  isLoading: boolean;
  error: { data?: { code?: string | null } | null } | null;
  frame: ObjectFrame;
  viewerId: string | null;
  links: ComputerLinks;
  /** The pod default lifetime, when the viewer may read it. */
  podDefaultDays?: number | null;
  /** "What it can do" (`ComputerAccessView`); off unless the route asks. */
  accessView?: ComputerAccessView;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const tc = computersT();
  const utils = trpc.useUtils();
  const [dialog, setDialog] = useState<null | "rename" | "lifetime">(null);
  const [proposalId, setProposalId] = useState<string | null>(null);
  // Leaving "An agent's" waits here for its confirm (it takes approvals back).
  const [leaveAgents, setLeaveAgents] = useState<ComputerBelongsTo | null>(
    null
  );
  // The switches (Starts its agents, Runs scripts, Installs from the pod)
  // are sensitive actions. The switch is the mark: an applied change says
  // nothing more; a proposed one says it waits, with its review door; a
  // refused one stays on the card (`WriteRefusal`), never a folding toast.
  const onSwitched = async () => {
    await utils.machines.invalidate();
  };
  const onSwitchFailed = (err: { data?: { code?: string | null } | null }) => {
    redirectToLoginIfUnauthorized(err);
  };
  const wakesAgents = useSetMachineWakesAgents({
    onSuccess: onSwitched,
    onError: onSwitchFailed,
  });
  // "Takes" (decision a47cab7b): a sensitive action, like the switches.
  // A proposed change waits for review: said on the card, with its door.
  const [takesProposalId, setTakesProposalId] = useState<string | null>(null);
  const takes = useSetMachineTakes({
    onSuccess: async (out) => {
      if (out.status === "proposed") {
        setTakesProposalId(out.proposalId);
      } else {
        setTakesProposalId(null);
        addToast({
          title: takesSavedLine(computer?.name ?? "", out.takes),
          color: "default",
        });
      }
      await utils.machines.invalidate();
    },
    onError: (err) => {
      onSwitchFailed(err);
      // Its Change button was busy (disabled): put the reader back on the
      // card where the refusal is said.
      focusAnchor(TAKES_ANCHOR);
    },
  });
  // With the proof of presence (W3 slice 3): a sensitive action.
  const runsScripts = useSetMachineRunsScripts({
    onSuccess: onSwitched,
    onError: onSwitchFailed,
  });
  // "Installs from the pod" (backend#779): a sensitive action, like Runs scripts.
  const hostsServices = useSetMachineHostsServices({
    onSuccess: onSwitched,
    onError: onSwitchFailed,
  });
  const belongsTo = useSetMachineBelongsTo({
    onSuccess: async (out) => {
      if (out.status !== "proposed")
        addToast({
          title: `${computer?.name ?? "This computer"}: ${belongsToMark(out) ?? ""}`,
          description: seedsRevokedLine(out.seedsRevoked) ?? undefined,
          color: "default",
        });
      await utils.machines.invalidate();
    },
    onError: onSwitchFailed,
  });
  const revoke = trpc.machines.revoke.useMutation({
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      // A failure never folds by itself (feedback-and-forms §1).
      showReceipt(failureReceipt("Couldn’t revoke this computer", err));
    },
  });

  if (isLoading) return frame.loading("Loading computer…");
  if (!computer) {
    // No error and no row: the list loaded and this computer is not in it.
    return frame.failure({
      kind: "machine",
      id,
      failure:
        loadFailure(error, "Computer", NOT_IN_APP) ??
        notFound("Computer", NOT_IN_APP),
      openIn: false,
    });
  }

  const c = computer;
  const owner = ownerWords(c, viewerId);
  const words = scriptsOwnerWords(c, viewerId);
  const who = ownerSelect(c, viewerId);
  const revoked = c.key?.state === "revoked";
  const start = startAgentsCard(c);
  // The header's one primary: the next move its state names, else none.
  const next = computerNextMove(c);
  const impact = revokeImpact(c);
  const revoking = revoke.isPending;
  // The switch is on but no live key carries it (backend MachineView
  // hostRunnerKey): its installs wait, said here with the one-click repair
  // (turning the switch on again applies it to the computer's keys).
  const keyMissing = c.hostsServices === true && c.hostRunnerKey === false;
  // Its worker asked with a key the door refused, since it last leased
  // (backend hostRunnerRefusedAt): which key, when, and the way out, never
  // a switch that reads "on" while every install waits.
  const keyRefused = keyMissing ? null : installsKeyRefused(c);
  const repairInstalls = (
    <Button
      size="sm"
      radius="md"
      color="primary"
      isLoading={hostsServices.isPending}
      onPress={() =>
        hostsServices.mutate({
          machineId: c.id,
          enabled: true,
        })
      }
    >
      {tc("installs.repair")}
    </Button>
  );
  const keys = keysOnComputer(c);
  const whose = belongsToMark(c);

  const danger: DangerAction[] = revoked
    ? []
    : [
        {
          key: "revoke",
          label: tc("revoke.label"),
          description: revokeLine(c),
          confirmLabel: tc("revoke.confirm"),
          isPending: revoking,
          consequence: (
            <>
              <p>
                {tc("revoke.impact", {
                  computer: c.name,
                  keys: impact.liveKeys,
                  agents: impact.agents,
                })}
              </p>
              <p className="mt-2">{tc("revoke.stays")}</p>
              <div className="mt-1">
                <CommandLine command={RECONNECT_COMMAND} />
              </div>
              <p className="mt-2">{tc("revoke.review")}</p>
            </>
          ),
          onConfirm: async () => {
            const res = await revoke.mutateAsync({ machineId: c.id });
            // Its keys and its agents' keys stop: the Keys list reads them too.
            await Promise.all([
              utils.machines.invalidate(),
              utils.agentUsers.list.invalidate(),
              utils.apiKeys.invalidate(),
            ]);
            if (res.status === "proposed") {
              setProposalId(res.proposalId);
              addToast({
                title: tc("revoke.proposed"),
                description: tc("revoke.proposedHint"),
                color: "default",
              });
              return;
            }
            addToast({
              title: tc("revoke.done"),
              description: tc("revoke.doneKeys", { n: res.revokedKeys }),
              color: "default",
            });
          },
        },
      ];

  // The next move lands on its card, focused: on this tab at once, else the
  // tab that holds it opens on the anchor and `FixAnchor` focuses it there.
  const goTo = (anchor: string, tab: "settings" | null) => {
    if (focusAnchor(anchor)) return;
    router.push(`${pathname}${tab ? `?tab=${tab}` : ""}#${anchor}`);
  };
  const nextDoor =
    next === "reconnect"
      ? { anchor: RECONNECT_ANCHOR, tab: null, label: tc("obj.reconnect") }
      : next === "set_up"
        ? { anchor: START_AGENTS_ANCHOR, tab: null, label: tc("obj.setUp") }
        : next === "check"
          ? { anchor: START_AGENTS_ANCHOR, tab: null, label: tc("obj.check") }
          : next === "repair_installs"
            ? {
                anchor: INSTALLS_ANCHOR,
                tab: "settings" as const,
                label: tc("obj.repairInstalls"),
              }
            : null;

  // Reconnect sits on the Overview when it is the next move, else it is a
  // setting (rotate the keys) one step away.
  const reconnectCard = (
    <FixAnchor id={RECONNECT_ANCHOR}>
      <SectionCard
        title={tc(revoked ? "reconnect.titleRevoked" : "reconnect.title")}
      >
        <div className="flex flex-col gap-2">
          <p className="text-[12.5px] leading-relaxed text-foreground/65">
            {tc(revoked ? "reconnect.revoked" : "reconnect.rotate", {
              computer: c.name,
            })}
          </p>
          <CommandLine command={RECONNECT_COMMAND} />
          <p className="text-[12px] text-foreground/65">
            {tc("reconnect.lifetime", { n: c.effectiveKeyTtlDays })}
          </p>
        </div>
      </SectionCard>
    </FixAnchor>
  );

  return (
    <>
      {frame.object({
        header: {
          kind: "machine",
          title: c.name,
          summary: computerSummary(c, viewerId, (d) => formatRelative(d)),
          status: keyStatus(c.key, Date.now(), { withDetail: true }),
          breadcrumb: frame.breadcrumb?.(c.name),
          primaryAction: nextDoor ? (
            <Button
              size="sm"
              radius="md"
              color="primary"
              onPress={() => goTo(nextDoor.anchor, nextDoor.tab)}
            >
              {nextDoor.label}
            </Button>
          ) : undefined,
          // Configuration is one step away: Rename and the key lifetime.
          overflow: (
            <Dropdown>
              <DropdownTrigger>
                <Button
                  size="sm"
                  radius="md"
                  variant="light"
                  isIconOnly
                  aria-label={tc("obj.more", { computer: c.name })}
                >
                  <MoreHorizontal className="h-4 w-4" aria-hidden />
                </Button>
              </DropdownTrigger>
              <DropdownMenu
                aria-label={tc("obj.more", { computer: c.name })}
                onAction={(key) =>
                  setDialog(key === "lifetime" ? "lifetime" : "rename")
                }
              >
                {[
                  <DropdownItem key="rename">{tc("obj.rename")}</DropdownItem>,
                  ...(revoked
                    ? []
                    : [
                        <DropdownItem key="lifetime">
                          {tc("obj.lifetime")}
                        </DropdownItem>,
                      ]),
                ]}
              </DropdownMenu>
            </Dropdown>
          ),
        },
        facts: [
          ...(c.hostname
            ? [{ label: tc("fact.hostname"), value: c.hostname, mono: true }]
            : []),
          ...(platformLabel(c.platform)
            ? [
                {
                  label: tc("fact.platform"),
                  value: platformLabel(c.platform),
                },
              ]
            : []),
          ...(owner
            ? [
                {
                  label: tc("fact.owner"),
                  value:
                    c.owner && links.ownerHref ? (
                      <Link
                        href={links.ownerHref(c.owner.id)}
                        className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 hover:underline"
                      >
                        {capitalize(owner)}
                      </Link>
                    ) : (
                      capitalize(owner)
                    ),
                },
              ]
            : []),
          ...(whose ? [{ label: tc("fact.whose"), value: whose }] : []),
          { label: tc("fact.created"), value: formatDate(c.createdAt) },
          { label: tc("fact.keyLifetime"), value: keyLifetimeLine(c) },
        ],
        factColumns: 3,
        children: proposalId ? (
          <ReviewWaiting
            line={tc("obj.revokingWaiting", { name: c.name })}
            proposalId={proposalId}
          />
        ) : undefined,
        tabs: [
          {
            key: "overview",
            label: tc("tab.overview"),
            content: (
              <div className="flex flex-col gap-5">
                <SectionCard
                  title={tc("obj.agentsTitle")}
                  actions={
                    c.agents.length > AGENTS_PREVIEW ? (
                      <Link
                        href="?tab=agents"
                        scroll={false}
                        className="rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 text-[12px] text-foreground/65 hover:text-foreground hover:underline"
                      >
                        {tc("obj.showAllAgents", { n: c.agents.length })}
                      </Link>
                    ) : undefined
                  }
                >
                  <AgentRows
                    computer={c}
                    limit={AGENTS_PREVIEW}
                    agentHref={links.agentHref}
                  />
                  {/* Which work its agents are handed (decision a47cab7b):
                      the current choice and one door to change it. A
                      computer with no agent is handed nothing: omitted. */}
                  {!revoked && c.agents.length > 0 && (
                    <TakesRow
                      computer={c}
                      pending={takes.isPending}
                      proposalId={takesProposalId}
                      error={takes.error}
                      onChoose={(choice) =>
                        takes.mutate({
                          machineId: c.id,
                          takes: takesInput(choice),
                        })
                      }
                    />
                  )}
                </SectionCard>
                {!revoked && (
                  <FixAnchor id={START_AGENTS_ANCHOR}>
                    <SwitchCard
                      title={tc("start.title")}
                      // Off says itself on the switch: no second mark.
                      mark={
                        start.mark === "off"
                          ? undefined
                          : {
                              kind: START_MARK_PILL[start.mark],
                              label: start.markLabel,
                            }
                      }
                      switchLabel={tc("start.switch", { computer: c.name })}
                      on={c.wakesAgents === true}
                      mutation={wakesAgents}
                      onChange={(enabled) =>
                        wakesAgents.mutate({ machineId: c.id, enabled })
                      }
                    >
                      <p className="text-[12.5px] text-foreground/75">
                        {start.line}
                      </p>
                      {start.setup && (
                        <>
                          <CommandLine command={start.setup.command} />
                          {start.setup.note && (
                            <p className="text-[12px] text-foreground/65">
                              {start.setup.note}
                            </p>
                          )}
                          {start.setup.noteCommand && (
                            <CommandLine command={start.setup.noteCommand} />
                          )}
                        </>
                      )}
                    </SwitchCard>
                  </FixAnchor>
                )}
                {/* What is installed on it: what it holds, not a setting. */}
                {!revoked && (
                  <InstalledHere
                    computer={c}
                    isOwn={ownerWords(c, viewerId) === "you"}
                  />
                )}
                <SectionCard
                  title={tc("keys.title")}
                  hint={
                    keys.length > 0
                      ? tc("keys.count", { n: keys.length })
                      : undefined
                  }
                >
                  {keys.length === 0 ? (
                    <ResourceRowEmpty message={tc("keys.none")} />
                  ) : (
                    <div className="-mx-2 divide-y divide-foreground/[0.05]">
                      {keys.map((k) => (
                        <ResourceRow
                          key={k.key.id}
                          Icon={KeyRound}
                          primary={k.own ? tc("keys.own") : k.holderName}
                          secondary={[
                            shortId(k.key.id),
                            k.key.expiresAt
                              ? tc("keys.expires", {
                                  date: formatDate(k.key.expiresAt),
                                })
                              : tc("keys.noExpiry"),
                          ].join(" · ")}
                          status={keyStatus(k.key)}
                          onSelect={
                            links.keyHref
                              ? () => router.push(links.keyHref!(k.key.id))
                              : undefined
                          }
                        />
                      ))}
                    </div>
                  )}
                </SectionCard>
                {next === "reconnect" && reconnectCard}
              </div>
            ),
          },
          {
            key: "agents",
            label: tc("tab.agents", { n: c.agents.length }),
            content: (
              <SectionCard title={tc("obj.agentsTitle")}>
                <AgentRows computer={c} agentHref={links.agentHref} />
              </SectionCard>
            ),
          },
          {
            key: "settings",
            label: tc("tab.settings"),
            content: (
              <div className="flex flex-col gap-5">
                {accessView === "keys" && (
                  <ComputerAccessSection computer={c} />
                )}
                {!revoked && <ComputerWrites computer={c} />}
                {!revoked && (
                  <SwitchCard
                    title={tc("scripts.title")}
                    switchLabel={tc("scripts.switch")}
                    on={c.runsScripts === true}
                    mutation={runsScripts}
                    onChange={(enabled) =>
                      runsScripts.mutate({ machineId: c.id, enabled })
                    }
                  >
                    <p className="text-[12.5px] text-foreground/75">
                      {tc(c.runsScripts ? "scripts.on" : "scripts.off", {
                        computer: c.name,
                        ...who,
                      })}
                    </p>
                  </SwitchCard>
                )}
                {!revoked && (
                  <FixAnchor id={INSTALLS_ANCHOR}>
                    <SwitchCard
                      title={tc("installs.title")}
                      switchLabel={tc("installs.switch")}
                      on={c.hostsServices === true}
                      mutation={hostsServices}
                      onChange={(enabled) =>
                        hostsServices.mutate({ machineId: c.id, enabled })
                      }
                    >
                      {keyMissing ? (
                        <div className="flex flex-wrap items-center gap-3">
                          <p
                            role="status"
                            className="min-w-0 flex-1 text-[12.5px] text-status-down"
                          >
                            {tc("installs.keyMissing", { computer: c.name })}
                          </p>
                          {repairInstalls}
                        </div>
                      ) : keyRefused ? (
                        <div className="flex flex-col gap-2">
                          <div className="flex flex-wrap items-center gap-3">
                            <p
                              role="status"
                              className="min-w-0 flex-1 text-[12.5px] text-status-down"
                            >
                              {keyRefused.keyHint
                                ? tc("installs.keyRefused", {
                                    computer: c.name,
                                    at: formatTimestamp(keyRefused.at),
                                    hint: keyRefused.keyHint,
                                  })
                                : tc("installs.keyRefusedNoHint", {
                                    computer: c.name,
                                    at: formatTimestamp(keyRefused.at),
                                  })}
                            </p>
                            {repairInstalls}
                          </div>
                          <CommandLine command={RECONNECT_COMMAND} />
                        </div>
                      ) : (
                        <p className="text-[12.5px] text-foreground/75">
                          {tc(
                            c.hostsServices ? "installs.on" : "installs.off",
                            {
                              computer: c.name,
                              ...who,
                            }
                          )}
                        </p>
                      )}
                    </SwitchCard>
                  </FixAnchor>
                )}
                {/* 0388: set at approval, changed only here. A row from
                    before it (no `belongsTo`) shows the choices with none
                    selected: never a guessed answer, never a hidden door. */}
                {!revoked && (
                  <SectionCard title={tc("whose.title")}>
                    {!c.belongsTo && (
                      <p className="mb-2 text-[12.5px] text-foreground/65">
                        {tc("obj.belongsUnset")}
                      </p>
                    )}
                    <RadioGroup
                      aria-label={tc("whose.title")}
                      size="sm"
                      value={c.belongsTo ?? null}
                      // Read-only while it saves, never disabled: focus stays.
                      isReadOnly={belongsTo.isPending}
                      onValueChange={(v) => {
                        if (!isComputerBelongsTo(v) || v === c.belongsTo)
                          return;
                        if (belongsToChangeNeedsConfirm(c.belongsTo, v))
                          setLeaveAgents(v);
                        else
                          belongsTo.mutate({ machineId: c.id, belongsTo: v });
                      }}
                    >
                      {belongsToChoices().map((choice) => (
                        <Radio
                          key={choice.value}
                          value={choice.value}
                          description={choice.line}
                        >
                          {choice.label}
                        </Radio>
                      ))}
                    </RadioGroup>
                    <ChangeAnswer mutation={belongsTo} />
                    {leaveAgents && (
                      <ConfirmModal
                        isOpen
                        onClose={() => setLeaveAgents(null)}
                        onConfirm={() => {
                          setLeaveAgents(null);
                          belongsTo.mutate({
                            machineId: c.id,
                            belongsTo: leaveAgents,
                          });
                        }}
                        {...leaveAgentsConfirm(c.name, leaveAgents)}
                        confirmColor="danger"
                      />
                    )}
                  </SectionCard>
                )}
                {next !== "reconnect" && reconnectCard}
              </div>
            ),
          },
          {
            key: "activity",
            label: tc("tab.activity"),
            content: (
              <SubjectActivity
                subjectIds={[c.id]}
                line={(e) => activityLine(e, humanizeToken, words.whose)}
              />
            ),
          },
        ],
        advanced: {
          ids: [
            { label: "Computer id", value: c.id },
            ...(c.key ? [{ label: "Key id", value: c.key.id }] : []),
          ],
          raw: c,
        },
        danger,
      })}
      {dialog === "rename" && (
        <RenameComputerModal computer={c} onClose={() => setDialog(null)} />
      )}
      {dialog === "lifetime" && (
        <ComputerKeyLifetimeModal
          computer={c}
          podDefaultDays={podDefaultDays}
          onClose={() => setDialog(null)}
        />
      )}
    </>
  );
}

/** The "Starts its agents" mark's pill, per state. */
const START_MARK_PILL: Record<StartAgentsMark, StatusKind> = {
  ready: "healthy",
  off: "unknown",
  not_running: "stale",
  not_set_up: "stale",
};

/** A sensitive write's state as the cards read it (`useSensitiveAction`). */
interface ChangeLike {
  isPending: boolean;
  error: { message?: string; data?: { code?: string | null } | null } | null;
  data?: { status: string; proposalId?: string } | undefined;
}

/**
 * What the pod answered a change on this card, kept on the card: a proposed
 * change waits for review (with its door); a refused or failed one says so
 * until the person acts again. An applied change says nothing: the control
 * already shows it.
 */
function ChangeAnswer({ mutation }: { mutation: ChangeLike }) {
  const tc = computersT();
  if (mutation.error)
    return (
      <div className="mt-2">
        <WriteRefusal
          title={tc("change.failed")}
          detail={writeRefusalDetail(mutation.error)}
        />
      </div>
    );
  if (mutation.data?.status === "proposed" && mutation.data.proposalId)
    return (
      <div className="mt-2">
        <ReviewWaiting
          line={tc("change.proposed")}
          proposalId={mutation.data.proposalId}
        />
      </div>
    );
  return null;
}

/** "Waiting for review", with the one door to it. */
function ReviewWaiting({
  line,
  proposalId,
}: {
  line: string;
  proposalId: string;
}) {
  const tc = computersT();
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-status-stale/10 px-3 py-2.5 ring-1 ring-inset ring-status-stale/30">
      <p className="min-w-0 flex-1 text-[12.5px] text-foreground">{line}</p>
      <Button
        as={Link}
        href={navHref("review", { focus: proposalId })}
        size="sm"
        variant="flat"
        radius="md"
        endContent={<ArrowRight className="h-3.5 w-3.5" />}
      >
        {tc("obj.openReview")}
      </Button>
    </div>
  );
}

/**
 * A setting that is on or off: its switch IS the state (a mark, never a
 * sentence button), named by what it lets the computer do; the card's own
 * readiness mark beside the title when it has one; what the pod answered
 * the last change (`ChangeAnswer`).
 */
function SwitchCard({
  title,
  mark,
  switchLabel,
  on,
  mutation,
  onChange,
  children,
}: {
  title: string;
  mark?: { kind: StatusKind; label: string };
  switchLabel: string;
  on: boolean;
  mutation: ChangeLike;
  onChange: (enabled: boolean) => void;
  children: ReactNode;
}) {
  return (
    <SectionCard
      title={title}
      actions={
        mark ? <StatusPill kind={mark.kind} label={mark.label} /> : undefined
      }
    >
      <div className="flex flex-col gap-2">
        <Switch
          size="sm"
          isSelected={on}
          // Read-only while it saves, never disabled: a disabled control
          // drops focus, and a refusal then lands with the reader lost.
          isReadOnly={mutation.isPending}
          onValueChange={onChange}
        >
          <span className="text-[12.5px] text-foreground">{switchLabel}</span>
        </Switch>
        {children}
        <ChangeAnswer mutation={mutation} />
      </div>
    </SectionCard>
  );
}

function AgentRows({
  computer,
  limit,
  agentHref,
}: {
  computer: ComputerLike;
  limit?: number;
  agentHref?: (agentId: string) => string;
}) {
  const router = useRouter();
  const t = useT(CATALOGS);
  // What each agent's writes really follow (the stricter of it and this
  // computer), as a mark on its row; nothing while it is unread.
  const writes = useAgentsOnComputer(computer);
  const running = useRunningOnComputer(computer);
  const modeMark = (agentId: string): string | null => {
    const read = writes.byId.get(agentId);
    if (!read)
      return writes.failedIds.has(agentId) ? t("agent.mode.failed") : null;
    const { mode, source } = agentModeOnComputer(read);
    const label = writeModeLabel(mode);
    return source === "computer"
      ? t("agent.mode.computer", { mode: label })
      : source === "agent"
        ? t("agent.mode.agent", { mode: label })
        : t("agent.mode.podDefault", { mode: label });
  };
  if (computer.agents.length === 0)
    return <ResourceRowEmpty message={t("agents.none")} />;
  const shown =
    limit === undefined ? computer.agents : computer.agents.slice(0, limit);
  return (
    <div className="-mx-2 divide-y divide-foreground/[0.05]">
      {shown.map((a) => {
        const run = running.byAgent.get(a.id);
        return (
          <ResourceRow
            key={a.id}
            Icon={Bot}
            primary={a.name}
            secondary={[
              serviceOf(a),
              seenLine(a.lastSeenAt, (d) => formatRelative(d)),
              modeMark(a.id),
            ]
              .filter(Boolean)
              .join(" · ")}
            status={keyStatus(a.key)}
            onSelect={
              agentHref ? () => router.push(agentHref(a.id)) : undefined
            }
            actions={run ? <RunningMark run={run} /> : undefined}
          />
        );
      })}
      {running.failed && (
        <ResourceRowError
          message={t("obj.runningFailed")}
          onRetry={running.retry}
        />
      )}
    </div>
  );
}

/**
 * What each agent on this computer runs now, by agent id: the sessions worked
 * on it (`focusSessions.list` narrowed to this computer, open ones, with each
 * row's `holder`), read through `runningByAgent`. A pending read marks
 * nothing yet; a failed one says so under the rows, never "nothing runs".
 */
function useRunningOnComputer(computer: ComputerLike): {
  byAgent: Map<string, LiveRun>;
  failed: boolean;
  retry: () => void;
} {
  const read = trpc.focusSessions.list.useQuery(
    {
      machine: computer.name,
      status: [...OPEN_SESSION_STATUSES] as [
        (typeof OPEN_SESSION_STATUSES)[number],
        ...(typeof OPEN_SESSION_STATUSES)[number][],
      ],
      kind: "all",
      order: "open_first",
      nextMove: true,
      limit: 50,
    },
    { enabled: computer.agents.length > 0, staleTime: 15_000, retry: false }
  );
  return {
    byAgent: runningByAgent(read.data ?? []),
    failed: read.isError,
    retry: () => void read.refetch(),
  };
}

/** "● Working · <session>": the agent's live run, a door to its session. */
function RunningMark({ run }: { run: LiveRun }) {
  const href = objectPage("session", run.sessionId);
  const body = (
    <span className="inline-flex max-w-[16rem] items-center gap-1.5 text-[12px]">
      <RunMark tone={run.tone} label={run.label} />
      <span className="truncate text-foreground/75">{run.title}</span>
    </span>
  );
  return href ? (
    <Link
      href={href}
      className="rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
    >
      {body}
    </Link>
  ) : (
    body
  );
}

/**
 * What runs the agent, by the service-name door ("Claude Code"); left out
 * when it only repeats the agent's name.
 */
function serviceOf(a: ComputerLike["agents"][number]): string | null {
  if (!a.agentType) return null;
  const service = resolveServiceName(a.agentType);
  return service.trim().toLowerCase() === a.name.trim().toLowerCase()
    ? null
    : service;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** "Work it takes": what its agents may be handed, and one door to change it. */
function TakesRow({
  computer,
  pending,
  proposalId,
  error,
  onChoose,
}: {
  computer: ComputerLike;
  pending: boolean;
  proposalId: string | null;
  /** The last change's refusal: said here until the next one. */
  error: ChangeLike["error"];
  onChoose: (choice: "all" | WorkProtocol) => void;
}) {
  const tc = computersT();
  const current = takesChoice(computer.takes);
  return (
    <FixAnchor id={TAKES_ANCHOR}>
      <div className="mt-2 flex flex-col gap-2 border-t border-foreground/[0.05] pt-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <p className="text-[12px] font-medium text-foreground">
              {tc("takes.title")}
            </p>
            <p className="text-[12.5px] text-foreground/75">
              {takesLine(computer)}
            </p>
          </div>
          <Dropdown>
            <DropdownTrigger>
              <Button size="sm" radius="md" variant="flat" isLoading={pending}>
                {tc("takes.change")}
              </Button>
            </DropdownTrigger>
            <DropdownMenu
              aria-label={tc("takes.title")}
              selectionMode="single"
              selectedKeys={new Set([current])}
              items={takesChoices()}
              // At HeroUI 2.8.10 (@react-aria/menu 3.21) a press calls
              // onAction in single selection mode too (useMenuItem's
              // performAction runs on every click).
              onAction={(key) => {
                const choice = takesChoices().find(
                  (x) => x.key === String(key)
                );
                if (choice && choice.key !== current) onChoose(choice.key);
              }}
            >
              {(choice) => (
                <DropdownItem key={choice.key}>{choice.label}</DropdownItem>
              )}
            </DropdownMenu>
          </Dropdown>
        </div>
        {error ? (
          <WriteRefusal
            title={tc("takes.failed")}
            detail={writeRefusalDetail(error)}
          />
        ) : (
          proposalId && (
            <ReviewWaiting
              line={tc("takes.proposed")}
              proposalId={proposalId}
            />
          )
        )}
      </div>
    </FixAnchor>
  );
}
