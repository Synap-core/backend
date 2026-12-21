"use client";

/**
 * "Who is this pod for?" (R4 wave 1): personal, or a team or company pod.
 * Every AI connected to the pod reads it first (`podScopeText`, the MCP
 * instructions' first line and orient's `startHere.pod`). Read with
 * `podPurpose.get`, saved with `podPurpose.set`: a pod admin's act, in
 * person. One form, two places: Settings (`PodPurposeCard`) and the
 * onboarding start, where it saves on its own and never blocks Continue.
 *
 * Unset, the pod's facts suggest a choice (a handed-over pod: team); it is
 * pre-selected and said to be a suggestion. Nothing is set until Save.
 */
import { Button, Input, Radio, RadioGroup, addToast } from "@heroui/react";
import type { PodPurposeKind } from "@synap-core/types/pod-purpose";
import { TRPCClientError } from "@trpc/client";
import { useEffect, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../lib/auth-redirect";
import { useT } from "../../../lib/i18n/locale-provider";
import { trpc } from "../../../lib/trpc";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function PodPurposeForm({
  source,
}: {
  /** Where it is set: pod admin's Settings, or the onboarding start. */
  source: "admin" | "onboarding";
}) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const read = trpc.podPurpose.get.useQuery(undefined, { staleTime: 30_000 });
  const [kind, setKind] = useState<PodPurposeKind | null>(null);
  const [name, setName] = useState("");
  const [touched, setTouched] = useState(false);

  // The stored purpose (or the suggestion) fills the form once it is read.
  useEffect(() => {
    if (!read.data || touched) return;
    setKind(read.data.purpose?.kind ?? read.data.suggested ?? null);
    setName(read.data.purpose?.subject?.name ?? "");
  }, [read.data, touched]);

  const save = trpc.podPurpose.set.useMutation({
    onSuccess: (res) => {
      utils.podPurpose.get.setData(undefined, res);
      setTouched(false);
      addToast({ title: t("saved"), color: "success" });
    },
    onError: (err) => {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      addToast({
        title: t("notSaved"),
        description: err.message,
        color: "danger",
      });
    },
  });

  if (read.isError) {
    return (
      <p className="flex items-center gap-2 text-[12px] text-status-down">
        {t("failed")}
        <button
          type="button"
          className="min-h-10 font-medium text-primary underline-offset-2 hover:underline"
          onClick={() => void read.refetch()}
        >
          {t("retry")}
        </button>
      </p>
    );
  }
  if (!read.data) {
    return <div className="h-16 rounded bg-foreground/[0.04] shimmer-pulse" />;
  }

  const canManage = read.data.canManage;
  const nameMissing = kind === "team" && !name.trim();
  const unchanged =
    read.data.purpose !== null &&
    kind === read.data.purpose.kind &&
    name.trim() === (read.data.purpose.subject?.name ?? "");

  return (
    <div className="flex flex-col gap-3">
      <RadioGroup
        aria-label={t("title")}
        value={kind ?? ""}
        isDisabled={!canManage || save.isPending}
        onValueChange={(v) => {
          setTouched(true);
          setKind(v as PodPurposeKind);
        }}
      >
        <Radio value="personal" description={t("kind.personal.line")}>
          {t("kind.personal")}
        </Radio>
        <Radio value="team" description={t("kind.team.line")}>
          {t("kind.team")}
        </Radio>
      </RadioGroup>
      {kind === "team" && (
        <Input
          size="sm"
          className="max-w-[20rem]"
          label={t("subject.label")}
          placeholder={t("subject.placeholder")}
          value={name}
          isDisabled={!canManage || save.isPending}
          maxLength={80}
          onValueChange={(v) => {
            setTouched(true);
            setName(v);
          }}
          isInvalid={touched && nameMissing}
          errorMessage={t("subject.required")}
        />
      )}
      {read.data.purpose === null && read.data.suggested && !touched && (
        <p className="text-[12px] text-foreground/65">{t("suggested")}</p>
      )}
      {canManage ? (
        <div>
          <Button
            size="sm"
            color="primary"
            radius="md"
            isDisabled={!kind || nameMissing || unchanged}
            isLoading={save.isPending}
            onPress={() =>
              kind &&
              save.mutate({
                kind,
                subjectName: kind === "team" ? name : null,
                source,
              })
            }
          >
            {t("save")}
          </Button>
        </div>
      ) : (
        <p className="text-[12px] text-foreground/65">{t("adminOnly")}</p>
      )}
    </div>
  );
}
