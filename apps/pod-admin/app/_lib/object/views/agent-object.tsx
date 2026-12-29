"use client";

/**
 * One agent, the one body (`AgentObject`), drawn in two frames: its console
 * page `/agents/:id` (`agentHref`), which a row on Agents opens and where
 * `/open/agent/:id` sends a pod admin, and the `/open/agent/:id` receiver card
 * a member lands on from a link (it was a drawer until 2026-10-30).
 *
 * Its header says WHO (founder, 10–11 Dec 2026): who it works for, its role
 * (a door to Permissions), its state (a word only for an exception) and
 * Pause / Resume. Its body is four tabs (`agent-tabs.tsx`): Runs on · Knows ·
 * May do · Activity. What gets a can't-start agent working leads, above the
 * tabs (what drives it).
 *
 *   • Facts — the roster row (`agentUsers.list`, floored to the viewer: an
 *     agent in a space the viewer cannot see is not on it).
 *   • Scorecard — `diagnose.agent`, readable by the agent's OWNER or a pod
 *     admin (the pod's agent read floor). Anyone else is told who can read it
 *     rather than shown an empty card.
 *   • Governance — `agentUsers.governance`: the one sentence every surface
 *     shows, plus the per-space ask-first overrides the viewer can see; its
 *     creator or a pod admin sets it pod-wide here (`agentUsers.setPosture`:
 *     the choices of `AGENT_WRITE_MODE_CHOICES`, drawn by `WriteModeChoice`).
 *   • Paused — `agentUsers.setPaused` (its owner or a pod admin, the pod's
 *     gate served as `viewerCanDisconnect`): a paused agent takes no work and
 *     is refused when named; its keys keep working. The desktop's agent page
 *     offers the same switch.
 *   • Disconnect — `agentUsers.disconnect` revokes every live and pending key
 *     (offered when the pod says the viewer may: `viewerCanDisconnect`); the
 *     agent stays listed and `synap init` reconnects it.
 *   • Remove — `agentUsers.removeByUserId(creatorId)` deletes EVERY agent that
 *     person created (it is keyed on the creator, not on one agent), so the
 *     confirm names each one the viewer can see. Pod admins only.
 *
 * On the web page an agent the roster does not list (a pod admin reading a
 * member's agent in a space the admin is not in) still has its scorecard: the
 * page then names it from the scorecard and says the rest is not visible.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  addToast,
} from "@heroui/react";
import { ChevronRight, MoreHorizontal, Pause, Play } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  agentPostureOfWriteMode,
  resolveAgentReachMark,
} from "@synap-core/types/agents";
import {
  resolveActionLabel,
  resolveStatusLabel,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { useSetAgentPosture } from "../../presence/use-sensitive-actions";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { formatRelative } from "../../../../lib/format";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import { navHref } from "../../../../lib/console-nav";
import { keysOfHolderHref } from "../../../(admin)/keys/_lib/key-model";
import {
  currentWriteMode,
  decidingComputer,
  mayChangeWrites,
  writeModeLabel,
  writeModeLines,
} from "../../../../lib/agent-writes/agent-writes";
import { computerHref } from "../../../../lib/console-nav";
import { WriteModeChoice } from "../../write-mode-choice";
import { AgentApprovals, agentExceptionsHref } from "./agent-approvals";
import { AgentJob } from "./agent-job";
import { AgentMove } from "./agent-move";
import { AgentLiveRuns } from "./agent-live-runs";
import { RunMark } from "./session-run";
import { MOVE_ANCHOR } from "../agent-runs";
import { focusAnchor } from "../fix-anchor";
import { CommandLine } from "../../command-line";
import { WriteRefusal, writeRefusalDetail } from "../../receipt/write-refusal";
import { SynapAiAccess } from "../../access/synap-ai-access";
import { AgentAccess } from "../../access/agent-access";
import { objectViewsT } from "./copy";
import {
  AGENT_PAUSE_NOTE,
  agentListMark,
  agentOwnerOf,
  agentReviewHref,
  agentRunsOnOf,
  agentsByCreator,
  buildAgentRoster,
  yourAiMark,
  hostComputerHref,
  isAgentPaused,
  keyCountsLine,
  originLine,
  reachErrorSentence,
  viaSynapAccount,
  agentWakeSource,
  agentWakeView,
  type AgentRowView,
  type AgentWakeView,
} from "../../../(admin)/agents/_lib/agent-roster";
import {
  AgentStateMark,
  OwnerFace,
  type AgentOwnerFace,
} from "../../../(admin)/agents/_lib/agent-list-row";
import {
  AgentRoleChip,
  AgentRoleLead,
  useAgentRoles,
} from "../../../(admin)/agents/_lib/agent-role-chip";
import { agentRoleFace } from "../../../(admin)/agents/_lib/agent-role";
import {
  en as agentsEn,
  fr as agentsFr,
} from "../../../(admin)/agents/_lib/copy";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  AgentKnowsTab,
  ManagedModelLine,
  RunsOnChoice,
  SynapAiConnect,
  TabDoor,
} from "./agent-tabs";
import { FactsGrid, type Fact } from "../facts-grid";
import { ResourceRowError } from "../../../(admin)/components/resource-row";
import { useConsoleRole } from "../../../(admin)/components/side-nav-role";
import { AgentMark } from "../provenance-chips";
import { couldNotLoad, loadFailure, notFound } from "../load-failure";
import { useReauthOnUnauthorized } from "../use-reauth";
import type { ObjectFrame } from "./object-frame";
import { personError } from "../../person-error";
import { SectionTitle } from "../../../(admin)/components/section-title";
import { OpensMarketplace } from "../../../(admin)/marketplace/_lib/marketplace-link";
import { getQueryKey } from "@trpc/react-query";

const AGENTS_CATALOGS = { en: agentsEn, fr: agentsFr };

/**
 * What a person is called here. One who set no name reads as their address to
 * a pod admin only; anyone else reads "Member".
 */
