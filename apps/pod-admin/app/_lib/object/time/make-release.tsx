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
import { readableError } from "../../../../lib/format";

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
    return {
      headline: t("release.refused"),
      detail: readableError(error.message) ?? null,
    };
  // The version is already a release (with another label): the pod's own
  // sentence says which. Asking again can never succeed.
  if (error.data?.code === "CONFLICT")
    return {
      headline: t("release.conflict"),
      detail: readableError(error.message) ?? null,
    };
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
  onRead,
  size = "sm",
  mark = false,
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
  /** Read the release this version already is (offered on a conflict). */
  onRead?: (versionId: string) => void;
  size?: "sm" | "md";
  /** The flag alone (the end of the version line): its words are its name. */
  mark?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const utils = trpc.useUtils();
  const promote = trpc.documents.versions.promote.useMutation();
  const failure = releaseFailure(promote.error, t);
  const conflict = promote.error?.data?.code === "CONFLICT";
  // A refusal and a conflict are the pod's answer: asking again changes nothing.
  const refused = promote.error?.data?.code === "FORBIDDEN" || conflict;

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
          // The door returns the existing release when the version already is
          // one (`newRelease: false`): say so, never "made".
          addToast({
            title: t(made.newRelease ? "release.made" : "release.already", {
              n: made.releaseNumber,
            }),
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
        variant={mark ? "light" : "flat"}
        radius="full"
        isIconOnly={mark}
        data-make-release={versionId}
        aria-label={t("release.make.aria", { n: nextNumber, name })}
        title={mark ? t("line.release") : undefined}
        startContent={
          mark ? undefined : <Flag aria-hidden className="h-3.5 w-3.5" />
        }
        onPress={() => setOpen(true)}
      >
        {mark ? (
          <Flag aria-hidden className="h-3.5 w-3.5" />
        ) : (
          t("release.make")
        )}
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
        confirmLabel={
          failure && !refused ? t("release.retry") : t("release.make")
        }
        confirmColor="primary"
        isPending={promote.isPending}
        isConfirmDisabled={refused}
        cancelLabel={conflict ? t("release.close") : t("release.cancel")}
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
              data-release-failure={
                conflict ? "conflict" : refused ? "refused" : "failed"
              }
              className="flex flex-col gap-1 type-meta"
            >
              <p className="font-medium text-foreground">{failure.headline}</p>
              {failure.detail && (
                <p className="text-foreground/70">{failure.detail}</p>
              )}
              {conflict && onRead && (
                <Button
                  size="sm"
                  variant="light"
                  radius="full"
                  className="self-start"
                  data-release-read={versionId}
                  onPress={() => {
                    close();
                    onRead(versionId);
                  }}
                >
                  {t("release.read")}
                </Button>
              )}
            </div>
          )}
        </div>
      </ConfirmModal>
    </>
  );
}
