"use client";

/**
 * Renew a rule that has a date (`skills.renewRule`): a new date, or none. The
 * one door, drawn on an ended rule's row and page and beside its "Until" fact.
 */

import { Button, Input } from "@heroui/react";
import { useState } from "react";
import { FormModal } from "../../(admin)/components/form-modal";
import { SegmentedChoice } from "../../(admin)/components/segmented-choice";
import { readableError } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { KNOWHOW_CATALOGS } from "./copy";

/** How far ahead the date field starts. */
const DEFAULT_DAYS = 90;

const dayString = (d: Date) =>
  [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");

/**
 * The instant a picked day means (PURE): the end of that day here, or null
 * for a day that is not after today's.
 */
export function renewUntil(day: string, now: Date = new Date()): string | null {
  const end = new Date(`${day}T23:59:59`);
  if (Number.isNaN(end.getTime()) || end.getTime() <= now.getTime())
    return null;
  return end.toISOString();
}

export function RenewRuleModal({
  ruleId,
  workspaceId,
  onClose,
}: {
  ruleId: string;
  workspaceId: string | null;
  onClose: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const utils = trpc.useUtils();
  const [mode, setMode] = useState<"date" | "none">("date");
  const [day, setDay] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + DEFAULT_DAYS);
    return dayString(d);
  });
  const [error, setError] = useState<string | null>(null);
  const renew = trpc.skills.renewRule.useMutation({
    onSuccess: async () => {
      await Promise.all([
        utils.skills.list.invalidate(),
        utils.knowhow.overview.invalidate(),
        utils.skills.get.invalidate({ id: ruleId }),
        utils.skills.getRule.invalidate(),
        utils.knowhow.reachesNow.invalidate({ skillId: ruleId }),
      ]);
      onClose();
    },
    onError: (err) => setError(readableError(err.message) ?? t("renew.failed")),
  });
  const until = mode === "date" ? renewUntil(day) : null;
  return (
    <FormModal
      title={t("renew.title")}
      submitLabel={t("renew.action")}
      isPending={renew.isPending}
      canSubmit={mode === "none" || until !== null}
      error={error}
      onSubmit={() => {
        setError(null);
        renew.mutate({
          id: ruleId,
          ...(workspaceId ? { workspaceId } : {}),
          expiresAt: until,
        });
      }}
      onClose={onClose}
    >
      <SegmentedChoice
        radio
        ariaLabel={t("renew.title")}
        active={mode}
        onSelect={setMode}
        options={[
          { key: "date", label: t("renew.untilDate") },
          { key: "none", label: t("renew.noEnd") },
        ]}
      />
      {mode === "date" && (
        <Input
          type="date"
          aria-label={t("renew.untilDate")}
          value={day}
          min={dayString(new Date())}
          onValueChange={setDay}
          size="sm"
          radius="md"
          variant="bordered"
        />
      )}
    </FormModal>
  );
}

export function RenewRuleButton({
  ruleId,
  workspaceId,
  primary = false,
}: {
  ruleId: string;
  workspaceId: string | null;
  primary?: boolean;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        size="sm"
        radius="md"
        color={primary ? "primary" : "default"}
        variant={primary ? "solid" : "flat"}
        onPress={() => setOpen(true)}
      >
        {t("renew.action")}
      </Button>
      {open && (
        <RenewRuleModal
          ruleId={ruleId}
          workspaceId={workspaceId}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