function memberWord(
  m: { name: string | null; email: string },
  viewerIsAdmin: boolean
): string {
  return m.name?.trim() || (viewerIsAdmin ? m.email : "Member");
}

/** Names a person by id: "You", their name from the pod's members, or null. */
export type OwnerName = (userId: string | null | undefined) => string | null;

/**
 * The viewer's id and the readers both agent frames use: `ownerName` names a
 * person for a sentence ("You" for the viewer); `personName` is always their
 * name, what an avatar's initials are read from (never "You": "YO").
 */
export function useAgentPeople(): {
  viewerId: string | null;
  ownerName: OwnerName;
  personName: OwnerName;
} {
  const me = trpc.users.me.useQuery(undefined, { staleTime: 300_000 });
  const members = trpc.workspaces.listPodMembers.useQuery(undefined, {
    staleTime: 60_000,
  });
  const viewerId = me.data?.id ?? null;
  const viewerIsAdmin = useConsoleRole() === "admin";
  return useMemo(() => {
    const byId = new Map(
      (members.data ?? []).map((m) => [m.id, memberWord(m, viewerIsAdmin)])
    );
    const personName = (userId: string | null | undefined): string | null =>
      userId ? (byId.get(userId) ?? null) : null;
    const ownerName = (userId: string | null | undefined): string | null => {
      if (!userId) return null;
      if (userId === viewerId) return "You";
      return byId.get(userId) ?? null;
    };
    return { viewerId, ownerName, personName };
  }, [members.data, viewerId, viewerIsAdmin]);
}

/** A titled block of the agent body. */
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <SectionTitle title={title} />
      {children}
    </section>
  );
}

// ─── Facts ──────────────────────────────────────────────────────────

const FACT_LINK =
  "rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40";

export function agentFacts(...args: Parameters<typeof agentFactParts>): Fact[] {
  const parts = agentFactParts(...args);
  return [...parts.main, ...parts.details];
}

/**
 * An agent's facts, in two parts (founder, 10–11 Dec 2026): `main`, what the
 * Runs on tab's face says (its computer once, whether it can start, what
 * acts for you); `details`, the machine detail one step away (where it came
 * from, its keys, the last machine it was seen on).
 */
export function agentFactParts(
  view: AgentRowView,
  ownerName: OwnerName,
  /** The Keys list narrowed to this agent, for a viewer who may open Keys. */
  keysHref: string | null = null,
  /** Where its owner opens, for a frame that has a page for people. */
  ownerHref?: (userId: string) => string,
  /** Its template and whether it can start (`agentUsers.roster`). */
  wake: AgentWakeView = { kind: "unknown" },
  /** The page's header already says who it works for. */
  ownerInHeader = false,
  /** Reads a failed fact again: `reach` the list, `wake` the roster. */
  retry: { reach?: () => void; wake?: () => void } = {}
): { main: Fact[]; details: Fact[] } {
  const t = objectViewsT();
  const row = view.row;
  const reach = resolveAgentReachMark(row);
  const origin = originLine(row.origin, row.hostSeat);
  const owner = ownerName(row.createdByUserId);
  const computerHref = hostComputerHref(row);
  const main: Fact[] = [
    // Who it answers to is the header's "Works for" on its page; a frame
    // with no header line (`AgentFactsSection`) still lists it here.
    ...(owner && !ownerInHeader
      ? [
          {
            label: "Answers to",
            value:
              ownerHref && row.createdByUserId ? (
                <Link
                  href={ownerHref(row.createdByUserId)}
                  className={FACT_LINK}
                >
                  {owner}
                </Link>
              ) : (
                owner
              ),
          },
        ]
      : []),
    // The computer it runs on is the object, said once.
    ...(row.hostComputer && computerHref
      ? [
          {
            label: t("agent.runsOn.computer"),
            value: (
              <Link href={computerHref} className={FACT_LINK}>
                {row.hostComputer.name}
              </Link>
            ),
          },
        ]
      : []),
    ...(reach
      ? [
          {
            label: "Reach",
            value: reach.error ? (
              <ResourceRowError
                compact
                message={`${reach.label} — ${reachErrorSentence(reach.error.code)}`}
                onRetry={retry.reach}
              />
            ) : (
              reach.label
            ),
          },
        ]
      : []),
    ...(row.operatedByViewer
      ? [{ label: "Acts for", value: "You — it can see and pick up your work" }]
      : []),
    ...wakeFacts(wake, retry.wake),
  ];
  const details: Fact[] = [
    ...(origin ? [{ label: "Came from", value: origin }] : []),
    // The key's host label: only for an agent that is on no computer.
    ...(!(row.hostComputer && computerHref) && view.mark.host
      ? [{ label: "Last machine", value: view.mark.host, mono: true }]
      : []),
    {
      label: "Keys",
      value: keysHref ? (
        <Link href={keysHref} className={FACT_LINK}>
          {keyCountsLine(row)}
        </Link>
      ) : (
        keyCountsLine(row)
      ),
    },
  ];
  return { main, details };
}

/**
 * Its template, and whether the pod can get it working, as one word. When it
 * can't, why and the fix are not a fact: they lead the page (the header's
 * mark, `AgentCantStartMark`, and the first section, `AgentStartFix`).
 */
function wakeFacts(wake: AgentWakeView, onRetry?: () => void): Fact[] {
  const t = objectViewsT();
  if (wake.kind === "unknown") return [];
  if (wake.kind === "unavailable")
    return [
      {
        label: t("agent.start.label"),
        value: (
          <ResourceRowError
            compact
            message={t("agent.start.failed")}
            onRetry={onRetry}
          />
        ),
      },
    ];
  return [
    // The pod's own agents need no template: name one only when there is.
    ...(wake.template ? [{ label: "Template", value: wake.template }] : []),
    { label: t("agent.start.label"), value: wake.state },
  ];
}

