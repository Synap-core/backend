"use client";

/**
 * The Accounts landing, drawn (P2 slice 6; the view is `landing-model.ts`).
 * One card in the receiver frame (a page reached from Synap AI, an email or
 * Settings), always about ONE account:
 *
 *   - an install still to decide: the install proposal's own review, inline
 *     (`ProposalReviewBody`: Approve, then its setup hand-over, which connects
 *     the account on the same card — `SetupHandOver`);
 *   - then the account itself: the shared connect section
 *     (`ProviderConnectSection` over `useProviderConnect`), started with the
 *     ask it answers (`answerFor`) so the pod answers Synap AI's question
 *     itself when the account appears;
 *   - connected: said, with Back (to `return`, else the Accounts page).
 *
 * Every word is the catalog's (en + fr); a failed read is never "nothing".
 */

import { CardBody, CardHeader, Button } from "@heroui/react";
import { useRouter } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { ReceiverShell } from "../../../_lib/receiver-shell";
import { ServiceMark } from "../../../_lib/object/service-mark";
import { DECISION_BAR_PIN } from "../../../_lib/request/decision-footer";
import {
  ProviderConnectSection,
  useProviderConnect,
} from "../../../_lib/connect/provider-connect";
import {
  ProposalReviewBody,
  reviewStatus,
  useProposalReview,
} from "../../../proposal/[id]/ProposalReviewCard";
import { requestReadFailure } from "../../../proposal/[id]/request-read-failure";
import { RequestUnreadable } from "../../../proposal/[id]/RequestUnreadable";
import { ACCOUNTS_CATALOGS } from "../../_lib/copy";
import {
  landingView,
  type InstallRead,
  type LandingParams,
} from "./landing-model";

const LINE = "text-[14px] leading-relaxed text-foreground";
const WHY = "text-[13px] leading-relaxed text-foreground/70";

/** The install proposal, read only when the link names one. */
function useInstallRead(proposalId: string | null): InstallRead {
  const q = trpc.proposals.get.useQuery(
    { proposalId: proposalId ?? "" },
    { enabled: proposalId !== null, retry: false }
  );
  if (!proposalId) return { state: "none" };
  if (q.error) return { state: "failed" };
  if (!q.data) return { state: "loading" };
  return { state: "read", status: reviewStatus(q.data) };
}

export function AccountsConnect({
  params,
  podHost,
  identity,
  canGoHome,
  viewerIsPodAdmin = false,
}: {
  params: LandingParams;
  podHost?: string;
  identity?: string;
  canGoHome?: boolean;
  viewerIsPodAdmin?: boolean;
}) {
  return null; // negctl: no landing

  const t = useT(ACCOUNTS_CATALOGS);
  const router = useRouter();
  const install = useInstallRead(params.proposalId);
  const connect = useProviderConnect(params.service, {
    answerFor: params.ask,
  });
  const view = landingView({
    params,
    install,
    connect: connect?.view ?? null,
  });
  const service = connect?.service ?? "";
  const back = params.returnTo ?? "/accounts";

  return (
    <ReceiverShell
      podHost={podHost}
      identity={identity}
      canGoHome={canGoHome}
      pinsBar={view.kind === "needs_approval"}
      width={view.kind === "needs_approval" ? "auto" : "md"}
    >
      <CardHeader className="flex items-center gap-3 px-7 pb-0 pt-7">
        {params.service && (
          <ServiceMark service={params.service} size={28} decorative />
        )}
        <h1 className="min-w-0 break-words font-heading text-[22px] font-medium leading-tight tracking-tight text-foreground">
          {params.service
            ? t("landing.title", { service })
            : t("landing.titleNone")}
        </h1>
      </CardHeader>
      <CardBody
        data-accounts-landing={view.kind}
        className="flex flex-col gap-4 overflow-visible px-7 pb-7 pt-5"
      >
        {view.kind === "no_service" && (
          <>
            <p className={LINE}>{t("landing.noService")}</p>
            <p className={WHY}>{t("landing.noServiceWhy")}</p>
            <div>
              <Button
                color="primary"
                className="min-h-11"
                onPress={() => router.push("/accounts")}
              >
                {t("landing.openAccounts")}
              </Button>
            </div>
          </>
        )}

        {view.kind === "needs_approval" && (
          <>
            <p className={LINE}>{t("landing.needsApproval", { service })}</p>
            <p className={WHY}>
              {t("landing.needsApprovalWhy", { service })}
            </p>
            <InstallReview proposalId={view.proposalId} />
          </>
        )}

        {view.kind === "install_declined" && (
          <>
            <p className={LINE}>{t("landing.declined", { service })}</p>
            <a
              href={`/proposal/${encodeURIComponent(view.proposalId)}?details=1`}
              className="self-start text-[13px] font-medium text-primary underline underline-offset-2"
            >
              {t("landing.seeRequest")}
            </a>
          </>
        )}

        {view.kind === "connect" && connect && (
          <ProviderConnectSection
            connect={connect}
            withAction
            viewerIsPodAdmin={viewerIsPodAdmin}
          />
        )}

        {view.kind === "connected" && (
          <>
            <p
              role="status"
              className="flex items-center gap-2 text-[14px] text-foreground"
            >
              <CheckCircle2
                aria-hidden
                className="h-4 w-4 shrink-0 text-status-healthy"
              />
              {params.ask
                ? t("landing.connected", { service })
                : t("landing.connectedNoAsk", { service })}
            </p>
            <div>
              <Button
                color="primary"
                className="min-h-11"
                data-accounts-back=""
                onPress={() => router.push(back)}
              >
                {params.ask ? t("landing.back") : t("landing.backPlain")}
              </Button>
            </div>
          </>
        )}
      </CardBody>
    </ReceiverShell>
  );
}

/**
 * The install proposal's own review, inline: the same body as its page, its
 * decision bar pinned to the window. Approving moves the landing on (the
 * proposal read is refetched by the body's own invalidation).
 */
function InstallReview({ proposalId }: { proposalId: string }) {
  const { query, sourceExits, sourceState, workspaceName } =
    useProposalReview(proposalId);
  const utils = trpc.useUtils();
  const p = query.data;
  if (query.isLoading) {
    return (
      <div aria-busy="true" className="flex flex-col gap-2">
        <span className="h-5 w-64 animate-pulse rounded bg-foreground/[0.08]" />
        <span className="h-24 w-full animate-pulse rounded-lg bg-foreground/[0.06]" />
      </div>
    );
  }
  const failure = requestReadFailure(query.error, !!p);
  if (failure || !p) {
    return (
      <RequestUnreadable
        failure={failure}
        retrying={query.isFetching}
        onRetry={() => void query.refetch()}
      />
    );
  }
  return (
    <ProposalReviewBody
      proposal={p}
      sourceExits={sourceExits}
      sourceState={sourceState}
      workspaceName={workspaceName}
      barClassName={DECISION_BAR_PIN}
      onDecided={() => {
        void utils.proposals.get.invalidate({ proposalId });
        void utils.connectors.providers.invalidate();
      }}
    />
  );
}
