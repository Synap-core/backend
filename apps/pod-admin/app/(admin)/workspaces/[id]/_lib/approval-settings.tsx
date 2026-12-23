"use client";

/**
 * The space's approval settings, on its Overview: who may approve, self-service
 * twins, and whether the AI opens panels without asking. Saved through
 * trpc.workspaces.update → { settings: { aiGovernance: … } }.
 *
 * What AI work runs without asking is not here: it is the standing rules, on
 * Exceptions (the space's door). `autoApproveFor` is never round-tripped
 * through this form: REPLACE semantics would re-assert stale grants over rules
 * edited there.
 */

import { addToast } from "@heroui/react";
import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { SectionCard } from "../../../components/section-card";
import type { ConfigFieldSpec } from "../../../../../lib/config-form/types";
import { useConfigForm } from "../../../../../lib/config-form/useConfigForm";
import { ConfigForm } from "../../../components/config-form/ConfigForm";
import { personError } from "../../../../_lib/person-error";

// ─── Field specs ──────────────────────────────────────────────────────────────

const GOVERNANCE_FIELDS: ConfigFieldSpec[] = [
  {
    key: "proposalApprovalPolicy",
    label: "Proposal approval policy",
    description: "Who can approve AI proposals in this space.",
    valueType: "enum",
    enumValues: ["owner_and_admins", "any_editor", "admins_only"],
  },
  {
    key: "allowSelfServiceTwin",
    label: "Allow self-service twin",
    description:
      "Any space member can create their own twin agent without admin approval.",
    valueType: "boolean",
  },
  {
    key: "navigationPermissions.autoApprove",
    label: "AI opens panels without asking",
    description:
      "AI-suggested panel/surface opens execute immediately without user confirmation.",
    valueType: "boolean",
    advanced: true,
  },
];

// ─── Component ────────────────────────────────────────────────────────────────

interface ApprovalSettingsProps {
  ws: {
    id: string;
    name?: string;
    settings: Record<string, unknown>;
  };
}

export function ApprovalSettings({ ws }: ApprovalSettingsProps) {
  const utils = trpc.useUtils();

  const updateMutation = trpc.workspaces.update.useMutation({
    onSuccess: () => {
      void utils.workspaces.adminGet.invalidate({ id: ws.id });
    },
    onError: (err) => {
      addToast({
        title: "Save failed",
        description: personError(err),
        color: "danger",
      });
    },
  });

  // Derive nested initial values. navigationPermissions.autoApprove maps to
  // a dotted key so useConfigForm can address it via getIn/setIn.
  const initial = useMemo<Record<string, unknown>>(() => {
    const gov = (ws.settings?.aiGovernance ?? {}) as Record<string, unknown>;
    const navPerms = (gov.navigationPermissions ?? {}) as Record<
      string,
      unknown
    >;
    return {
      proposalApprovalPolicy: gov.proposalApprovalPolicy ?? "owner_and_admins",
      allowSelfServiceTwin: gov.allowSelfServiceTwin ?? false,
      navigationPermissions: {
        autoApprove: navPerms.autoApprove ?? false,
      },
    };
  }, [ws.settings]);

  const form = useConfigForm({
    fields: GOVERNANCE_FIELDS,
    initial,
    onSave: async (values) => {
      // Reconstruct nested aiGovernance; navigationPermissions lives inside it.
      const navPerms = (
        values.navigationPermissions &&
        typeof values.navigationPermissions === "object"
          ? values.navigationPermissions
          : {}
      ) as Record<string, unknown>;

      const aiGovernance: Record<string, unknown> = {
        proposalApprovalPolicy: values.proposalApprovalPolicy,
        allowSelfServiceTwin: values.allowSelfServiceTwin,
        navigationPermissions: {
          autoApprove: navPerms.autoApprove ?? false,
        },
      };

      await updateMutation.mutateAsync({
        id: ws.id,
        settings: { aiGovernance },
      });
    },
  });

  return (
    <SectionCard
      title="AI governance"
      hint="Controls how AI agents operate in this space."
    >
      <div className="pt-1">
        <ConfigForm fields={GOVERNANCE_FIELDS} form={form} />
      </div>
    </SectionCard>
  );
}
