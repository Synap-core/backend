"use client";

/**
 * "Try these rules": one page of the kind read through the rules
 * (`connectors.intakeDryRun`, a mutation because it calls the provider, so it
 * runs only when asked) and what would come in and what each rule would
 * skip. Writes nothing. A failed trial says so; it never reads as "nothing
 * skipped".
 */

import { Button } from "@heroui/react";
import { readableError } from "../../../../lib/format";
import { useT } from "../../../../lib/i18n/locale-provider";
import { SOURCE_CATALOGS } from "./source-copy";
import { trialView, type TrialInput } from "./source-page-model";

export function TrialLine({
  result,
  error,
  isPending,
  labels,
  onTry,
}: {
  result: TrialInput | null;
  error: string | null;
  isPending: boolean;
  /** Rule key → its name. */
  labels: ReadonlyMap<string, string>;
  onTry: () => void;
}) {
  const t = useT(SOURCE_CATALOGS);
  const view = result ? trialView(result, labels, t("trial.byMapping")) : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Button
        size="sm"
        variant="light"
        radius="md"
        isLoading={isPending}
        onPress={onTry}
      >
        {t("in.try")}
      </Button>
      {error ? (
        <div role="alert" className="text-[12px] text-status-down">
          <p>{t("in.tryFailed")}</p>
          {readableError(error) && (
            <p className="text-foreground/65">{readableError(error)}</p>
          )}
        </div>
      ) : view ? (
        <p className="text-[12px] text-foreground/85" aria-live="polite">
          {t("trial.line", {
            read: view.read,
            comeIn: view.comeIn,
            skipped: view.skipped,
          })}
          {view.parts.length > 0 &&
            ` (${view.parts.map((p) => `${p.n} ${p.label}`).join(", ")})`}
        </p>
      ) : null}
    </div>
  );
}
