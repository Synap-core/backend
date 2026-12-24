"use client";

/**
 * What updates of private spaces bring to every space: a pod admin's half,
 * answered here. It names what would be added and never the space, which the
 * admin is not in. Hidden when there is none (OMIT).
 */

import { Button } from "@heroui/react";
import { useState } from "react";
import type { PackageUpdatePart } from "@synap-core/types/package-updates";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { updateFailureOf } from "./updates-model";
import { useAnswerPart } from "./use-package-updates";

const CATALOGS = { en, fr };

export function PodParts({ parts }: { parts: readonly PackageUpdatePart[] }) {
  const t = useT(CATALOGS);
  const answer = useAnswerPart();
  const [said, setSaid] = useState<string | null>(null);

  async function onAnswer(id: string, yes: boolean) {
    setSaid(null);
    try {
      const r = await answer.mutateAsync({ id, answer: yes ? "yes" : "no" });
      setSaid(
        r.outcome === "unfinished"
          ? (r.warning ?? t("parts.failed"))
          : r.outcome === "left-out"
            ? t("parts.leftOut")
            : t(`parts.${r.outcome}`)
      );
    } catch (err) {
      setSaid(
        t(
          updateFailureOf(err) === "conflict" ? "parts.changed" : "parts.failed"
        )
      );
    }
  }

  if (parts.length === 0 && !said) return null;
  return (
    <section aria-labelledby="updates-parts">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2
          id="updates-parts"
          className="text-[14px] font-medium tracking-tight text-foreground"
        >
          {t("parts.title")}
        </h2>
        <span className="text-[12px] text-foreground/65">
          {t("parts.meta")}
        </span>
      </div>
      {said && (
        <p role="status" className="mb-2 text-[12.5px] text-foreground/75">
          {said}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {parts.map((part) => (
          <li
            key={part.id}
            className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-foreground/[0.02] p-3 ring-1 ring-inset ring-foreground/10"
          >
            <ul className="flex min-w-0 flex-1 basis-60 flex-col gap-1 text-[13px] text-foreground">
              {part.lines.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="light"
                radius="md"
                isDisabled={answer.isPending}
                onPress={() => void onAnswer(part.id, false)}
              >
                {t("parts.no")}
              </Button>
              <Button
                size="sm"
                variant="flat"
                radius="md"
                isDisabled={answer.isPending}
                onPress={() => void onAnswer(part.id, true)}
              >
                {t("parts.yes")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