/**
 * "● Can’t start · No computer": the header's mark when the pod cannot get
 * this agent working, beside its one-sentence summary. Nothing otherwise.
 */
function AgentCantStartMark({ wake }: { wake: AgentWakeView }) {
  if (wake.kind !== "known" || !wake.cantWake) return null;
  return (
    <span className="mr-2 inline-flex" data-agent="cant-start">
      <RunMark
        tone="warning"
        label={wake.why ? `${wake.state} · ${wake.why}` : wake.state}
      />
    </span>
  );
}

/**
 * What gets a can't-start agent working, first on its page (what drives
 * it): the fix in one sentence, the command its computer runs (for that
 * computer's OS, with its one Copy), and the page the fix names. Omitted
 * when it can start, or when the pod names no fix.
 */
function AgentStartFix({
  wake,
  filled,
  agentUserId,
  agentName,
  mayResume,
  mayMove,
}: {
  wake: AgentWakeView;
  /** The page's one filled button, when its header has no primary. */
  filled: boolean;
  agentUserId: string;
  agentName: string;
  /** The viewer may pause or resume it (its owner or a pod admin). */
  mayResume: boolean;
  /** This page draws its "Computer" section (where it is moved onto one). */
  mayMove: boolean;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const resume = trpc.agentUsers.setPaused.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.agentUsers.list.invalidate(),
        utils.agentUsers.roster.invalidate(),
      ]);
    },
    onError: (err) => {
      redirectToLoginIfUnauthorized(err);
    },
  });
  if (wake.kind !== "known" || !wake.cantWake || !wake.fix) return null;
  const style = {
    size: "sm" as const,
    radius: "md" as const,
    color: filled ? ("primary" as const) : ("default" as const),
    variant: filled ? ("solid" as const) : ("flat" as const),
    className: "self-start",
  };
  // The act that fixes it, here: resume it in place; put the reader on its
  // Computer section; else the page the fix names. None the viewer can't do.
  let act: ReactNode = null;
  if (wake.reason === "paused") {
    act = mayResume ? (
      <Button
        {...style}
        isLoading={resume.isPending}
        onPress={() => resume.mutate({ agentUserId, paused: false })}
      >
        {t("run.resume", { agent: agentName })}
      </Button>
    ) : null;
  } else if (wake.reason === "no_computer") {
    act = mayMove ? (
      <Button {...style} onPress={() => focusAnchor(MOVE_ANCHOR)}>
        {t("run.door.move")}
      </Button>
    ) : null;
  } else if (wake.fixHref) {
    const door = (
      <Button as={Link} href={wake.fixHref} {...style}>
        {wake.fixKind === "marketplace"
          ? t("run.door.marketplace")
          : t("run.door.computer")}
      </Button>
    );
    // The catalog opens over the page, never a trip to the Marketplace.
    act =
      wake.fixKind === "marketplace" ? (
        <OpensMarketplace
          request={() => ({
            filter: { kind: "agent" },
            invalidate: [getQueryKey(trpc.agentUsers.roster)],
          })}
        >
          {door}
        </OpensMarketplace>
      ) : (
        door
      );
  }
  return (
    <Section title={t("agent.start.title")}>
      <p className="type-meta text-foreground/75">{wake.fix}</p>
      {wake.setup && (
        <>
          <CommandLine command={wake.setup.command} />
          {wake.setup.note && (
            <p className="type-meta text-foreground/65">{wake.setup.note}</p>
          )}
          {wake.setup.noteCommand && (
            <CommandLine command={wake.setup.noteCommand} />
          )}
        </>
      )}
      {resume.error && (
        <WriteRefusal
          focus
          title={t("run.resumeFailed", { agent: agentName })}
          detail={writeRefusalDetail(resume.error)}
        />
      )}
      {act}
    </Section>
  );
}

/** The facts as a drawer section. */
export function AgentFactsSection({
  view,
  ownerName,
}: {
  view: AgentRowView;
  ownerName: OwnerName;
}) {
  return (
    <Section title="About">
      <FactsGrid facts={agentFacts(view, ownerName)} columns={2} />
    </Section>
  );
}

// ─── Scorecard ──────────────────────────────────────────────────────

function percent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

/**
 * The agent's scorecard. `readable` is the pod's read floor as the viewer
 * meets it (owner or pod admin): only then is it asked for.
 */
export function AgentScorecard({
  agentId,
  readable,
  ownerId,
  ownerName,
}: {
  agentId: string;
  readable: boolean;
  ownerId: string | null | undefined;
  ownerName: OwnerName;
}) {
  const t = objectViewsT();
  const card = trpc.diagnose.agent.useQuery(
    { agentId },
    { enabled: readable, staleTime: 60_000 }
  );

  if (!readable) {
    const owner = ownerName(ownerId);
    return (
      <Section title={t("scorecard.title")}>
        <p className="type-meta text-foreground/65">
          {owner
            ? `Only the agent's owner (${owner}) or a pod admin can see its scorecard.`
            : "Only the agent's owner or a pod admin can see its scorecard."}
        </p>
      </Section>
    );
  }

  if (card.isLoading) {
    return (
      <Section title={t("scorecard.title")}>
        <div className="h-16 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
      </Section>
    );
  }
  if (card.isError || !card.data || "error" in card.data) {
    return (
      <Section title={t("scorecard.title")}>
        <ResourceRowError
          message={t("scorecard.failed")}
          onRetry={() => void card.refetch()}
        />
      </Section>
    );
  }

  const s = card.data;
  if (s.counts.total === 0) {
    return (
      <Section title={t("scorecard.title")}>
        <p className="type-meta text-foreground/65">
          It has not proposed a change you can see yet.
        </p>
      </Section>
    );
  }
  return (
    <Section title={t("scorecard.title")}>
      <p className="type-meta text-foreground">
        {percent(s.rates.approveRate)} of its last {s.counts.total} changes were
        approved, {percent(s.rates.rejectRate)} refused.
      </p>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Stat label={t("scorecard.approved")} value={s.counts.approved} />
        <Stat label={t("scorecard.refused")} value={s.counts.rejected} />
        <Stat label={t("scorecard.waiting")} value={s.counts.pending} />
        <Stat label={t("scorecard.edited")} value={s.counts.revised} />
      </dl>
      {s.rejectionReasons.length > 0 && (
        <p className="type-meta text-foreground/65">
          Most refused for:{" "}
          {s.rejectionReasons
            .slice(0, 3)
            .map((r) => `${r.reason} (${r.count})`)
            .join(", ")}
        </p>
      )}
      <p
        className={`type-meta ${s.dailyCap.atOrOverCap ? "text-status-stale" : "text-foreground/65"}`}
      >
        {s.dailyCap.pendingCount} of {s.dailyCap.cap} proposals waiting today
        {s.dailyCap.atOrOverCap ? " — at its daily cap." : "."}
      </p>
    </Section>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="rounded-lg bg-foreground/[0.04] px-3 py-2">
      <dt className="type-label text-foreground/65">{label}</dt>
      <dd className="tabular type-body font-medium text-foreground">
        {value.toLocaleString()}
      </dd>
    </div>
  );
}

