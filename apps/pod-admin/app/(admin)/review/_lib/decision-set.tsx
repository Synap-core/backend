"use client";

/**
 * `/review?decisions=<a>,<b>,…`: a set of an AI's proposed decisions handed
 * over as ONE link, for the person to accept in one press (the sibling of
 * `?ids=`, the review set of requests).
 *
 * This screen renders ONE set of decisions so the reader can accept them.
 *
 * No door of its own: the press is `entities.updateMany`, which writes each
 * item through `entities.update`, the door a decision's own page accepts
 * through (`next-step.tsx`), as the signed-in person and bound to the status
 * this page read (`expectedStatus`). The link carries no authority: it only
 * names what is read, and what is accepted is exactly the rows drawn here,
 * so an id that is not a decision, or no longer proposed, is never sent.
 * Accepting a decision asks for no proof of presence there, so none here.
 */

import { useState } from "react";
import Link from "next/link";
import { TRPCClientError } from "@trpc/client";
import { Button } from "@heroui/react";
import { Check } from "lucide-react";
import { trpc } from "../../../../lib/trpc";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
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
import { reviewSetOf } from "./review-rows";

const CATALOGS = { en, fr };
const DECISION = "decision";
/** The status a decision waits for the person in (`proposed-decisions.ts`). */
const PROPOSED = "proposed";
/** Rows drawn before "Show all". */
const ROW_CAP = 8;

/** The fields of an `entities.get` entity read here (the wire says `any`). */
interface DecisionEntity {
  id: string;
  type: string;
  title: string | null;
  status?: string | null;
  properties?: Record<string, unknown> | null;
}

export function DecisionSetPage({ param }: { param: string }) {
  const t = useT(CATALOGS);
  const { ids, ignored } = reviewSetOf(param) ?? { ids: [], ignored: 0 };
  return (
    <PageShell>
      <PageHeader
        title={t("decisions.title")}
        description={t("decisions.description")}
      />
      <div className="flex flex-col gap-3">
        {ignored > 0 && (
          <p className="type-meta text-foreground/65">
            {t("decisions.ignored", { n: ignored })}
          </p>
        )}
        {ids.length === 0 ? (
          <ResourceRowEmpty message={t("decisions.noIds")} />
        ) : (
          <DecisionSet ids={ids} />
        )}
      </div>
    </PageShell>
  );
}

