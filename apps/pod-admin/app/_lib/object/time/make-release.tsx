"use client";

/**
 * "Make release": a person marks a saved version of a document as its next
 * release (`documents.versions.promote`, versions plan b24e4f1a). The pod
 * decides who may (a manager of the document's space; never an agent): this
 * file holds no copy of that rule. The action is offered to whoever may edit
 * the document, and when the pod refuses, the refusal is said in words, its
 * reason the pod's own, with nothing released.
 *
 * The confirm says what happens and what does not: the release is made from
 * this saved version, it never changes the working copy, and it stays (the
 * pod forbids changing or deleting a release). A label is optional.
 */

import { useState } from "react";
import { Button, Input, addToast } from "@heroui/react";
import { Flag } from "lucide-react";
import type { TFunction } from "@synap-core/types/i18n";
import { trpc } from "../../../../lib/trpc";
import { ConfirmModal } from "../../../(admin)/components/confirm-modal";
import type { en } from "./copy";

type T = TFunction<typeof en>;

/** What the release is made from, as the confirm says it. */
export type ReleaseSource =
  { kind: "working"; savedWhen: string } | { kind: "draft" };

/** The longest label the pod keeps (`RELEASE_LABEL_MAX`). */
const LABEL_MAX = 200;

/** The refusal the person reads: the pod's reason under our sentence. */
export function releaseFailure(
  error: { message?: string; data?: { code?: string } | null } | null,
  t: T
): { headline: string; detail: string | null } | null {
  if (!error) return null;
  if (error.data?.code === "FORBIDDEN")
    return { headline: t("release.refused"), detail: error.message || null };
  return { headline: t("release.failed"), detail: null };
}

export function MakeRelease({
  documentId,
  versionId,
  nextNumber,
  source,
  name,
  t,
  onMade,
  size = "sm",
}: {
  documentId: string;
  /** The saved row the release marks. */
  versionId: string;
  nextNumber: number;
  source: ReleaseSource;
  /** What is released, in words ("the working copy"), for the button's name. */
  name: string;
  t: T;
  /** The release landed: the row it marked. */
  onMade?: (versionId: string) => void;
  size?: "sm" | "md";
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const utils = trpc.useUtils();
  const promote = trpc.documents.versions.promote.useMutation();
  const failure = releaseFailure(promote.error, t);
  const refused = promote.error?.data?.code === "FORBIDDEN";

  const close = () => {
    if (promote.isPending) return;
    setOpen(false);
    setLabel("");
    promote.reset();
  };

  const confirm = () => {
    promote.mutate(
      { documentId, versionId, label: label.trim() || null },
      {
        onSuccess: (made) => {
          setOpen(false);
          setLabel("");
          addToast({
            title: t("release.made", { n: made.releaseNumber }),
            color: "default",
          });
          void utils.documents.versions.list.invalidate({ documentId });
          void utils.documents.getAt.invalidate({ documentId });
          onMade?.(made.versionId);
        },
      }
    );
  };

  return (
    <>
      <Button
        size={size}
        variant="flat"
        radius="full"
        data-make-release={versionId}
        aria-label={t("release.make.aria", { n: nextNumber, name })}
        startContent={<Flag aria-hidden className="h-3.5 w-3.5" />}
        onPress={() => setOpen(true)}
      >
        {t("release.make")}
      </Button>
      <ConfirmModal
        isOpen={open}
        onClose={close}
        onConfirm={confirm}
        title={t("release.confirm.title", { n: nextNumber })}
        consequence={
          <div className="flex flex-col gap-1.5">
            <p>
              {source.kind === "working"
                ? t("release.confirm.working", {
                    n: nextNumber,
                    when: source.savedWhen,
                  })
                : t("release.confirm.draft", { n: nextNumber })}
            </p>
            <p>{t("release.confirm.permanent")}</p>
          </div>
        }
        // A refusal is the pod's answer: asking again changes nothing.
        confirmLabel={
          failure && !refused ? t("release.retry") : t("release.make")
        }
        confirmColor="primary"
        isPending={promote.isPending}
        isConfirmDisabled={refused}
        cancelLabel={t("release.cancel")}
      >
        <div className="flex flex-col gap-3">
          <Input
            size="sm"
            label={t("release.label")}
            description={t("release.label.hint")}
            value={label}
            maxLength={LABEL_MAX}
            onValueChange={setLabel}
            isDisabled={promote.isPending || refused}
          />
          {failure && (
            <div
              role="alert"
              data-release-failure={refused ? "refused" : "failed"}
              className="flex flex-col gap-1 text-[12.5px]"
            >
              <p className="font-medium text-foreground">{failure.headline}</p>
              {failure.detail && (
                <p className="text-foreground/70">{failure.detail}</p>
              )}
            </div>
          )}
        </div>
      </ConfirmModal>
    </>
  );
}
