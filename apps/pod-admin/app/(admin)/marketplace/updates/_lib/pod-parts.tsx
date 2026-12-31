"use client";

/**
 * What updates of private spaces bring to every space: a pod admin's half,
 * answered here. It names what would be added and never the space, which the
 * admin is not in. "Accept" takes what nobody there touched, and what is
 * ticked of the rest: something its people removed or changed has its own box,
 * never ticked for the admin. A long list is folded: what was not shown is sent
 * as not shown, and is no answer. Hidden when there is none (OMIT).
 */

import { Button } from "@heroui/react";
import { useEffect, useRef, useState } from "react";
import type {
  AnswerPackageUpdatePartInput,
  PackageUpdatePart,
} from "@synap-core/types/package-updates";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { ChoiceBoxes } from "./choice-boxes";
import { en, fr } from "./copy";
import { typedRefusalWhyOf, updateFailureOf } from "./updates-model";
import { useAnswerPart } from "./use-package-updates";

const CATALOGS = { en, fr };
/** Boxes a part shows before "Show all". */
const BOXES_SHOWN = 4;

export function PodParts({ parts }: { parts: readonly PackageUpdatePart[] }) {
  const t = useT(CATALOGS);
  const answer = useAnswerPart();
  const [said, setSaid] = useState<string | null>(null);

  async function onAnswer(input: AnswerPackageUpdatePartInput) {
    setSaid(null);
    try {
      const r = await answer.mutateAsync(input);
      setSaid(
        r.outcome === "left-out"
          ? t("parts.leftOut")
          : r.outcome === "already-waits"
            ? t("parts.alreadyWaits")
            : t(`parts.${r.outcome}`)
      );
    } catch (err) {
      setSaid(
        typedRefusalWhyOf(err) ??
          t(
            updateFailureOf(err) === "conflict"
              ? "parts.changed"
              : "parts.failed"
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
  onAnswer: (input: AnswerPackageUpdatePartInput) => Promise<void>;
}) {
  const t = useT(CATALOGS);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const choices = part.choices?.filter((c) => !c.saidNo) ?? [];
  const refused = part.choices?.filter((c) => c.saidNo) ?? [];
  const [unfolded, setUnfolded] = useState(false);
  const [all, setAll] = useState(choices.length <= BOXES_SHOWN);
  const shown = all ? choices : choices.slice(0, BOXES_SHOWN);
  // Only what was on the page can be a no: the rest is still asked.
  const shownItems = [...shown, ...(unfolded ? refused : [])].map((c) => c.id);
  // "Show all" goes once pressed: the keyboard goes on at the first new box.
  const boxes = useRef<HTMLDivElement>(null);
  const [openedAll, setOpenedAll] = useState(false);
  useEffect(() => {
    if (openedAll)
      boxes.current
        ?.querySelectorAll<HTMLInputElement>("input")
        [BOXES_SHOWN]?.focus();
  }, [openedAll]);
  return (
    <li className="flex flex-wrap items-end justify-between gap-3 rounded-lg bg-foreground/[0.02] p-3 ring-1 ring-inset ring-foreground/10">
      <div ref={boxes} className="flex min-w-0 flex-1 basis-60 flex-col gap-3">
        {part.lines.length > 0 && (
          <ul className="flex flex-col gap-1 type-caption text-foreground">
            {part.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
        <ChoiceBoxes
          title={t("parts.choices")}
          reaches={t("space.reaches")}
          foldTitle={(n) => t("space.saidNo", { n })}
          onUnfold={() => setUnfolded(true)}
          more={
            !all && (
              <Button
                size="sm"
                variant="light"
                radius="md"
                className="w-fit"
                isDisabled={busy}
                onPress={() => {
                  setAll(true);
                  setOpenedAll(true);
                }}
              >
                {t("parts.showAll", { n: choices.length })}
              </Button>
            )
          }
          choices={[...shown, ...refused]}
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
          onPress={() =>
            void onAnswer({ id: part.id, answer: "no", shownItems })
          }
        >
          {t("parts.no")}
        </Button>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isDisabled={busy}
          onPress={() =>
            void onAnswer({
              id: part.id,
              answer: "yes",
              // One refused since, in a closed fold, is not theirs to send.
              acceptItems: shownItems.filter((id) => ticked.has(id)),
              shownItems,
            })
          }
        >
          {t("parts.yes")}
        </Button>
      </div>
    </li>
  );
}
