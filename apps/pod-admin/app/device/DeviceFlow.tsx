"use client";

/**
 * `/device` — the stateful flow: read the waiting computer by its code, hold
 * the person's choices, send the ONE decision. What each state looks like is
 * `DeviceViews`; what each state IS, and what a button sends, is
 * `device-model` (both tested).
 */

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  RECOMMENDED_AGENT_WRITE_MODE,
  type AgentWriteMode,
} from "@synap-core/types/agents";
import { ReceiverShell } from "../_lib/receiver-shell";
import { DutyPicker } from "../_lib/duty-picker";
import { formatRelative } from "../../lib/format";
import {
  approveDecision,
  decidedRead,
  defaultAgentActions,
  defaultAgents,
  defaultComputerName,
  defaultReuseId,
  denyDecision,
  deviceReadFromError,
  deviceStage,
  formatCode,
  goneTitle,
  initialDeviceCode,
  isCompleteCode,
  type DeviceAgentChoice,
  type DeviceDecision,
  type DeviceRead,
  type DeviceRequest,
} from "./device-model";
import { usePresence } from "../_lib/presence/presence-provider";
import { useWaysIn } from "../_lib/presence/ways-in/use-ways-in";
import { approvalNeedsFirstWay } from "../_lib/presence/ways-in/ways-in-model";
import { FirstWayPasskeyStep } from "../_lib/passkeys/first-way-step";
import type { ProvePresence } from "../_lib/presence/presence-model";
import {
  sendDeviceDecision,
  type DeviceDecisionBody,
} from "../_lib/presence/device-decision";
import {
  ApprovedView,
  DeniedView,
  EnterCodeView,
  FailedView,
  GoneView,
  LoadingView,
  LockedView,
  PendingView,
} from "./DeviceViews";
import { hereNow, signInHref } from "../../lib/sign-in-href";
import { personError } from "../_lib/person-error";

const ago = (iso: string) => formatRelative(iso);

function toLogin(): void {
  window.location.assign(signInHref(hereNow()));
}

/** Read the request. A miss and a lock-out are answers; anything else failed. */
async function readDevice(code: string): Promise<DeviceRead> {
  let res: Response;
  try {
    res = await fetch(`/api/device?code=${encodeURIComponent(code)}`, {
      cache: "no-store",
    });
  } catch {
    return deviceReadFromError({});
  }
  const body = (await res.json().catch(() => ({}))) as {
    request?: DeviceRequest;
    error?: string;
  };
  if (res.status === 401) {
    toLogin();
    return { kind: "loading" };
  }
  if (res.ok && body.request) return { kind: "ok", request: body.request };
  return deviceReadFromError({
    status: res.ok ? 502 : res.status,
    message: body.error,
  });
}

/**
 * Send the decision. Returns the pod's refusal, or null when it landed. An
 * approval asks for the proof of presence (`sendDeviceDecision`); without a
 * `prove`, the pod's PRESENCE_REQUIRED is the refusal shown.
 */
export async function sendDecision(
  decision: DeviceDecision,
  post: typeof fetch = fetch,
  prove: ProvePresence = async () => null
): Promise<string | null> {
  return sendDeviceDecision({
    decision: decision as DeviceDecisionBody,
    post,
    prove,
  });
}

