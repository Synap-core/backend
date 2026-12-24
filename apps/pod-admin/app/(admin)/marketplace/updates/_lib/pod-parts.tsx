"use client";

/**
 * What updates of private spaces bring to every space: a pod admin's half,
 * answered here. It names what would be added and never the space, which the
 * admin is not in. "Accept" takes what nobody there touched, and what is
 * ticked of the rest: something its people removed or changed has its own box,
 * never ticked for the admin. Hidden when there is none (OMIT).
 */

import { Button } from "@heroui/react";
import { useState } from "react";
import type { PackageUpdatePart } from "@synap-core/types/package-updates";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { ChoiceBoxes } from "./choice-boxes";
import { en, fr } from "./copy";
import { updateFailureOf } from "./updates-model";
import { useAnswerPart } from "./use-package-updates";

const CATALOGS = { en, fr };

export function PodParts({ parts }: { parts: readonly PackageUpdatePart[] }) {
  const t = useT(CATALOGS);
  const answer = useAnswerPart();
  const [said, setSaid] = useState<string | null>(null);

  async function onAnswer(id: string, acceptItems: string[] | null) {
    setSaid(null);
    try {
      const r = await answer.mutateAsync(
        acceptItems ? { id, answer: "yes", acceptItems } : { id, answer: "no" }
      );
      setSaid(
        r.outcome === "left-out"
          ? t("parts.leftOut")
          : r.outcome === "already-waits"
            ? t("parts.alreadyWaits")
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
          className="type-row-title font-medium tracking-tight text-foreground"
        >
          {t("parts.title")}
        </h2>
        <span className="type-meta text-foreground/65">{t("parts.meta")}</span>
      </div>
      {said && (
        <p role="status" className="mb-2 type-caption text-foreground/75">
          {said}
        </p>
      )}
      <ul className="flex flex-col gap-2">
        {parts.map((part) => (
          // Changed since: another part, its boxes start again.
          <Part
            key={part.id}
            part={part}
            busy={answer.isPending}
            onAnswer={onAnswer}
          />
        ))}
      </ul>
    </section>
  );
}

function Part({
  part,
  busy,
  onAnswer,
}: {
  part: PackageUpdatePart;
  busy: boolean;
  /** The ticked boxes with a yes; null = none of it. */
  onAnswer: (id: string, acceptItems: string[] | null) => Promise<void>;
}) {
  const t = useT(CATALOGS);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  return (
    <li className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-foreground/[0.02] p-3 ring-1 ring-inset ring-foreground/10">
      <div className="flex min-w-0 flex-1 basis-60 flex-col gap-3">
        {part.lines.length > 0 && (
          <ul className="flex flex-col gap-1 type-caption text-foreground">
            {part.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <ChoiceBoxes
          title={t("parts.choices")}
          choices={part.choices}
          ticked={ticked}
          disabled={busy}
          onTick={(id, on) =>
            setTicked((prev) => {
              const next = new Set(prev);
              if (on) next.add(id);
              else next.delete(id);
              return next;
            })
          }
        />
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          variant="light"
          radius="md"
          isDisabled={busy}
          onPress={() => void onAnswer(part.id, null)}
        >
          {t("parts.no")}
        </Button>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isDisabled={busy}
          onPress={() => void onAnswer(part.id, [...ticked])}
        >
          {t("parts.yes")}
        </Button>
      </div>
    </li>
  );
}
