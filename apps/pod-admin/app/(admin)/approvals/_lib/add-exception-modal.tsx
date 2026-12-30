"use client";

/**
 * Add exception: who (every agent, or one), what (document edits, new cells,
 * or one tool), where (everywhere, or one space) and how (Asks first · Goes ahead ·
 * Never). The door is `governanceRules.create`, with the proof of presence
 * (`useCreateGovernanceRule`, a sensitive action); the pod checks who may
 * and whether that tool may ever go ahead, and its refusal is shown as it
 * said it. Asked step by step: the agent and the space pickers appear only
 * once "one agent" or "one space" is chosen. Document edits and new cells need no
 * tool read, so they stay choosable while the tools load or when that read fails.
 */

import { Radio, RadioGroup, Select, SelectItem, addToast } from "@heroui/react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { ACTION_RUN_MODES } from "@synap-core/types/governance-rules";
import { resolveActionRunModeLabel } from "@synap-core/types/vocabulary";
import { trpc } from "../../../../lib/trpc";
import { readableError } from "../../../../lib/format";
import { useConsoleLocale, useT } from "../../../../lib/i18n/locale-provider";
import { useCreateGovernanceRule } from "../../../_lib/presence/use-sensitive-actions";
import { FormModal } from "../../components/form-modal";
import {
  EMPTY_EXCEPTION_DRAFT,
  DOCUMENT_EDITS_KEY,
  NEW_CELLS_KEY,
  createExceptionInput,
  targetFromKey,
  targetKey,
  type ExceptionDraft,
} from "./add-exception-model";
import { en, fr } from "./copy";
import { ResourceRowError } from "../../components/resource-row";

const CATALOGS = { en, fr };

/** The choice in the glossary's order: Asks first · Goes ahead · Never. */
const MODE_ORDER = [
  "ask",
  "auto",
  "never",
] as const satisfies readonly (typeof ACTION_RUN_MODES)[number][];

interface Named {
  id: string;
  name?: string | null;
}

