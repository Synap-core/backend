"use client";

/**
 * An ask about a RUNBOOK kept by name (a knowledge key), on the review card:
 * which key, in which space (or every space), and what it says, the value it
 * replaces above the new one for a change. Every agent recalls a runbook, so
 * the reviewer reads the words, not a field diff.
 *
 * Read from the shared reading (`knowledgeKeyRequestView`,
 * `@synap-core/types/proposals/readings`), never from the raw payload.
 */

import { Archive, BookOpen } from "lucide-react";
import type {
  KnowledgeKeyExcerpt,
  KnowledgeKeyRequestView,
} from "@synap-core/types/proposals/readings";
import { proposalPageT } from "./copy";

function Excerpt({
  label,
  value,
}: {
  label: string;
  value: KnowledgeKeyExcerpt;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <span className="type-meta text-foreground/70">{label}</span>
      <p className="whitespace-pre-wrap break-words rounded-md bg-foreground/5 p-3 type-body text-foreground">
        {value.text}
      </p>
    </div>
  );
}

export function KnowledgeKeyRequest({
  request,
}: {
  request: KnowledgeKeyRequestView;
}) {
  const t = proposalPageT();
  const Icon = request.act === "archive" ? Archive : BookOpen;
  const heading =
    request.act === "create"
      ? t("knowledgeKey.create", { key: request.key })
      : request.act === "update"
        ? t("knowledgeKey.update", { key: request.key })
        : t("knowledgeKey.archive", { key: request.key });
  const where = request.podWide
    ? t("knowledgeKey.podWide")
    : request.spaceName
      ? t("knowledgeKey.space", { space: request.spaceName })
      : null;
  // A create says its value; an archive, the value it retires.
  const says =
    request.act === "update" ? null : (request.value ?? request.before);
  return (
    <div
      data-knowledge-key-request={request.act}
      className="flex flex-col gap-3"
    >
      <p className="flex min-w-0 items-center gap-2 type-row-title font-medium text-foreground">
        <Icon aria-hidden className="h-4 w-4 shrink-0 text-foreground/70" />
        <span className="min-w-0 break-words">{heading}</span>
      </p>
      {where && <p className="type-meta text-foreground/80">{where}</p>}
      {request.act === "update" && request.before && (
        <Excerpt label={t("knowledgeKey.before")} value={request.before} />
      )}
      {request.act === "update" && request.value && (
        <Excerpt label={t("knowledgeKey.after")} value={request.value} />
      )}
      {says && <Excerpt label={t("knowledgeKey.says")} value={says} />}
    </div>
  );
}
