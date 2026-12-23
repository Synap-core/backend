"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, CardBody, CardHeader, Spinner, addToast } from "@heroui/react";
import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  KeyRound,
  Plug,
} from "lucide-react";
import {
  buildConnectDeeplink,
  buildFlowTraceUrl,
  extractFlowId,
  type IntegrationKind,
} from "@synap-core/external-connect-client";
import {
  DEFAULT_CONNECT_REDIRECT_PREFIXES,
  isAllowedConnectRedirectUri,
} from "@synap-core/types/external-connect";
import { ReceiverShell } from "../_lib/receiver-shell";
import { trpc } from "../../lib/trpc";
import {
  useBeginMcpConnect,
  useConnectIntegration,
} from "../_lib/presence/use-sensitive-actions";
import { useT } from "../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { ResourceRowError } from "../(admin)/components/resource-row";
import { personError } from "../_lib/person-error";
import { AdvancedPanel } from "../_lib/object/advanced-panel";

const CATALOGS = { en, fr };
type ConnectKey = keyof typeof en;

/** Each app's name and one plain line (managed pods U6: no protocol words). */
const INTEGRATION_INFO: Record<
  IntegrationKind,
  { label: ConnectKey; description: ConnectKey }
> = {
  raycast: { label: "app.raycast", description: "app.raycast.description" },
  cli: { label: "app.cli", description: "app.cli.description" },
  custom: { label: "app.custom", description: "app.custom.description" },
};

type Step =
  | { kind: "idle" }
  | { kind: "generating" }
  | { kind: "redirecting"; apiKey: string }
  | { kind: "done"; apiKey: string; podUrl: string; workspaceId: string | null }
  | {
      kind: "error";
      /** The plain sentence a person reads. */
      message: string;
      /** A developer detail under it (the pod's own words, as is). */
      detail?: string;
      flowId: string | null;
    };

interface ConnectFormProps {
  /** The pod this key would be minted on. Anchors the page against phishing. */
  podHost?: string;
  /** Who the reader is signed in as, when known. */
  identity?: string;
  integration: IntegrationKind;
  redirectUri: string;
  /** Agent signal. "claude-web" → CP-MCP consent-code path (no plaintext key). */
  agentType?: string | null;
  /** On that path: the AI client the Synap account connects (display only). */
  clientName?: string | null;
  /** Extra https redirect prefixes the pod owner allowlisted (CP origin, etc.). */
  extraRedirectPrefixes?: string[];
}

