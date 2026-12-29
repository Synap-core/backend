"use client";

/**
 * The connect-your-AI step (`/start/ai`): the agent grid (`ConnectAgentGrid`,
 * the UI lane's picture), what the pod counted (a connected AI marks the step
 * done), and Continue or Skip. A FAILED count is said, never read as "none".
 * Nothing here connects anything itself: each AI connects through its own door.
 */
import Link from "next/link";
import { useCallback, useState } from "react";
import { Button } from "@heroui/react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { ConnectAgentGrid } from "../../_lib/connect-agent/ConnectAgentGrid";
import { StepActions } from "../_lib/step-actions";
import { aiConnectionOf, aiStepAction } from "./_lib/ai-model";
import { en, fr } from "./_lib/copy";

const CATALOGS = { en, fr };

export function AiStepForm({
  agentsConnected,
}: {
  agentsConnected: number | null;
}) {
  const t = useT(CATALOGS);
  // The grid saw an AI arrive after the page was read: the step is acted on.
  const [arrived, setArrived] = useState(false);
  const onConnected = useCallback(() => setArrived(true), []);
  const connection = aiConnectionOf(agentsConnected);

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="font-heading type-title font-semibold leading-tight tracking-tight text-foreground">
          {t("title")}
        </h1>
        <p className="type-caption text-foreground/70">{t("lead")}</p>
      </div>

      <ConnectAgentGrid audience="admin" onConnected={onConnected} />

      {connection.kind === "connected" && (
        <p role="status" className="type-meta text-foreground/70">
          {t("connected", { count: connection.count })}
        </p>
      )}
      {connection.kind === "unmeasured" && (
        <p role="alert" className="type-meta text-status-down">
          {t("unmeasured")}
        </p>
      )}
      {connection.kind === "connected" && (
        <div>
          <Button
            as={Link}
            href={navHref("agents")}
            size="sm"
            variant="light"
            radius="md"
          >
            {t("manage")}
          </Button>
        </div>
      )}

      <StepActions
        step="ai"
        action={aiStepAction(
          arrived ? Math.max(1, agentsConnected ?? 0) : agentsConnected
        )}
        backHref={navHref("home")}
        labels={{
          continue: t("continue"),
          skip: t("skip"),
          back: t("back"),
          recordFailed: t("recordFailed"),
        }}
        hint={t("skipHint")}
      />
    </>
  );
}
