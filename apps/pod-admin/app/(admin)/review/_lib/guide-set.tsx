"use client";

/**
 * `/review?guides=<package>`: the guides one package brought that are off.
 *
 * This screen renders ONE package's guides so the reader can read each one and
 * turn it on, on its own page. It turns nothing on itself: a guide goes into
 * the pod's agents, so its text is read whole first. "Leave them off" ends the
 * reminder for the ones listed; one that comes later asks again.
 */

import { Button } from "@heroui/react";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import { PageHeader, PageShell } from "../../components/page-header";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import { ObjectPageLink } from "../../../_lib/beside/beside-door";
import { objectPage } from "../../../_lib/object/content/markdown-model";
import { useReauthOnUnauthorized } from "../../../_lib/object/use-reauth";
import { personError } from "../../../_lib/person-error";
import { showReceipt } from "../../../_lib/receipt/decision-receipt-toast";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function GuideSetPage({ slug }: { slug: string }) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const read = trpc.skills.guidesOff.useQuery(
    { slug },
    { retry: false, staleTime: 0 }
  );
  const leave = trpc.skills.leaveGuidesOff.useMutation();
  useReauthOnUnauthorized(read.error);
  const pack = read.data?.pack;
  const guides = pack?.guides ?? [];

  async function leaveOff() {
    try {
      await leave.mutateAsync({ ids: guides.map((g) => g.id) });
      showReceipt({ title: t("guides.left"), tone: "success", undo: false });
    } catch (err) {
      showReceipt({
        title: t("guides.leaveFailed"),
        description: personError(err),
        tone: "danger",
        undo: false,
      });
    }
    void utils.skills.invalidate();
    void utils.signals.invalidate();
  }

  return (
    <PageShell>
      <PageHeader
        title={t("guides.title")}
        description={
          pack ? t("guides.description", { pack: pack.name }) : undefined
        }
      />
      {read.isLoading ? (
        <ResourceRowSkeleton count={3} />
      ) : read.error ? (
        <ResourceRowError
          message={t("guides.failedRead")}
          onRetry={() => void read.refetch()}
        />
      ) : guides.length === 0 ? (
        <ResourceRowEmpty message={t("guides.clear")} />
      ) : (
        <SectionCard
          variant="flat"
          title={t("guides.heading", { n: guides.length })}
          actions={
            <Button
              size="sm"
              radius="md"
              variant="flat"
              isLoading={leave.isPending}
              onPress={() => void leaveOff()}
            >
              {t("guides.leave", { n: guides.length })}
            </Button>
          }
        >
          <ul className="flex flex-col">
            {guides.map((g) => (
              <li
                key={g.id}
                className="border-b border-foreground/[0.05] py-2 last:border-b-0"
              >
                <ObjectPageLink
                  href={objectPage("skill", g.id) ?? ""}
                  className="type-caption break-words text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
                >
                  {g.name}
                </ObjectPageLink>
                {g.description && (
                  <p className="type-meta text-foreground/65">
                    {g.description}
                  </p>
                )}
              </li>
            ))}
          </ul>
          <p className="mt-2 type-meta text-foreground/65">
            {t("guides.leaveHint")}
          </p>
        </SectionCard>
      )}
    </PageShell>
  );
}