export function ConnectForm({
  integration,
  redirectUri,
  agentType = null,
  clientName = null,
  extraRedirectPrefixes = [],
  podHost,
  identity,
}: ConnectFormProps) {
  // CP-MCP consent-code path: claude.ai → CP → this page. We record consent as a
  // one-time code and hand ONLY the code to the CP callback — the claude-web agent
  // key is minted server-to-server at redeem, never delivered through the browser.
  const isMcpConnect = agentType === "claude-web";
  const t = useT(CATALOGS);

  const info = INTEGRATION_INFO[integration];
  // The Synap account names the client it connects (W5: each client gets its
  // own agent on this pod); a Control Plane before W5 names none, and that
  // connection was always claude.ai.
  const connectLabel = isMcpConnect ? (clientName ?? "Claude") : t(info.label);
  const connectDescription = isMcpConnect
    ? clientName
      ? t("client.description", { client: clientName })
      : t("claude.description")
    : t(info.description);

  const hasRedirect = redirectUri.length > 0;
  // A plaintext KEY goes only to the default targets (Raycast, the desktop app,
  // the CLI's loopback callback); the server refuses anything else before it
  // mints. Only the claude-web consent CODE may go to an https origin: the
  // pod-owner-controlled prefixes passed from the server.
  const allowedPrefixes: readonly string[] = isMcpConnect
    ? [...DEFAULT_CONNECT_REDIRECT_PREFIXES, ...extraRedirectPrefixes]
    : DEFAULT_CONNECT_REDIRECT_PREFIXES;
  const redirectIsAllowed =
    !hasRedirect || isAllowedConnectRedirectUri(redirectUri, allowedPrefixes);

  const [step, setStep] = useState<Step>({ kind: "idle" });
  const [strategy, setStrategy] = useState<"create_new" | "replace_existing">(
    "create_new"
  );
  const [copied, setCopied] = useState(false);
  // This page renders only behind a pod Kratos session (proxy.ts gates
  // `/connect`): that session IS the sign-in. A forwarded `issuer_assertion`
  // is read only by page.tsx to allowlist the redirect — never exchanged.

  // Validate redirect_uri early — fail fast so the operator doesn't
  // approve a key that we can't deliver.
  useEffect(() => {
    if (hasRedirect && !redirectIsAllowed) {
      setStep({
        kind: "error",
        message: t("failed.refusedAddress"),
        // For whoever runs the pod: what to change (a developer detail).
        detail:
          `redirect_uri ${redirectUri} is not in this pod's allowlist ` +
          `(${allowedPrefixes.join(", ")}). For a control-plane callback, set ` +
          `CONNECT_ALLOWED_HTTPS_ORIGINS on the pod-admin deployment and restart.`,
        flowId: null,
      });
    }
  }, [hasRedirect, redirectIsAllowed]);

  const existingActive = trpc.apiKeys.list.useQuery();
  const existingForIntegration = (existingActive.data ?? []).filter(
    (k) => k.isActive && k.hubId === `integration:${integration}`
  );

  // Both mints carry the proof of presence (W3 slice 3): sensitive actions.
  const connectMutation = useConnectIntegration({
    onSuccess: (data) => {
      // Use the server-returned podUrl (PUBLIC_URL) — not window.location.origin,
      // which would return the pod-admin subdomain instead of the API domain.
      const podUrl = data.podUrl.replace(/\/$/, "");

      if (hasRedirect && redirectIsAllowed) {
        setStep({ kind: "redirecting", apiKey: data.apiKey });
        const deeplink = buildConnectDeeplink(redirectUri, {
          apiKey: data.apiKey,
          podUrl,
          workspaceId: data.workspaceId ?? undefined,
        });
        // Short delay so the user sees the success state before the
        // browser switches to the deeplink target.
        window.setTimeout(() => {
          window.location.href = deeplink;
        }, 700);
        return;
      }

      setStep({
        kind: "done",
        apiKey: data.apiKey,
        podUrl,
        workspaceId: data.workspaceId,
      });
    },
    onError: (err) => {
      setStep({
        kind: "error",
        message: personError(err),
        flowId: extractFlowId(err.message),
      });
      addToast({
        title: t("failed.title", { label: connectLabel }),
        description: personError(err),
        color: "danger",
      });
    },
  });

  // CP-MCP consent-code mint: records consent, returns a one-time code, and we
  // top-level-navigate to the CP callback with ONLY the code (never a key).
  const beginMcpConnectMutation = useBeginMcpConnect({
    onSuccess: (data) => {
      if (!hasRedirect || !redirectIsAllowed) {
        setStep({
          kind: "error",
          message: t("failed.noReturn"),
          detail:
            "No valid callback URL: the control plane must be in the pod's CONNECT_ALLOWED_HTTPS_ORIGINS.",
          flowId: null,
        });
        return;
      }
      let target: string;
      try {
        const u = new URL(redirectUri);
        u.searchParams.set("code", data.code);
        target = u.toString();
      } catch {
        setStep({
          kind: "error",
          message: t("failed.refusedAddress"),
          detail: "Invalid redirect_uri.",
          flowId: null,
        });
        return;
      }
      setStep({ kind: "redirecting", apiKey: "" });
      window.setTimeout(() => {
        window.location.href = target;
      }, 500);
    },
    onError: (err) => {
      setStep({
        kind: "error",
        message: personError(err),
        flowId: extractFlowId(err.message),
      });
      addToast({
        title: t("failed.title", { label: connectLabel }),
        description: personError(err),
        color: "danger",
      });
    },
  });

  const handleGenerate = useCallback(() => {
    setStep({ kind: "generating" });
    if (isMcpConnect) {
      // Scopes are omitted — the redeem side defaults to the functional
      // claude-web MCP scope set (hub-protocol + mcp read/write).
      beginMcpConnectMutation.mutate({ agentType: "claude-web" });
      return;
    }
    // The server re-checks the delivery target before it mints a key.
    connectMutation.mutate({
      integration,
      strategy,
      ...(hasRedirect ? { redirectUri } : {}),
    });
  }, [
    connectMutation,
    beginMcpConnectMutation,
    isMcpConnect,
    integration,
    strategy,
    hasRedirect,
    redirectUri,
  ]);

  const handleCopy = useCallback(async () => {
    if (step.kind !== "done") return;
    try {
      await navigator.clipboard.writeText(step.apiKey);
      setCopied(true);
      addToast({ title: t("copy.toast"), color: "success" });
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      addToast({ title: t("copy.failed"), color: "danger" });
    }
  }, [step, t]);

  return (
    // `sm`: one decision — mint this key, or don't. There is no object to read.
    <ReceiverShell podHost={podHost} identity={identity} width="sm">
      <CardHeader className="flex flex-col items-start gap-3 px-7 pt-7 pb-0">
        <span
          aria-hidden
          className="
            flex h-11 w-11 items-center justify-center
            rounded-lg
            bg-primary/10 ring-1 ring-inset ring-primary/20
            text-primary
          "
        >
          <Plug className="h-5 w-5" strokeWidth={2} />
        </span>
        <div className="flex flex-col gap-1">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-foreground/65">
            {t("eyebrow")}
          </p>
          <h1 className="font-heading text-[22px] font-medium leading-tight tracking-tight text-foreground">
            {t("title", { label: connectLabel })}
          </h1>
          <p className="text-[13px] leading-relaxed text-foreground/65">
            {connectDescription}
          </p>
        </div>
      </CardHeader>

      <CardBody className="flex flex-col gap-5 px-7 pb-7 pt-5">
        {step.kind === "idle" && (
          <IdleStep
            integration={integration}
            label={connectLabel}
            description={connectDescription}
            isMcpConnect={isMcpConnect}
            redirectUri={hasRedirect ? redirectUri : null}
            redirectIsAllowed={redirectIsAllowed}
            existingCount={isMcpConnect ? 0 : existingForIntegration.length}
            strategy={strategy}
            onStrategy={setStrategy}
            onGenerate={handleGenerate}
            disabled={hasRedirect && !redirectIsAllowed}
          />
        )}

        {step.kind === "generating" && (
          <div className="flex flex-col items-center gap-3 py-8 text-center">
            <Spinner size="md" color="primary" />
            <p className="text-[13px] text-foreground/65">{t("connecting")}</p>
          </div>
        )}

        {step.kind === "redirecting" && (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <span
              aria-hidden
              className="
                flex h-12 w-12 items-center justify-center
                rounded-full
                bg-success/10 ring-1 ring-inset ring-success/20
                text-success
              "
            >
              <Check className="h-6 w-6" strokeWidth={2.2} />
            </span>
            <div className="flex flex-col gap-1">
              <p className="text-[14px] font-medium text-foreground">
                {t("connected.title")}
              </p>
              <p className="text-[12.5px] text-foreground/65">
                {t("connected.opening", { label: connectLabel })}
              </p>
            </div>
          </div>
        )}

        {step.kind === "done" && (
          <DoneStep
            apiKey={step.apiKey}
            podUrl={step.podUrl}
            workspaceId={step.workspaceId}
            copied={copied}
            onCopy={handleCopy}
          />
        )}

        {step.kind === "error" && (
          <ErrorStep
            message={step.message}
            detail={step.detail}
            flowId={step.flowId}
            onRetry={() => setStep({ kind: "idle" })}
          />
        )}
      </CardBody>
    </ReceiverShell>
  );
}