function DecisionSet({ ids }: { ids: readonly string[] }) {
  const t = useT(CATALOGS);
  const utils = trpc.useUtils();
  const [all, setAll] = useState(false);
  // The press asks once, in a sentence, before it writes N decisions.
  const [confirming, setConfirming] = useState(false);
  // How many one press accepted, when every one of them was written.
  const [receipt, setReceipt] = useState<number | null>(null);
  const [failures, setFailures] = useState<
    Array<{ id: string; title: string; error: string }>
  >([]);
  const lifecycle = trpc.lifecycle.get.useQuery(
    { profileSlug: DECISION },
    { retry: false, staleTime: 60_000 }
  );
  const reads = trpc.useQueries((q) =>
    ids.map((id) => q.entities.get({ id }, { retry: false, staleTime: 15_000 }))
  );
  const accept = trpc.entities.updateMany.useMutation();

  // Not found (deleted, or not the reader's to see) is an answer; any other
  // error is a failed read, never "nothing waits".
  const failed = reads.filter(
    (r) => r.error && r.error.data?.code !== "NOT_FOUND"
  );
  const readError = lifecycle.error ?? failed[0]?.error ?? null;
  useReauthOnUnauthorized(readError);
  if (lifecycle.isLoading || reads.some((r) => r.isLoading))
    return <ResourceRowSkeleton count={5} />;

  const property = lifecycle.data?.property;
  const accepted = lifecycle.data?.options.find(
    (o) => o.humanOnly === true && o.category === "done"
  )?.key;
  const waiting = reads.flatMap((r) => {
    const e = r.data?.entity as DecisionEntity | undefined;
    if (!e || !property || e.type !== DECISION) return [];
    return (e.status ?? e.properties?.[property]) === PROPOSED ? [e] : [];
  });
  const gone = ids.length - waiting.length - failed.length;
  const nameOf = (e: DecisionEntity) =>
    e.title?.trim() || t("decisions.untitled");

  async function acceptAll() {
    if (!property || !accepted) return;
    const sent = waiting;
    setConfirming(false);
    setReceipt(null);
    try {
      const res = await accept.mutateAsync({
        items: sent.map((e) => ({
          id: e.id,
          patch: {
            properties: { [property]: accepted },
            expectedStatus: PROPOSED,
          },
        })),
      });
      // Counted from what the pod says it wrote, never from what was sent.
      const applied = new Set(res.applied);
      const why = new Map(
        [...res.denied, ...res.skipped].map((r) => [r.id, r.reason])
      );
      const left = sent.filter((e) => !applied.has(e.id));
      setFailures(
        left.map((e) => ({
          id: e.id,
          title: nameOf(e),
          error: personError({ message: why.get(e.id) ?? "" }),
        }))
      );
      const n = sent.length - left.length;
      setReceipt(n > 0 && left.length === 0 ? n : null);
      showReceipt({
        title:
          n === 0
            ? t("decisions.none")
            : left.length === 0
              ? t("decisions.done", { n })
              : t("decisions.some", { n, sent: sent.length }),
        tone: n === 0 ? "danger" : left.length === 0 ? "success" : "default",
        undo: false,
      });
    } catch (err) {
      if (err instanceof TRPCClientError && redirectToLoginIfUnauthorized(err))
        return;
      // The old list no longer describes this press; the re-read below lists
      // what still waits. Some may be written already: never "nothing changed".
      setFailures([]);
      showReceipt({
        title: t("decisions.failed"),
        description: personError(err, t("decisions.failedHint")),
        tone: "danger",
        undo: false,
      });
    }
    // Read again even after an error: part of the set may have been written.
    void utils.entities.get.invalidate();
    void utils.lifecycle.statusOf.invalidate();
    void utils.signals.invalidate();
  }

  const shown = all ? waiting : waiting.slice(0, ROW_CAP);
  const receiptShown =
    receipt !== null && waiting.length === 0 && failures.length === 0;
  // Accept all acts on every decision named; with some unread it would
  // silently leave them out, so it is not offered until all are read.
  const canAccept = waiting.length > 0 && !!accepted && !readError;
  return (
    <SectionCard
      variant="flat"
      title={
        receiptShown
          ? t("decisions.title")
          : t("decisions.heading", { n: waiting.length })
      }
      hideTitle={receiptShown}
      actions={
        canAccept &&
        !confirming && (
          <Button
            size="sm"
            radius="md"
            color="primary"
            className="max-sm:h-10"
            startContent={<Check className="h-4 w-4" aria-hidden />}
            isLoading={accept.isPending}
            onPress={() => setConfirming(true)}
          >
            {t("decisions.accept", { n: waiting.length })}
          </Button>
        )
      }
    >
      {readError && (
        <ResourceRowError
          message={t("decisions.failedRead")}
          onRetry={() => {
            if (lifecycle.error) void lifecycle.refetch();
            for (const r of failed) void r.refetch();
          }}
        />
      )}
      {confirming && canAccept && (
        <div
          role="group"
          aria-label={t("decisions.accept", { n: waiting.length })}
          className="flex flex-col gap-2"
        >
          <p className="type-caption text-foreground">
            {t("decisions.confirm", { n: waiting.length })}
            {waiting.length > shown.length &&
              ` ${t("decisions.unseen", { n: waiting.length - shown.length })}`}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              radius="md"
              color="primary"
              className="max-sm:h-10"
              isLoading={accept.isPending}
              onPress={() => void acceptAll()}
            >
              {t("decisions.confirmYes", { n: waiting.length })}
            </Button>
            <Button
              size="sm"
              radius="md"
              variant="light"
              className="max-sm:h-10"
              isDisabled={accept.isPending}
              onPress={() => setConfirming(false)}
            >
              {t("decisions.cancel")}
            </Button>
          </div>
        </div>
      )}
      {!readError && waiting.length > 0 && !accepted && (
        <p className="type-meta text-foreground/65">
          {t("decisions.noAccept")}
        </p>
      )}
      {receiptShown && (
        <div className="flex flex-wrap items-center gap-2">
          <p role="status" className="type-caption text-foreground">
            {t("decisions.receipt", { n: receipt })}
          </p>
          <Button
            as={Link}
            href="/review"
            size="sm"
            radius="md"
            variant="flat"
            className="max-sm:h-10"
          >
            {t("decisions.back")}
          </Button>
        </div>
      )}
      {!readError && !receiptShown && waiting.length === 0 && (
        <ResourceRowEmpty message={t("decisions.clear")} />
      )}
      {!lifecycle.error && !receiptShown && gone > 0 && (
        <p className="type-meta text-foreground/65">
          {t("decisions.gone", { n: gone })}
        </p>
      )}
      {failures.length > 0 && (
        <div role="alert" className="flex flex-col gap-1">
          <span className="type-meta font-medium text-foreground">
            {t("decisions.notAccepted")}
          </span>
          <ul className="flex flex-col gap-0.5">
            {failures.map((f) => (
              <li key={f.id} className="type-meta text-status-down">
                {f.title}: {f.error}
              </li>
            ))}
          </ul>
        </div>
      )}
      <ul className="flex flex-col">
        {shown.map((e) => (
          <li
            key={e.id}
            className="border-b border-foreground/[0.05] py-2 last:border-b-0"
          >
            <ObjectPageLink
              href={objectPage("entity", e.id) ?? ""}
              className="type-caption break-words text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground"
            >
              {nameOf(e)}
            </ObjectPageLink>
          </li>
        ))}
      </ul>
      {waiting.length > ROW_CAP && (
        <Button
          size="sm"
          variant="light"
          className="max-sm:h-10"
          onPress={() => setAll((v) => !v)}
        >
          {all ? t("list.showFewer") : t("list.showAll", { n: waiting.length })}
        </Button>
      )}
    </SectionCard>
  );
}
