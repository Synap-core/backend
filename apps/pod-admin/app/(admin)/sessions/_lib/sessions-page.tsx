"use client";

import Link from "next/link";
import { resolveSessionTitle } from "@synap-core/types/focus-sessions";
import { trpc } from "../../../../lib/trpc";
import { isUuid } from "../../../../lib/format";
import { BranchLevel } from "../../../_lib/object/views/session-branches";
import { objectViewsT } from "../../../_lib/object/views/copy";
import { PageHeader, PageShell } from "../../components/page-header";
import { ResourceRowError } from "../../components/resource-row";

const sessionHref = (id: string) => `/open/session/${encodeURIComponent(id)}`;

/** One root's branches: the session page's Sub-sessions tree, whole page. */
export function SessionsPage({ root }: { root: string }) {
  const t = objectViewsT();
  const valid = isUuid(root);
  const session = trpc.focusSessions.get.useQuery(
    { id: root },
    { enabled: valid, retry: false }
  );
  if (!valid) {
    return (
      <PageShell>
        <PageHeader title={t("session.branches.page.title")} />
        <p className="text-[13px] text-foreground/70">
          {t("session.branches.page.noRoot")}
        </p>
      </PageShell>
    );
  }
  const name = session.data
    ? resolveSessionTitle(session.data) || "Untitled session"
    : "…";
  return (
    <PageShell>
      <PageHeader
        title={t("session.branches.page.title")}
        description={t("session.branches.page.description", { root: name })}
      />
      {session.error ? (
        <ResourceRowError
          message={t("session.branches.page.rootFailed")}
          onRetry={() => void session.refetch()}
        />
      ) : (
        <>
          <p className="mb-3 text-[12.5px]">
            <Link
              href={sessionHref(root)}
              className="rounded-sm text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
            >
              {t("session.branches.page.root", { root: name })}
            </Link>
          </p>
          <BranchLevel parentId={root} hrefFor={sessionHref} />
        </>
      )}
    </PageShell>
  );
}
