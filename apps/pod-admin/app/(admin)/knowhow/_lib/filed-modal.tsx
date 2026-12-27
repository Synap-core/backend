"use client";

/**
 * A write the pod filed for approval: ONE state for New, Edit, Delete and
 * Archive, with its one door (Requests). It replaces the form or the confirm,
 * so a second press cannot file a second request.
 */

import { useRouter } from "next/navigation";
import { navHref } from "../../../../lib/console-nav";
import { useT } from "../../../../lib/i18n/locale-provider";
import { KNOWHOW_CATALOGS } from "../../../_lib/knowhow/copy";
import { FormModal } from "../../components/form-modal";

export function FiledModal({
  title,
  message,
  onClose,
}: {
  title: string;
  message: string;
  onClose: () => void;
}) {
  const t = useT(KNOWHOW_CATALOGS);
  const router = useRouter();
  return (
    <FormModal
      title={title}
      submitLabel={t("create.openRequests")}
      isPending={false}
      canSubmit
      error={null}
      onSubmit={() => router.push(navHref("review"))}
      onClose={onClose}
    >
      <p className="type-caption text-foreground/80" role="status">
        {message}
      </p>
    </FormModal>
  );
}