// ─── Governance ─────────────────────────────────────────────────────

/**
 * May do's exceptions (UX review r2, 14 Dec 2026): READ here; the rules'
 * home is Permissions › Exceptions, its one door, filtered to this agent.
 * Rows are where (or what) and the shared verdict (`AgentApprovals`).
 *
 * Its posture (how its writes land) is different: it is the agent's OWN
 * default, so its one home IS this page (lead decision, 14 Dec 2026), and
 * Exceptions' posture rows link back here (`approvals-model`: way back
 * "agent"). Its Everywhere row carries THE posture choice's one quiet Change
 * (`agentUsers.setPosture`, in a dialog), for the person who connected it or
 * a pod admin (`mayChange`, the server's own gate). This is its home, not a
 * stopgap: keep it.
 */
export function AgentGovernance({
  agentUserId,
  mayChange,
  viewerIsPodAdmin,
}: {
  agentUserId: string;
  mayChange: boolean;
  /** Offers the door into the console. */
  viewerIsPodAdmin: boolean;
}) {
  const t = objectViewsT();
  const [choosing, setChoosing] = useState(false);
  return (
    <section className="flex flex-col gap-2" data-agent-exceptions="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="type-meta font-medium text-foreground">
          {t("agent.approvals.title")}
        </h3>
        {viewerIsPodAdmin && (
          <TabDoor
            href={agentExceptionsHref(agentUserId)}
            label={t("agent.exceptions.door")}
          />
        )}
      </div>
      <AgentApprovals
        agentUserId={agentUserId}
        readOnly={!viewerIsPodAdmin}
        onChangeWrites={mayChange ? () => setChoosing(true) : undefined}
      />
      {choosing ? (
        <Modal isOpen onOpenChange={(o) => !o && setChoosing(false)} size="lg">
          <ModalContent>
            <ModalHeader>{t("agent.writes.title")}</ModalHeader>
            <ModalBody className="pb-6">
              <AgentWritesChoice agentUserId={agentUserId} />
            </ModalBody>
          </ModalContent>
        </Modal>
      ) : null}
    </section>
  );
}

/** THE posture choice (`agentUsers.setPosture`), in May do's Change dialog. */
function AgentWritesChoice({ agentUserId }: { agentUserId: string }) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const gov = trpc.agentUsers.governance.useQuery(
    { agentUserId },
    { staleTime: 60_000, retry: false }
  );
  // With the proof of presence (W3 slice 3): a sensitive action.
  const setPosture = useSetAgentPosture({
    onSuccess: (res) => {
      void utils.agentUsers.governance.invalidate({ agentUserId });
      addToast({
        title: t("agent.writes.saved", {
          mode: writeModeLabel(res.posture),
        }),
        color: "success",
      });
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: t("agent.writes.failed"),
        description: t("agent.writes.failedHint"),
        color: "danger",
      });
    },
  });
  if (gov.isLoading)
    return (
      <div className="h-10 rounded-lg bg-foreground/[0.04] shimmer-pulse" />
    );
  if (gov.isError || !gov.data)
    return (
      <ResourceRowError
        message={t("agent.writes.loadFailed")}
        onRetry={() => void gov.refetch()}
      />
    );
  return (
    <div className="flex flex-col gap-2">
      <WriteModeChoice
        label={t("agent.writes.title")}
        // The pick shows while the pod saves it; a refused one falls back.
        value={
          setPosture.isPending && setPosture.variables
            ? (setPosture.variables.posture ?? "pod-default")
            : currentWriteMode(gov.data)
        }
        isDisabled={setPosture.isPending}
        lines={writeModeLines(gov.data)}
        onChange={(mode) =>
          setPosture.mutate({
            agentUserId,
            posture: agentPostureOfWriteMode(mode),
          })
        }
      />
      <ComputerDecidesLine read={gov.data} />
      {gov.data.postures.spaces.length > 0 && (
        <p className="type-meta text-foreground/65">
          {t("agent.writes.spacesNote")}
        </p>
      )}
    </div>
  );
}

/**
 * When the computer it runs on is STRICTER than its own choice, its writes
 * follow the computer (the host step): one sentence, and the computer as a
 * door to its page. Nothing otherwise.
 */
function ComputerDecidesLine({
  read,
}: {
  read: Parameters<typeof decidingComputer>[0];
}) {
  const t = objectViewsT();
  const computer = decidingComputer(read);
  if (!computer) return null;
  return (
    <p className="type-meta text-foreground">
      {t("agent.writes.computerDecides", {
        mode: writeModeLabel(computer.mode),
      })}{" "}
      <Link
        href={computerHref(computer.id)}
        className="font-medium text-primary underline-offset-2 hover:underline"
      >
        {computer.name}
      </Link>
    </p>
  );
}

