"use client";

/**
 * Ownership: the reader owns the pod (nobody else is shown this page), and
 * may name who will own it next; while a change waits, its row stands in for
 * the button (one at a time, `workspaces.changeOwner`).
 */
import { Button, useDisclosure } from "@heroui/react";
import { Crown } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../../lib/auth-redirect";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../lib/trpc";
import { useOperatorEmail } from "../../../components/admin-shell";
import { en as shellEn, fr as shellFr } from "../../../components/copy";
import { PageHeader, PageShell } from "../../../components/page-header";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../../components/resource-row";
import { SectionCard } from "../../../components/section-card";
import { en, fr } from "./copy";
import { ChangeOwnerModal, PendingOwnerChange } from "./owner-change";

const CATALOGS = { en, fr };
const SHELL = { en: shellEn, fr: shellFr };

export function OwnershipView() {
  const t = useT(CATALOGS);
  const shell = useT(SHELL);
  const router = useRouter();
  const email = useOperatorEmail();
  const dialog = useDisclosure();
  const read = trpc.workspaces.ownerChange.useQuery(undefined, {
    staleTime: 30_000,
    retry: false,
  });
  // Not the owner, said by the pod: a refusal, never a failed read. The same
  // words as the page's own redirect (`page.tsx`).
  const notOwner = read.data?.isOwner === false;
  const refused = notOwner || read.error?.data?.code === "FORBIDDEN";
  useEffect(() => {
    if (refused) router.replace(`/forbidden${notOwner ? "?for=owner" : ""}`);
    else if (read.error) redirectToLoginIfUnauthorized(read.error);
  }, [refused, notOwner, read.error, router]);

  return (
    <PageShell width="personal">
      <PageHeader
        title={shell("settings.page.ownership")}
        description={t("description")}
      />
      <SectionCard title={t("owner.title")}>
        {read.isError && !refused ? (
          <ResourceRowError
            message={t("owner.read.failed")}
            onRetry={() => void read.refetch()}
          />
        ) : !read.data || refused ? (
          <ResourceRowSkeleton count={1} />
        ) : (
          <div className="-mx-2 divide-y divide-foreground/[0.05]">
            <ResourceRow
              Icon={Crown}
              primary={email ?? t("owner.you")}
              secondary={t("owner.line")}
              wrap
              actions={
                read.data.pending ? undefined : (
                  <Button
                    size="sm"
                    variant="flat"
                    radius="md"
                    onPress={dialog.onOpen}
                  >
                    {t("owner.change")}
                  </Button>
                )
              }
            />
            {read.data.pending ? (
              <PendingOwnerChange pending={read.data.pending} />
            ) : null}
          </div>
        )}
      </SectionCard>
      <ChangeOwnerModal isOpen={dialog.isOpen} onClose={dialog.onClose} />
    </PageShell>
  );
}