// ─── Step components ────────────────────────────────────────────────────────

interface IdleStepProps {
  integration: IntegrationKind;
  label: string;
  description: string;
  isMcpConnect: boolean;
  redirectUri: string | null;
  redirectIsAllowed: boolean;
  existingCount: number;
  strategy: "create_new" | "replace_existing";
  onStrategy: (s: "create_new" | "replace_existing") => void;
  onGenerate: () => void;
  disabled: boolean;
}

function IdleStep({
  label,
  isMcpConnect,
  redirectUri,
  redirectIsAllowed,
  existingCount,
  strategy,
  onStrategy,
  onGenerate,
  disabled,
}: IdleStepProps) {
  const t = useT(CATALOGS);
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[13px] leading-relaxed text-foreground/65">
        {isMcpConnect
          ? t("idle.client", { label })
          : redirectUri && redirectIsAllowed
            ? t("idle.direct", { label })
            : t("idle.copy", { label })}
      </p>

      {existingCount > 0 && (
        <InlineNotice
          tone="warning"
          icon={<KeyRound className="h-3.5 w-3.5" />}
          message={t("existing.notice", { n: existingCount, label })}
        />
      )}

      {existingCount > 0 && (
        <div className="grid grid-cols-2 gap-2">
          <Button
            size="sm"
            radius="md"
            variant={strategy === "create_new" ? "solid" : "flat"}
            color={strategy === "create_new" ? "primary" : "default"}
            onPress={() => onStrategy("create_new")}
          >
            {t("existing.add")}
          </Button>
          <Button
            size="sm"
            radius="md"
            variant={strategy === "replace_existing" ? "solid" : "flat"}
            color={strategy === "replace_existing" ? "primary" : "default"}
            onPress={() => onStrategy("replace_existing")}
          >
            {t("existing.replace")}
          </Button>
        </div>
      )}

      {redirectUri && (
        <div
          className="
            rounded-lg
            bg-foreground/[0.03] ring-1 ring-inset ring-foreground/10
            px-3.5 py-2.5
          "
        >
          <p className="mb-1 text-[11px] font-medium uppercase tracking-[0.04em] text-foreground/65">
            {t("deliver.title")}
          </p>
          <p className="break-all font-mono text-[12px] text-foreground/85">
            {redirectUri}
          </p>
          {!redirectIsAllowed && (
            <p className="mt-2 text-[12px] text-danger">
              {t("deliver.refused")}
            </p>
          )}
        </div>
      )}

      <Button
        color="primary"
        radius="md"
        size="md"
        onPress={onGenerate}
        isDisabled={disabled}
        startContent={<KeyRound className="h-3.5 w-3.5" />}
        className="font-medium"
      >
        {t("connect")}
      </Button>
    </div>
  );
}