// ─── Details ────────────────────────────────────────────────────────

/**
 * The Runs on tab's "Details": the machine detail a person rarely needs
 * (founder, 10–11 Dec 2026: no keys, OS user or duty on the tab's face).
 * Closed, and open when the address asks for its Duty section (`#job`).
 */
function AgentDetails({ facts, job }: { facts: Fact[]; job: ReactNode }) {
  const t = objectViewsT();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (window.location.hash === "#job") setOpen(true);
  }, []);
  if (facts.length === 0 && !job) return null;
  return (
    <details
      open={open || undefined}
      onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}
      className="group flex flex-col"
      data-agent-details=""
    >
      <summary className="inline-flex min-h-6 cursor-pointer list-none items-center gap-1 self-start rounded-sm type-meta text-foreground/65 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
        <ChevronRight
          aria-hidden
          className="h-3.5 w-3.5 transition-transform group-open:rotate-90"
        />
        {t("agent.details")}
      </summary>
      <div className="flex flex-col gap-5 pt-3">
        {facts.length > 0 && <FactsGrid facts={facts} columns={2} />}
        {job}
      </div>
    </details>
  );
}

// ─── Actions ────────────────────────────────────────────────────────

/**
 * The header's ⋯ menu (founder, 10–11 Dec 2026: Disconnect is never a red
 * bar on the page): Disconnect when the pod says the viewer may, and Remove
 * for a pod admin. Each opens its confirm, which names what it cuts. Nothing
 * to offer: no menu.
 */
export function AgentMoreMenu({
  view,
  roster,
  viewerId,
  viewerIsPodAdmin,
  ownerName,
  agentName,
  onRemoved,
}: {
  view: AgentRowView;
  roster: readonly AgentRowView[];
  viewerId: string | null;
  /** Remove is pod-admin only (`removeByUserId`); offered to admins only. */
  viewerIsPodAdmin: boolean;
  ownerName: OwnerName;
  /** The name the page's title gives it. */
  agentName: string;
  onRemoved: () => void;
}) {
  const t = objectViewsT();
  const utils = trpc.useUtils();
  const row = view.row;
  const [confirm, setConfirm] = useState<null | "disconnect" | "remove">(null);

  const disconnect = trpc.agentUsers.disconnect.useMutation({
    onSuccess: (res) => {
      void utils.agentUsers.list.invalidate();
      void utils.apiKeys.adminListAll.invalidate();
      addToast({
        title: "Agent disconnected",
        description: `${res.revokedCount} key${res.revokedCount === 1 ? "" : "s"} revoked.`,
        color: "default",
      });
      setConfirm(null);
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Disconnect failed",
        description: personError(err),
        color: "danger",
      });
    },
  });

  const remove = trpc.agentUsers.removeByUserId.useMutation({
    onSuccess: (res) => {
      void utils.agentUsers.list.invalidate();
      void utils.diagnose.agents.invalidate();
      void utils.apiKeys.adminListAll.invalidate();
      addToast({
        title: res.removedCount === 1 ? "Agent removed" : "Agents removed",
        description: `Removed ${res.removedCount} agent${res.removedCount === 1 ? "" : "s"} and revoked ${res.revokedKeyCount} key${res.revokedKeyCount === 1 ? "" : "s"}.`,
        color: "default",
      });
      setConfirm(null);
      onRemoved();
    },
    onError: (err) => {
      if (redirectToLoginIfUnauthorized(err)) return;
      addToast({
        title: "Remove failed",
        description: personError(err),
        color: "danger",
      });
    },
  });

  const creatorId = row.createdByUserId ?? null;
  // The pod refuses removing your own agents through this admin door.
  const canRemove = viewerIsPodAdmin && !!creatorId && creatorId !== viewerId;
  const siblings = creatorId
    ? agentsByCreator(
        roster.map((v) => v.row),
        creatorId
      )
    : [];
  const creator = ownerName(creatorId) ?? "this person";
  const live = row.activeKeys ?? 0;
  const pending = row.pendingKeys ?? 0;

  if (!view.mark.canDisconnect && !canRemove) return null;

  const items = [
    ...(view.mark.canDisconnect
      ? [
          <DropdownItem key="disconnect" className="text-danger" color="danger">
            {t("agent.more.disconnect")}
          </DropdownItem>,
        ]
      : []),
    ...(canRemove
      ? [
          <DropdownItem key="remove" className="text-danger" color="danger">
            {siblings.length > 1
              ? t("agent.more.removeAll", { n: siblings.length, creator })
              : t("agent.more.remove")}
          </DropdownItem>,
        ]
      : []),
  ];

  return (
    <>
      <Dropdown placement="bottom-end">
        <DropdownTrigger>
          <Button
            size="sm"
            radius="md"
            variant="light"
            isIconOnly
            aria-label={t("agent.more", { agent: agentName })}
            data-agent-more=""
          >
            <MoreHorizontal aria-hidden className="h-4 w-4" />
          </Button>
        </DropdownTrigger>
        <DropdownMenu
          aria-label={t("agent.more", { agent: agentName })}
          onAction={(key) =>
            setConfirm(key === "remove" ? "remove" : "disconnect")
          }
        >
          {items}
        </DropdownMenu>
      </Dropdown>

      <ConfirmModal
        isOpen={confirm === "disconnect"}
        onClose={() => setConfirm(null)}
        onConfirm={() => disconnect.mutate({ agentUserId: row.id })}
        title={`Disconnect ${row.name ?? "this agent"}?`}
        consequence={
          <>
            <p>
              Revokes every key it holds ({live} live
              {pending > 0 ? `, ${pending} waiting` : ""}). It stops reaching
              the pod immediately.
            </p>
            {viaSynapAccount(row) ? (
              <p className="mt-2">
                It reaches the pod through your Synap account: its key is cut
                here, and the AI client stops reaching this pod. The agent stays
                listed with its history and governance. Connecting the client to
                your Synap account again gives it a fresh key.
              </p>
            ) : (
              <p className="mt-2">
                The agent stays listed with its history and governance. Running{" "}
                <code>synap init</code> on its computer again connects it with a
                fresh key.
              </p>
            )}
          </>
        }
        confirmLabel="Disconnect"
        isPending={disconnect.isPending}
      />

      <ConfirmModal
        isOpen={confirm === "remove"}
        onClose={() => setConfirm(null)}
        onConfirm={() => {
          if (creatorId) remove.mutate({ userId: creatorId });
        }}
        title={
          siblings.length > 1
            ? `Remove every agent ${creator} created?`
            : `Remove ${row.name ?? "this agent"}?`
        }
        consequence={
          <>
            <p>
              This removes agents by who created them, not one at a time: every
              agent {creator} created goes, its keys are revoked and its space
              memberships dropped. It cannot be undone.
            </p>
            <p className="mt-2">
              {siblings.length > 1 ? "Including: " : "That is: "}
              {siblings.map((s) => s.name ?? s.id).join(", ")}
              {". "}
              Agents in spaces you cannot see are removed too, and so are the
              computers {creator} connected (listed under Computers).
            </p>
            <p className="mt-2">
              Data these agents already wrote stays on the pod — this removes
              the identities, not their work.
            </p>
          </>
        }
        confirmLabel={siblings.length > 1 ? "Remove all" : "Remove agent"}
        isPending={remove.isPending}
      />
    </>
  );
}