export function DeviceFlow({
  initialCode,
  podHost,
  identity,
}: {
  initialCode: string | null;
  podHost?: string;
  identity?: string;
}) {
  const router = useRouter();
  const { prove } = usePresence();
  // The approval asks for a proof the person cannot give yet: the passkey
  // step comes first, on this page (`approvalNeedsFirstWay`).
  const ways = useWaysIn();
  const needsFirstWay = approvalNeedsFirstWay(ways.state);
  const [code, setCode] = useState<string | null>(
    initialDeviceCode(initialCode)
  );
  const [draft, setDraft] = useState(formatCode(initialCode ?? ""));
  const [read, setRead] = useState<DeviceRead>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  // The person's choices, seeded from the read.
  const [reuseId, setReuseId] = useState<string | null>(null);
  const [computerName, setComputerName] = useState("");
  const [agents, setAgents] = useState<string[]>([]);
  // 0395: one decision per row, seeded by the pod's evidence for the
  // computer being reused (never by its hostname).
  const [actions, setActions] = useState<DeviceAgentChoice[]>([]);
  const [agentWriteMode, setAgentWriteMode] = useState<AgentWriteMode>(
    RECOMMENDED_AGENT_WRITE_MODE
  );
  const [busy, setBusy] = useState<"approve" | "deny" | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!code) return;
    let live = true;
    setRead({ kind: "loading" });
    void readDevice(code).then((r) => {
      if (!live) return;
      setRead(r);
      if (r.kind === "ok") {
        const reuse = defaultReuseId(r.request);
        setReuseId(reuse);
        setComputerName(defaultComputerName(r.request, reuse));
        setAgents(defaultAgents(r.request));
        setActions(defaultAgentActions(r.request, reuse));
      }
    });
    return () => {
      live = false;
    };
  }, [code, attempt]);

  const enter = useCallback(
    (next: string | null) => {
      setCode(next);
      setError(null);
      setDraft(next ? formatCode(next) : "");
      router.replace(next ? `/device?code=${formatCode(next)}` : "/device");
    },
    [router]
  );

  const decide = useCallback(
    async (kind: "approve" | "deny") => {
      if (read.kind !== "ok" || !code) return;
      const decision =
        kind === "deny"
          ? denyDecision(read.request, code)
          : approveDecision(read.request, code, {
              agents,
              actions,
              reuseComputerId: reuseId,
              computerName,
              agentWriteMode,
            });
      setBusy(kind);
      setError(null);
      const refused = await sendDecision(decision, fetch, prove);
      setBusy(null);
      if (refused) {
        setError(personError({ message: refused }));
        return;
      }
      setRead(decidedRead(read.request, kind));
    },
    [read, code, agents, actions, reuseId, computerName, agentWriteMode, prove]
  );

  const stage = deviceStage(code, read);
  const name =
    computerName.trim() || (read.kind === "ok" ? read.request.hostname : "");

  return (
    <ReceiverShell podHost={podHost} identity={identity} width="sm">
      {stage === "enter" && (
        <EnterCodeView
          value={draft}
          onChange={setDraft}
          complete={isCompleteCode(draft)}
          onSubmit={() => enter(draft)}
        />
      )}
      {stage === "loading" && <LoadingView />}
      {stage === "pending" && read.kind === "ok" && code && (
        <PendingView
          request={read.request}
          code={code}
          reuseId={reuseId}
          onReuse={(id) => {
            setReuseId(id);
            setComputerName(defaultComputerName(read.request, id));
            setActions(defaultAgentActions(read.request, id));
          }}
          computerName={computerName}
          onComputerName={setComputerName}
          agents={agents}
          onAgents={setAgents}
          agentWriteMode={agentWriteMode}
          onAgentWriteMode={setAgentWriteMode}
          actions={actions}
          onActions={setActions}
          dutyPicker={(slot) => <DutyPicker {...slot} />}
          busy={busy}
          error={error}
          firstWay={
            needsFirstWay ? (
              <FirstWayPasskeyStep
                returnTo={`/device?code=${formatCode(code)}`}
                onAdded={ways.retry}
              />
            ) : null
          }
          onApprove={() => void decide("approve")}
          onDeny={() => void decide("deny")}
          ago={ago}
        />
      )}
      {stage === "approved" && <ApprovedView name={name} />}
      {stage === "denied" && <DeniedView name={name} />}
      {stage === "gone" && (
        <GoneView title={goneTitle(read)} onEnterAnother={() => enter(null)} />
      )}
      {stage === "locked" && read.kind === "locked" && (
        <LockedView message={personError(read)} />
      )}
      {stage === "failed" && read.kind === "failed" && (
        <FailedView
          message={read.message}
          onRetry={() => setAttempt((n) => n + 1)}
        />
      )}
    </ReceiverShell>
  );
}
