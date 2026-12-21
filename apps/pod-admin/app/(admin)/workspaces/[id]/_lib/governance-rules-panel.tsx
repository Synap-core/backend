"use client";

/**
 * The space's approvals (it was "Governance rules"; the word is Approvals,
 * decision b387ca45) — makes good on the "Revocable" promise every "always approve" toast makes (`AlwaysApproveMenu.tsx`,
 * synap-app's `GovernanceMenu.tsx`). Until this existed, `governanceRules.list`
 * and `.revoke` had zero consumers and the only way to undo a standing rule
 * was raw SQL (docs/decisions/agent-governance.md, phase 2 D2).
 *
 * Lists active rules visible to this workspace (workspace-scoped + pod-wide),
 * newest first, with a Revoke button per row. The words come from
 * `@synap-core/types/governance-rules` (through
 * `lib/governance-rules/rule-view-model.ts`), the home the browser reads too.
 */

import {
  Button,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  addToast,
  useDisclosure,
} from "@heroui/react";
import { Ban, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { APPROVALS_TITLE } from "@synap-core/types/governance-rules";
import { useMemo, useState } from "react";
import { trpc } from "../../../../../lib/trpc";
import { navHref } from "../../../../../lib/console-nav";
import { SectionCard } from "../../../components/section-card";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import {
  buildConnectionLabelLookup,
  type GovernanceRuleRow,
  humanizePrincipal,
  humanizeScope,
  humanizeTarget,
  provenanceLabel,
  ruleProvenance,
  verdictLabel,
} from "../../../../../lib/governance-rules/rule-view-model";
import { personError } from "../../../../_lib/person-error";

function formatDate(d: string | Date): string {
  return new Date(d).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function GovernanceRulesPanel({
  workspaceId,
  workspaceName,
}: {
  workspaceId: string;
  workspaceName?: string;
}) {
  const [revokeTarget, setRevokeTarget] = useState<GovernanceRuleRow | null>(
    null
  );
  const utils = trpc.useUtils();

  const rulesQuery = trpc.governanceRules.list.useQuery({ workspaceId });
  const rules: GovernanceRuleRow[] = rulesQuery.data?.rules ?? [];

  // A connection rule targets a registry row id; name it from the admin
  // connection list. Unresolved (or the list failed) → "A connection", never
  // the uuid.
  const connectionsQuery = trpc.connectors.allConnections.useQuery(undefined, {
    enabled: rules.some((r) => r.targetKind === "connection"),
  });
  const connectionLabel = useMemo(
    () => buildConnectionLabelLookup(connectionsQuery.data ?? []),
    [connectionsQuery.data]
  );

  const revokeMutation = trpc.governanceRules.revoke.useMutation({
    onSuccess: () => {
      void utils.governanceRules.list.invalidate({ workspaceId });
      addToast({ title: "Approval taken back", color: "default" });
      setRevokeTarget(null);
    },
    onError: (err) => {
      addToast({
        title: "Couldn’t take it back",
        description: personError(err),
        color: "danger",
      });
    },
  });

  return (
    <SectionCard
      title={APPROVALS_TITLE}
      hint="What AI work runs here without asking, asks first, or never runs. Every approval, with where it came from, is on Approvals."
      actions={
        <Button
          as={Link}
          href={navHref("approvals", { space: workspaceId })}
          size="sm"
          variant="light"
          radius="md"
        >
          Open in Approvals
        </Button>
      }
    >
      {rulesQuery.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : rulesQuery.isError ? (
        <ResourceRowError
          message="Couldn’t load the approvals."
          onRetry={() => void rulesQuery.refetch()}
        />
      ) : rules.length === 0 ? (
        <ResourceRowEmpty message="No approvals here yet." />
      ) : (
        <div className="flex flex-col divide-y divide-foreground/[0.05] pt-1">
          {rules.map((rule) => (
            <RuleRow
              key={rule.id}
              rule={rule}
              workspaceName={workspaceName}
              connectionLabel={connectionLabel}
              onRevoke={() => setRevokeTarget(rule)}
            />
          ))}
        </div>
      )}

      {revokeTarget ? (
        <RevokeRuleModal
          rule={revokeTarget}
          connectionLabel={connectionLabel}
          isPending={revokeMutation.isPending}
          onClose={() => setRevokeTarget(null)}
          onConfirm={() => revokeMutation.mutate({ id: revokeTarget.id })}
        />
      ) : null}
    </SectionCard>
  );
}

// ─── Row ────────────────────────────────────────────────────────────────

function RuleRow({
  rule,
  workspaceName,
  connectionLabel,
  onRevoke,
}: {
  rule: GovernanceRuleRow;
  workspaceName?: string;
  connectionLabel: (connectionId: string) => string | undefined;
  onRevoke: () => void;
}) {
  const isProposalAuthored = ruleProvenance(rule) === "proposal";

  return (
    <div className="flex items-center gap-3 py-3 px-1">
      <ShieldCheck
        className="h-4 w-4 shrink-0 text-foreground/40"
        strokeWidth={2}
        aria-hidden
      />

      <div className="min-w-0 flex-1 flex flex-col gap-0.5">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[13px] font-medium text-foreground">
            {humanizeTarget(rule, { connectionLabel })}
          </span>
          <span
            className={[
              "rounded-full px-2 py-0.5 text-[10.5px] font-medium",
              rule.verdict === "auto"
                ? "bg-status-healthy/10 text-status-healthy ring-1 ring-inset ring-status-healthy/30"
                : "bg-foreground/[0.06] text-foreground/65",
            ].join(" ")}
          >
            {verdictLabel(rule.verdict)}
          </span>
          <span
            className="rounded-full bg-foreground/[0.06] px-2 py-0.5 text-[10.5px] text-foreground/65"
            title={
              isProposalAuthored
                ? "Created by approving a proposal"
                : "Created directly in Settings"
            }
          >
            {provenanceLabel(rule)}
          </span>
        </div>
        <span className="text-[11px] text-foreground/65">
          {humanizePrincipal(rule)} · {humanizeScope(rule, workspaceName)} ·
          created {formatDate(rule.createdAt)}
          {rule.expiresAt ? ` · expires ${formatDate(rule.expiresAt)}` : ""}
        </span>
      </div>

      <Button
        isIconOnly
        size="sm"
        variant="light"
        radius="full"
        aria-label="Take back this approval"
        className="shrink-0 min-h-10 min-w-10 text-foreground/40 hover:text-status-down"
        onPress={onRevoke}
      >
        <Ban className="h-3.5 w-3.5" />
      </Button>
    </div>
  );
}

// ─── Revoke confirm modal ────────────────────────────────────────────────

function RevokeRuleModal({
  rule,
  connectionLabel,
  isPending,
  onClose,
  onConfirm,
}: {
  rule: GovernanceRuleRow;
  connectionLabel: (connectionId: string) => string | undefined;
  isPending: boolean;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const { isOpen, onOpenChange } = useDisclosure({
    defaultOpen: true,
    onClose,
  });

  return (
    <Modal
      isOpen={isOpen}
      onOpenChange={onOpenChange}
      size="md"
      placement="center"
    >
      <ModalContent>
        <ModalHeader className="flex items-center gap-2 border-b border-foreground/[0.06] px-6 py-4">
          <span
            className="glass-icon flex h-7 w-7 items-center justify-center"
            style={{ background: "rgba(248, 113, 113, 0.18)" }}
          >
            <Ban className="h-3.5 w-3.5 text-foreground/85" />
          </span>
          <span className="text-[15px] font-medium">
            Take back this approval
          </span>
        </ModalHeader>
        <ModalBody className="gap-3 px-6 py-4">
          <p className="text-[12.5px] text-foreground/85">
            {humanizeTarget(rule, { connectionLabel })} will stop being
            auto-decided for {humanizePrincipal(rule).toLowerCase()}. Future
            matches go back through normal proposal review.
          </p>
        </ModalBody>
        <ModalFooter className="border-t border-foreground/[0.06] px-6 py-3">
          <Button
            variant="flat"
            radius="md"
            size="sm"
            onPress={onClose}
            isDisabled={isPending}
          >
            Cancel
          </Button>
          <Button
            color="danger"
            radius="md"
            size="sm"
            isLoading={isPending}
            onPress={onConfirm}
          >
            Take back
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
