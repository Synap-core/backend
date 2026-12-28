"use client";

/**
 * Approvals › By work: the banner of a `partial` matrix read
 * (`governanceRules.matrix`, past `AGENT_MATRIX_LIMITS`). It says only what
 * was left out, each part on its own line, and what a column is in people's
 * words (a space's process, or its Other work: `readColumns`).
 */

import { AlertTriangle } from "lucide-react";
import {
  AGENT_MATRIX_LIMITS,
  type AgentMatrix,
} from "@synap-core/types/agent-matrix";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** What a `partial` read left out: only what it left out, never "0 agents". */
export function PartialBanner({
  partial,
}: {
  partial: NonNullable<AgentMatrix["partial"]>;
}) {
  const t = useT(CATALOGS);
  return (
    <div
      role="status"
      className="flex items-start gap-2 rounded-lg bg-status-stale/10 px-3 py-2 type-meta text-status-stale ring-1 ring-inset ring-status-stale/30"
    >
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <div className="flex flex-col gap-1">
        {partial.agentsOmitted > 0 && (
          <p data-partial="agents">
            {t("partial.agents", {
              n: partial.agentsOmitted,
              max: AGENT_MATRIX_LIMITS.agents,
            })}
          </p>
        )}
        {partial.columnsOmitted > 0 && (
          <p data-partial="columns">
            {t("partial.columns", {
              n: partial.columnsOmitted,
              max: AGENT_MATRIX_LIMITS.columns,
            })}
          </p>
        )}
      </div>
    </div>
  );
}