// ─── The object page ────────────────────────────────────────────────

/**
 * The agent as an object page: its console page `/agents/:id` and the
 * `/open/agent/:id` receiver card draw this same body.
 */
export function AgentObject({
  id,
  frame,
  viewerIsPodAdmin,
  onRemoved,
  ownerHref,
}: {
  id: string;
  frame: ObjectFrame;
  viewerIsPodAdmin: boolean;
  /** After its creator's agents were removed (the page no longer applies). */
  onRemoved: () => void;
  /** Where its owner opens; the console passes its Members row. */
  ownerHref?: (userId: string) => string;
}) {
  const list = trpc.agentUsers.list.useQuery({}, { staleTime: 30_000 });
  const rosterRead = trpc.agentUsers.roster.useQuery(undefined, {
    staleTime: 30_000,
  });
  const { viewerId, ownerName, personName } = useAgentPeople();
  const ta = useT(AGENTS_CATALOGS);
  // The roles its access is matched against (Permissions' list, lane W3).
  const roles = useAgentRoles();
  // Pause / Resume, in the header (`agentUsers.setPaused`: its owner or a pod
  // admin, the pod's gate served as `viewerCanDisconnect`). A refusal stays
  // on the page (`WriteRefusal`), never a toast that folds.
  const utils = trpc.useUtils();
  const pause = trpc.agentUsers.setPaused.useMutation({
    onSuccess: async (res) => {
      addToast({
        title: res.pausedAt
          ? resolveStatusLabel("paused")
          : resolveActionLabel("resume", "past"),
        description: res.pausedAt ? AGENT_PAUSE_NOTE : undefined,
        color: "default",
      });
      await Promise.all([
        utils.agentUsers.list.invalidate(),
        utils.agentUsers.roster.invalidate(),
        utils.synapAi.status.invalidate(),
      ]);
    },
    onError: (err) => {
      redirectToLoginIfUnauthorized(err);
    },
  });
  const roster = useMemo(
    () =>
      buildAgentRoster(list.data ?? [], [], viewerId, (iso) =>
        formatRelative(iso)
      ),
    [list.data, viewerId]
  );
  const view = roster.find((v) => v.row.id === id) ?? null;
  // Its computer's OS, so the command that lets it start agents is the one
  // for that OS: read from the viewer's own computers, and only when the
  // pod says nothing on its computer starts agents (`no_waker`).
  const hostId = view?.row.hostComputer?.id ?? null;
  const wakeRow = rosterRead.data?.agents.find((a) => a.agentUserId === id);
  const computers = trpc.machines.list.useQuery(undefined, {
    enabled: !!hostId && wakeRow?.wake.why === "no_waker",
    staleTime: 60_000,
    retry: false,
  });
  const hostPlatform =
    computers.data?.find((m) => m.id === hostId)?.platform ?? null;
  // The viewer's own Synap AI (their personal agent): what it may do is ONE
  // grant, its pod-held key's (decision 9bd40dfc), so its page reads and
  // edits that key, never the agent's limits (`SynapAiAccess`). The same read
  // Intelligence › Your AI and the chat gate use (`synapAi.status`).
  const synapAiRead = trpc.synapAi.status.useQuery(undefined, {
    staleTime: 30_000,
  });
  const synapAi =
    synapAiRead.data?.agentUserId === id ? synapAiRead.data : null;
  // Every area on the shared scale, then what it may never do; on May do
  // the card is its role's (`lead`), with Change on it: the role said once.
  const accessSection = (role?: { title: string; lead: ReactNode }) =>
    synapAi ? (
      <SynapAiAccess
        keyId={synapAi.keyId}
        title={role?.title}
        lead={role?.lead}
        everyArea
      />
    ) : (
      // Every other AI: the same chooser, saved as its one limit (its keys).
      <AgentAccess
        agentUserId={id}
        title={role?.title}
        lead={role?.lead}
        everyArea
      />
    );
  // Off the roster, the scorecard is the one read that can still name it —
  // and only for those the pod lets read it.
  const card = trpc.diagnose.agent.useQuery(
    { agentId: id },
    { enabled: list.isSuccess && !view, retry: false }
  );
  useReauthOnUnauthorized(list.error, card.error);

  if (list.isLoading || (!view && card.isLoading)) {
    return frame.loading("Loading agent…");
  }
  const listFail = loadFailure(list.error, "Agent");
  if (listFail) return frame.failure({ kind: "agent", id, failure: listFail });

  if (!view) {
    const scorecard = card.data && !("error" in card.data) ? card.data : null;
    if (!scorecard) {
      return frame.failure({
        kind: "agent",
        id,
        failure:
          loadFailure(card.error, "Agent") ??
          (card.data ? notFound("Agent") : couldNotLoad("Agent")),
      });
    }
    const title = scorecard.agentName ?? "Agent";
    return frame.object({
      header: {
        kind: "agent",
        title,
        summary:
          "It works in spaces you are not in, so only its scorecard and governance show here.",
        breadcrumb: frame.breadcrumb?.(title),
      },
      children: (
        <div className="flex flex-col gap-5">
          <AgentScorecard
            agentId={id}
            readable
            ownerId={null}
            ownerName={ownerName}
          />
          {/* What it can do (Access P1, 2A): the pod reads it for its
              owner or a pod admin, and says who may change it. */}
          {accessSection()}
          {/* Off the roster its creator is unknown here: the control is
              offered to a pod admin only (the server decides either way). */}
          <AgentGovernance
            agentUserId={id}
            mayChange={viewerIsPodAdmin}
            viewerIsPodAdmin={viewerIsPodAdmin}
          />
        </div>
      ),
      advanced: { ids: [{ label: "Agent id", value: id }] },
    });
  }

  const row = view.row;
  const tv = objectViewsT();
  const wake = agentWakeView(row, agentWakeSource(rosterRead), hostPlatform);
  const runsOn = agentRunsOnOf(row, agentWakeSource(rosterRead));
  // Its "Computer" section (moving it onto one): its owner or a pod admin;
  // never the pod's own agent, nor one reached through the Synap account
  // (it runs on no computer by design).
  const mayMove =
    view.mark.kind !== "builtIn" &&
    !synapAi &&
    !viaSynapAccount(row) &&
    (view.ownedByViewer || viewerIsPodAdmin);
  // A person's Synap AI is named by what it is, never by its generated
  // address: the viewer's own "Synap AI", another person's "<name>’s".
  const otherOwner = row.isPersonalAgent
    ? ownerName(row.createdByUserId)
    : null;
  const title = synapAi
    ? tv("agent.synapAi.title")
    : row.isPersonalAgent && otherOwner
      ? ta("synapAi.of", { owner: otherOwner })
      : (row.name ?? row.email ?? "Agent");
  // The state marks the exception (polish rule 1): its word in the header's
  // pill only for Needs your OK, Paused, Not connected; a healthy agent's dot
  // and time sit in the "who" line.
  const mark = synapAi ? yourAiMark(synapAi) : agentListMark(view);
  const paused = synapAi ? synapAi.paused : isAgentPaused(row);
  const mayPause =
    row.viewerCanDisconnect === true && row.pausedAt !== undefined;
  const pauseButton = mayPause ? (
    <Button
      size="sm"
      radius="md"
      variant={paused ? "solid" : "flat"}
      color={paused && !view.needsReview ? "primary" : "default"}
      startContent={
        paused ? (
          <Play aria-hidden className="h-3.5 w-3.5" />
        ) : (
          <Pause aria-hidden className="h-3.5 w-3.5" />
        )
      }
      isLoading={pause.isPending}
      onPress={() => pause.mutate({ agentUserId: row.id, paused: !paused })}
    >
      {resolveActionLabel(paused ? "resume" : "pause", "imperative")}
    </Button>
  ) : null;
  const owner = agentOwnerOf(row);
  // The avatar reads the person's NAME (their initials); "You" is only the
  // word written beside it.
  const ownerFace: AgentOwnerFace =
    owner?.kind === "pod"
      ? { kind: "pod" }
      : owner
        ? (() => {
            const name = personName(owner.id);
            return name
              ? {
                  kind: "person" as const,
                  name,
                  label: ownerName(owner.id) ?? name,
                  href: ownerHref ? ownerHref(owner.id) : null,
                }
              : null;
          })()
        : null;
  // Its role: the pod's answer (`grantRoles.holders`); a Synap AI with no
  // grant on its key has none yet (it is not connected).
  const roleFace =
    synapAi && !synapAi.connected
      ? ({ kind: "none" } as const)
      : agentRoleFace(row.id, roles, {
          noOwnAccess: !!row.builtIn || (!!row.isPersonalAgent && !synapAi),
        });
  const unset = !!synapAi && !synapAi.connected;
  const facts = agentFactParts(
    view,
    ownerName,
    viewerIsPodAdmin && row.name ? keysOfHolderHref(row.name) : null,
    ownerHref,
    wake,
    !!ownerFace,
    {
      reach: () => void list.refetch(),
      wake: () => void rosterRead.refetch(),
    }
  );
  // The computer is shown once (its fact); moving it is one step away, open
  // when it runs on none (then moving it IS the fix).
  const onComputer = !!row.hostComputer;
  const moreMenu = !synapAi ? (
    <AgentMoreMenu
      view={view}
      roster={roster}
      viewerId={viewerId}
      viewerIsPodAdmin={viewerIsPodAdmin}
      ownerName={ownerName}
      agentName={title}
      onRemoved={onRemoved}
    />
  ) : null;
  return frame.object({
    header: {
      kind: "agent",
      mark: <AgentMark name={title} size="lg" ai={!!row.isPersonalAgent} />,
      noun: synapAi ? tv("agent.yourAi") : undefined,
      title,
      summary: (
        <span className="inline-flex flex-wrap items-center gap-x-4 gap-y-1">
          <AgentCantStartMark wake={wake} />
          {!mark.word && <AgentStateMark mark={mark} />}
          {ownerFace && (
            <span className="inline-flex items-center gap-1.5">
              {tv("agent.worksFor")}
              <OwnerFace owner={ownerFace} />
            </span>
          )}
          <AgentRoleChip face={roleFace} />
        </span>
      ),
      status: mark.word
        ? {
            kind: mark.exception === "not_connected" ? "unknown" : "stale",
            label: mark.word,
          }
        : undefined,
      breadcrumb: frame.breadcrumb?.(title),
      // Not connected yet: Connect is the role choice's own (May do), never
      // a second one up here; and never Pause.
      primaryAction: unset ? undefined : view.needsReview ? (
        <Button
          as={Link}
          href={agentReviewHref(row)}
          size="sm"
          radius="md"
          variant="flat"
        >
          Decide in Review
        </Button>
      ) : paused ? (
        pauseButton
      ) : undefined,
      secondaryActions:
        !unset && (view.needsReview || !paused) ? pauseButton : undefined,
      overflow: moreMenu,
    },
    children: (
      <div className="flex flex-col gap-5">
        {pause.error && (
          <WriteRefusal
            focus
            title={tv("agent.pause.failed")}
            detail={writeRefusalDetail(pause.error)}
          />
        )}
        {/* What drives it first: when it can't start, what gets it working.
            A paused agent's Resume is the header's primary already. */}
        <AgentStartFix
          wake={wake}
          filled={!view.needsReview && !paused}
          agentUserId={row.id}
          agentName={title}
          mayResume={row.viewerCanDisconnect === true && !mayPause}
          mayMove={mayMove}
        />
      </div>
    ),
    tabs: [
      {
        key: "runs",
        label: tv("agent.tab.runs"),
        content: (
          <div className="flex flex-col gap-5">
            {mayMove ? (
              // Moving it is the computer's one door: closed while it runs
              // on one (its fact names it), open when it runs on none.
              <details
                className="group flex flex-col gap-4"
                open={!onComputer || undefined}
                data-agent-move-door=""
              >
                <summary className="cursor-pointer list-none rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 [&::-webkit-details-marker]:hidden">
                  <RunsOnChoice
                    runsOn={runsOn}
                    door={
                      <span className="inline-flex min-h-6 items-center type-meta font-medium text-primary">
                        <span className="group-open:hidden">
                          {tv("agent.runsOn.move")}
                        </span>
                        <span className="hidden group-open:inline">
                          {tv("agent.runsOn.moveClose")}
                        </span>
                      </span>
                    }
                  />
                </summary>
                <div className="pt-4">
                  <AgentMove agentUserId={row.id} showCurrent={!onComputer} />
                </div>
              </details>
            ) : (
              <RunsOnChoice
                runsOn={runsOn}
                line={
                  runsOn === "managed" ? (
                    <ManagedModelLine
                      ownerId={
                        synapAi ? viewerId : (row.createdByUserId ?? null)
                      }
                      viewerIsPodAdmin={viewerIsPodAdmin}
                    />
                  ) : undefined
                }
                door={
                  runsOn === "managed" && viewerIsPodAdmin ? (
                    <TabDoor
                      href={navHref("intelligence")}
                      label={tv("agent.runsOn.providers")}
                    />
                  ) : undefined
                }
              />
            )}
            {facts.main.length > 0 && (
              <FactsGrid facts={facts.main} columns={2} />
            )}
            {/* The machine detail, one step away: where it came from, its
                keys, and (its owner, an agent on a computer) the OS user it
                runs as. Opens on `#job` (a held place links here). */}
            <AgentDetails
              facts={facts.details}
              job={
                view.ownedByViewer &&
                !synapAi &&
                view.mark.kind !== "builtIn" &&
                !viaSynapAccount(row) ? (
                  <AgentJob
                    agentUserId={row.id}
                    computerName={row.hostComputer?.name ?? null}
                    role={row.agentRole ?? null}
                    seat={row.hostSeat ?? null}
                  />
                ) : null
              }
            />
          </div>
        ),
      },
      {
        key: "knows",
        label: tv("agent.tab.knows"),
        content: (
          <AgentKnowsTab
            agentUserId={row.id}
            synapAi={!!row.isPersonalAgent}
            mayChangePersonalities={
              !!viewerId && viewerId === row.createdByUserId
            }
            viewerId={viewerId}
          />
        ),
      },
      {
        key: "may",
        label: tv("agent.tab.may"),
        content: (
          <div className="flex flex-col gap-5">
            {synapAi && !synapAi.connected ? (
              <SynapAiConnect
                keyId={synapAi.keyId}
                agentUserId={synapAi.agentUserId}
                grants={synapAi.grants}
              />
            ) : (
              accessSection(
                roleFace.kind === "none"
                  ? undefined
                  : {
                      title: tv("agent.role.title"),
                      lead: <AgentRoleLead face={roleFace} />,
                    }
              )
            )}
            {/* Its exceptions apply once it has a role to hold them. */}
            {!unset && (
              <AgentGovernance
                agentUserId={row.id}
                mayChange={mayChangeWrites({
                  viewerId,
                  creatorId: row.createdByUserId,
                  viewerIsPodAdmin,
                })}
                viewerIsPodAdmin={viewerIsPodAdmin}
              />
            )}
          </div>
        ),
      },
      {
        key: "activity",
        label: tv("agent.tab.activity"),
        content: (
          <div className="flex flex-col gap-5">
            <AgentLiveRuns agentId={row.id} />
            <AgentScorecard
              agentId={row.id}
              readable={view.ownedByViewer || viewerIsPodAdmin}
              ownerId={row.createdByUserId}
              ownerName={ownerName}
            />
          </div>
        ),
      },
    ].filter(
      // A Synap AI with no role yet knows nothing and did nothing: only how
      // it runs and the role to connect it (review, ag-lea-connect).
      (tab) => !unset || tab.key === "runs" || tab.key === "may"
    ),
    defaultTab: unset ? "may" : undefined,
    advanced: {
      ids: [
        { label: "Agent id", value: row.id },
        ...(row.createdByUserId
          ? [{ label: "Owner id", value: row.createdByUserId }]
          : []),
      ],
    },
  });
}
