"use client";

/**
 * A skill a person opened to every space: who, when, from where, and Undo for
 * a person who may (`skills.opening`). Drawn on the skill's own page and on
 * the receipt of the update that opened it. Nothing for any other skill, and
 * nothing for a reader who may not know.
 */

import { Button } from "@heroui/react";
import { useState } from "react";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { formatRelative, readableError } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { KNOWHOW_CATALOGS } from "./copy";

/** The skill a box "can be used in every space" was about (PURE). */
export function openedSkillOf(choiceId: string): string | null {
  return /^reach:([^:]+):scope:pod$/.exec(choiceId)?.[1] ?? null;
}

export function SkillOpened({ skillId }: { skillId: string }) {
  const t = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const opening = trpc.skills.opening.useQuery(
    { id: skillId },
    { retry: false }
  );
  const [undone, setUndone] = useState<string | null>(null);
  const undo = trpc.skills.undoOpening.useMutation({
    onSuccess: async () => {
      setUndone(opening.data?.skillName ?? "");
      await Promise.all([
        utils.skills.opening.invalidate({ id: skillId }),
        utils.skills.get.invalidate({ id: skillId }),
        utils.skills.list.invalidate(),
      ]);
    },
  });
  if (undone !== null)
    return (
      <p role="status" className="text-[13px] text-foreground/75">
        {t("opened.undone", { name: undone })}
      </p>
    );
  if (opening.isError)
    return (
      <ResourceRowError
        compact
        message={t("opened.failed")}
        onRetry={() => void opening.refetch()}
      />
    );
  const o = opening.data;
  if (!o) return null;
  const spaces = [
    ...o.spaces.map((s) => s.name),
    ...(o.privateSpaces > 0
      ? [t("opened.private", { n: o.privateSpaces })]
      : []),
  ].join(", ");
  return (
    <section className="flex flex-col gap-1">
      <p className="text-[13px] text-foreground">
        {t("opened.line", {
          who: o.by.name ?? t("opened.someone"),
          name: o.skillName,
          when: formatRelative(new Date(o.at).toISOString(), { empty: "" }),
        })}
      </p>
      {o.mayUndo && (
        <>
          <p className="text-[12.5px] text-foreground/65">
            {t("opened.before", {
              own: o.own ? "yes" : spaces ? "no" : "none",
              spaces,
            })}
          </p>
          {undo.error && (
            <p role="alert" className="text-[12.5px] text-status-down">
              {readableError(undo.error.message) ?? t("opened.undoFailed")}
            </p>
          )}
          <div>
            <Button
              size="sm"
              radius="md"
              variant="flat"
              isLoading={undo.isPending}
              onPress={() => undo.mutate({ id: skillId })}
            >
              {t("opened.undo")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}