interface DoneStepProps {
  apiKey: string;
  podUrl: string;
  workspaceId: string | null;
  copied: boolean;
  onCopy: () => void;
}

function DoneStep({
  apiKey,
  podUrl,
  workspaceId,
  copied,
  onCopy,
}: DoneStepProps) {
  const t = useT(CATALOGS);
  // The space by its name; while it is not read the line is left out, never
  // an id.
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    enabled: workspaceId !== null,
    staleTime: 60_000,
    retry: false,
  });
  const spaceName = spaces.data?.find((s) => s.id === workspaceId)?.name;
  return (
    <div className="flex flex-col gap-4">
      <InlineNotice
        tone="warning"
        icon={<AlertTriangle className="h-3.5 w-3.5" />}
        title={t("copy.title")}
        message={t("copy.hint")}
      />

      <pre
        className="
          overflow-x-auto whitespace-pre-wrap break-all
          rounded-lg
          bg-foreground/[0.04] ring-1 ring-inset ring-foreground/10
          px-3.5 py-3
          font-mono text-[12px] text-foreground
        "
      >
        {apiKey}
      </pre>

      <Button
        variant="flat"
        radius="md"
        size="md"
        onPress={onCopy}
        startContent={
          copied ? (
            <Check className="h-3.5 w-3.5 text-success" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )
        }
      >
        {copied ? t("copy.done") : t("copy.button")}
      </Button>

      <div className="flex flex-col gap-1 text-[12px] text-foreground/65">
        <p className="flex gap-1">
          <span className="text-foreground/65">{t("done.address")}</span>
          <code className="font-mono text-foreground/75">{podUrl}</code>
        </p>
        {spaceName && (
          <p className="flex gap-1">
            <span className="text-foreground/65">{t("done.space")}</span>
            <span className="text-foreground/75">{spaceName}</span>
          </p>
        )}
      </div>
      {workspaceId && (
        <AdvancedPanel
          ids={[{ label: t("done.spaceId"), value: workspaceId }]}
        />
      )}
    </div>
  );
}

interface ErrorStepProps {
  message: string;
  detail?: string;
  flowId: string | null;
  onRetry: () => void;
}

function ErrorStep({ message, detail, flowId, onRetry }: ErrorStepProps) {
  const t = useT(CATALOGS);
  return (
    <div className="flex flex-col gap-4">
      <ResourceRowError
        message={t("failed.headline")}
        hint={
          <div className="text-foreground/65">
            <p className="mt-0.5 text-[12.5px]">{message}</p>
            {(detail || flowId) && (
              <AdvancedPanel
                ids={[
                  ...(detail
                    ? [{ label: t("failed.detail"), value: detail }]
                    : []),
                  ...(flowId
                    ? [{ label: t("failed.referenceLabel"), value: flowId }]
                    : []),
                ]}
              />
            )}
          </div>
        }
        onRetry={onRetry}
      />

      <div className="flex flex-col gap-2">
        {flowId && (
          <Button
            as="a"
            href={buildFlowTraceUrl(flowId)}
            variant="flat"
            radius="md"
            size="sm"
            endContent={<ExternalLink className="h-3 w-3" />}
          >
            {t("failed.trace")}
          </Button>
        )}
      </div>
    </div>
  );
}

// ─── Shared bits ────────────────────────────────────────────────────────────

interface InlineNoticeProps {
  tone: "muted" | "warning";
  icon: React.ReactNode;
  title?: string;
  message: string;
}

function InlineNotice({ tone, icon, title, message }: InlineNoticeProps) {
  const wrapperClass =
    tone === "warning"
      ? "bg-warning/10 ring-warning/30"
      : "bg-foreground/[0.03] ring-foreground/10";
  const iconWrapperClass =
    tone === "warning" ? "text-warning" : "text-foreground/65";
  return (
    <div
      className={`flex items-start gap-2.5 rounded-lg ring-1 ring-inset ${wrapperClass} px-3.5 py-2.5`}
    >
      <span className={`mt-0.5 shrink-0 ${iconWrapperClass}`}>{icon}</span>
      <div className="min-w-0 flex-1">
        {title && (
          <p className="text-[12.5px] font-medium text-foreground">{title}</p>
        )}
        <p
          className={`text-[12.5px] ${title ? "text-foreground/65" : "text-foreground/85"}`}
        >
          {message}
        </p>
      </div>
    </div>
  );
}
