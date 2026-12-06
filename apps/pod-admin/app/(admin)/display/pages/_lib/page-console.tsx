"use client";

/**
 * One page open in the console. Canvas: Preview (the page as its own page
 * shows it: a stored HTML page runs in its sandboxed frame, a document reads
 * as text; `DocumentContentSection`, the same as `/open/document`) and its
 * source when it has one (HTML for a page, Source for a text). Inspector:
 * Settings, Reads (what the page declared it may read: the frame read door
 * answers nothing else) and Attached to (how many objects carry it, and the
 * door to every attached surface; the list of THIS page's objects needs a
 * read the pod does not have yet).
 */
import Link from "next/link";
import { useState } from "react";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { formatRelative } from "../../../../../lib/format";
import { trpc } from "../../../../../lib/trpc";
import { openIn } from "../../../../../lib/open-in";
import { kindIcon } from "../../../../_lib/object/kind-icon";
import {
  DocumentContentSection,
  DocumentSourceBody,
  documentSource,
} from "../../../../_lib/object/content/content-block";
import { documentContent } from "../../../../_lib/object/content/document-model";
import { OpenInAppLink } from "../../../../_lib/object/open-in-app-link";
import { declaredWords } from "../../../../open/_views/cell-page-model";
import {
  InspectorFact,
  InspectorSection,
  ObjectConsole,
} from "../../_lib/console/object-console";
import { displayTabHref } from "../../_lib/display-tabs";
import { CATALOGS } from "./copy";
import type { AdminPageRow } from "./pages-model";

type PageView = "preview" | "source";
const PageIcon = kindIcon("document");

export function PageConsole({
  id,
  row,
  back,
  spaceName,
}: {
  id: string;
  /** Its row in the list, when the list holds it (its attached count). */
  row: AdminPageRow | null;
  back: { href: string; label: string };
  spaceName: (id: string | null) => string | null;
}) {
  const t = useT(CATALOGS);
  const [view, setView] = useState<PageView>("preview");
  const query = trpc.documents.get.useQuery(
    { documentId: id, format: "raw" },
    { retry: false }
  );
  const doc = query.data?.document as
    | {
        title?: string | null;
        type?: string;
        workspaceId?: string | null;
        updatedAt?: string | Date | null;
        metadata?: { reads?: unknown } | null;
      }
    | undefined;
  const title = doc?.title?.trim() || row?.title?.trim() || t("row.untitled");
  const type = doc?.type ?? row?.type ?? null;
  const content = query.isLoading
    ? null
    : documentContent(query.error, query.data);
  const source = documentSource(content);
  const showing: PageView = source ? view : "preview";
  const openInApp = <OpenInAppLink type="document" id={id} />;
  const pageHref = openIn({ kind: "object", objectKind: "document", id }).href;
  const workspaceId = doc?.workspaceId ?? row?.workspaceId ?? null;
  const reads = declaredWords(doc?.metadata?.reads);

  // The body words every state itself: loading, hidden, failed with Try again.
  const canvas =
    showing === "source" && source ? (
      <DocumentSourceBody prepared={source} openInApp={openInApp} />
    ) : (
      <DocumentContentSection
        content={content}
        openInApp={openInApp}
        measure="wide"
        frameTitle={title}
        onRetry={() => void query.refetch()}
        onShowSource={source ? () => setView("source") : undefined}
      />
    );

  return (
    <ObjectConsole<PageView>
      back={back}
      Icon={PageIcon}
      title={title}
      badge={
        row
          ? row.attachedCount > 0
            ? { kind: "healthy", label: t("attached.yes") }
            : { kind: "unknown", label: t("attached.no") }
          : null
      }
      menu={[{ key: "page", label: t("menu.openPage"), href: pageHref }]}
      views={[
        { key: "preview", label: t("view.preview") },
        ...(source
          ? [
              {
                key: "source" as const,
                label: type === "html" ? t("view.html") : t("view.source"),
              },
            ]
          : []),
      ]}
      view={showing}
      onView={setView}
      canvas={canvas}
      inspector={[
        {
          key: "settings",
          label: t("tab.settings"),
          content: (
            <InspectorSection title={t("settings.about")} defaultOpen>
              {type && (
                <InspectorFact label={t("settings.type")}>
                  {type === "html" ? t("type.html") : t("type.document")}
                </InspectorFact>
              )}
              <InspectorFact label={t("settings.space")}>
                {spaceName(workspaceId) ?? t("row.podWide")}
              </InspectorFact>
              {(doc?.updatedAt ?? row?.updatedAt) && (
                <InspectorFact label={t("settings.changed")}>
                  {formatRelative(doc?.updatedAt ?? row?.updatedAt ?? null)}
                </InspectorFact>
              )}
            </InspectorSection>
          ),
        },
        {
          key: "reads",
          label: t("tab.reads"),
          content: (
            <InspectorSection title={t("reads.title")} defaultOpen>
              {query.isLoading ? (
                <div className="h-10 animate-pulse rounded-lg bg-foreground/[0.04]" />
              ) : reads.kind === "none" ? (
                <p className="text-[12.5px] text-foreground/65">
                  {t("reads.none")}
                </p>
              ) : reads.kind === "any" ? (
                <p className="text-[12.5px] text-foreground">
                  {t("reads.any")}
                </p>
              ) : (
                <ul className="flex flex-col gap-0.5 text-[12.5px] text-foreground">
                  {reads.lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              )}
            </InspectorSection>
          ),
        },
        {
          key: "attached",
          label: t("tab.attached"),
          content: (
            <InspectorSection title={t("attached.title")} defaultOpen>
              {row && (
                <p className="pb-2 text-[12.5px] text-foreground">
                  {t("attached.count", { n: row.attachedCount })}
                </p>
              )}
              <Link
                href={displayTabHref("surfaces")}
                className="rounded-sm text-[12.5px] underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
              >
                {t("attached.open")}
              </Link>
            </InspectorSection>
          ),
        },
      ]}
    />
  );
}