export function AddExceptionModal({
  agents,
  tools,
  spaces,
  initial = EMPTY_EXCEPTION_DRAFT,
  reason = null,
  onClose,
}: {
  agents: {
    data?: readonly Named[];
    isError: boolean;
    isLoading: boolean;
    refetch?: () => unknown;
  };
  tools: {
    data: readonly Named[];
    isError: boolean;
    isLoading: boolean;
    refetch?: () => unknown;
  };
  spaces: readonly Named[];
  /** The draft it opens on (an address may preset the space and the mode). */
  initial?: ExceptionDraft;
  /** Why it is added, drawn above the form (the rule it comes from). */
  reason?: ReactNode;
  onClose: () => void;
}) {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const [draft, setDraft] = useState<ExceptionDraft>(initial);
  const [error, setError] = useState<string | null>(null);
  const utils = trpc.useUtils();
  const create = useCreateGovernanceRule();
  const input = createExceptionInput(draft);
  const set = (patch: Partial<ExceptionDraft>) =>
    setDraft((d) => ({ ...d, ...patch }));
  const targets = [
    { key: DOCUMENT_EDITS_KEY, label: t("add.documentEdits") },
    { key: NEW_CELLS_KEY, label: t("add.newCells") },
    ...tools.data.map((c) => ({
      key: targetKey({ kind: "tool", toolId: c.id }),
      label: c.name || t("add.tool"),
    })),
  ];

  async function submit() {
    if (!input) return;
    setError(null);
    try {
      await create.mutateAsync(input);
      await utils.governanceRules.listAll.invalidate();
      addToast({ title: t("add.done"), color: "success" });
      onClose();
    } catch (err) {
      setError(
        readableError(err instanceof Error ? err.message : null) ??
          t("add.failed")
      );
    }
  }

  return (
    <FormModal
      title={t("add.title")}
      submitLabel={t("add.submit")}
      isPending={create.isPending}
      canSubmit={input !== null}
      error={error}
      onSubmit={() => void submit()}
      onClose={() => {
        if (!create.isPending) onClose();
      }}
    >
      {reason}
      <RadioGroup
        label={t("add.who")}
        size="sm"
        orientation="horizontal"
        value={draft.who}
        onValueChange={(v) =>
          set({ who: v === "agent" ? "agent" : "any", agentUserId: null })
        }
      >
        <Radio value="any">{t("add.whoAny")}</Radio>
        <Radio value="agent">{t("add.whoAgent")}</Radio>
      </RadioGroup>
      {draft.who === "agent" &&
        (agents.isError ? (
          <ResourceRowError
            compact
            message={t("add.agentsFailed")}
            onRetry={agents.refetch ? () => void agents.refetch?.() : undefined}
          />
        ) : (
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            label={t("add.agent")}
            isLoading={agents.isLoading}
            selectedKeys={draft.agentUserId ? [draft.agentUserId] : []}
            onSelectionChange={(keys) =>
              set({ agentUserId: Array.from(keys as Set<string>)[0] ?? null })
            }
          >
            {(agents.data ?? []).map((a) => (
              <SelectItem key={a.id}>{a.name || t("add.agent")}</SelectItem>
            ))}
          </Select>
        ))}

      <Select
        size="sm"
        radius="md"
        variant="bordered"
        label={t("add.what")}
        isLoading={tools.isLoading}
        selectedKeys={draft.what ? [targetKey(draft.what)] : []}
        onSelectionChange={(keys) =>
          set({ what: targetFromKey(Array.from(keys as Set<string>)[0]) })
        }
      >
        {targets.map((o) => (
          <SelectItem key={o.key}>{o.label}</SelectItem>
        ))}
      </Select>
      {tools.isError && (
        <ResourceRowError
          compact
          message={t("add.toolsFailed")}
          onRetry={tools.refetch ? () => void tools.refetch?.() : undefined}
        />
      )}

      <RadioGroup
        label={t("add.where")}
        size="sm"
        orientation="horizontal"
        value={draft.where}
        onValueChange={(v) =>
          set({ where: v === "space" ? "space" : "pod", workspaceId: null })
        }
      >
        <Radio value="pod">{t("space.pod")}</Radio>
        <Radio value="space">{t("add.whereSpace")}</Radio>
      </RadioGroup>
      {draft.where === "space" && (
        <Select
          size="sm"
          radius="md"
          variant="bordered"
          label={t("add.space")}
          selectedKeys={draft.workspaceId ? [draft.workspaceId] : []}
          onSelectionChange={(keys) =>
            set({ workspaceId: Array.from(keys as Set<string>)[0] ?? null })
          }
        >
          {spaces.map((s) => (
            <SelectItem key={s.id}>{s.name || t("add.space")}</SelectItem>
          ))}
        </Select>
      )}

      <RadioGroup
        label={t("add.mode")}
        size="sm"
        orientation="horizontal"
        value={draft.mode ?? ""}
        onValueChange={(v) =>
          set({ mode: ACTION_RUN_MODES.find((m) => m === v) ?? null })
        }
      >
        {MODE_ORDER.map((m) => (
          <Radio key={m} value={m}>
            {resolveActionRunModeLabel(m, locale)}
          </Radio>
        ))}
      </RadioGroup>
    </FormModal>
  );
}

/**
 * Why this exception is added: the rule it comes from, in its own words (a
 * person's content, shown as written), as a door back to it.
 */
export function ExceptionReason({
  words,
  href,
}: {
  words: string;
  href: string;
}) {
  const t = useT(CATALOGS);
  return (
    <Link
      href={href}
      className="flex flex-col gap-0.5 rounded-lg bg-foreground/[0.04] px-3 py-2 ring-1 ring-inset ring-foreground/10 transition-colors hover:bg-foreground/[0.07]"
    >
      <span className="type-meta text-foreground/60">{t("add.fromRule")}</span>
      <span className="type-caption text-foreground">{words}</span>
    </Link>
  );
}
