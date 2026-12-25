"use client";

/**
 * A person's Activity tab: what they did on the pod, newest first, read from
 * the audit log (`system.listAuditLogs`, a pod admin's read) and drawn as
 * the one timeline row.
 */

import { useEffect, useMemo, useState } from "react";
import { redirectToLoginIfUnauthorized } from "../../../../lib/auth-redirect";
import { useT } from "../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../lib/trpc";
import { TimelineList } from "../../../_lib/timeline/timeline-list";
import {
  auditEntry,
  auditSubjectLabel,
} from "../../../_lib/timeline/timeline-model";
import { CATALOGS as AUDIT_CATALOGS } from "../../audit/_lib/copy";
import {
  ResourceRowEmpty,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** Rows read, and rows shown before "Show all". */
const READ = 50;
const SHOWN = 15;

export function PersonActivity({ userId }: { userId: string }) {
  const t = useT(CATALOGS);
  const ta = useT(AUDIT_CATALOGS);
  const [expanded, setExpanded] = useState(false);
  const log = trpc.system.listAuditLogs.useQuery(
    { userId, limit: READ },
    { staleTime: 30_000 }
  );

  useEffect(() => {
    if (log.error) redirectToLoginIfUnauthorized(log.error);
  }, [log.error]);

  const entries = useMemo(() => {
    const actors = log.data?.actors as
      Record<string, { name: string | null; email: string | null }> | undefined;
    return (log.data?.events ?? []).map((ev) =>
      auditEntry({
        id: ev.id,
        timestamp: ev.timestamp,
        action: ev.action,
        phase: ev.phase,
        subject: auditSubjectLabel(ev.subjectType),
        subjectType: ev.subjectType,
        subjectId: ev.subjectId,
        userId: ev.userId,
        actorName:
          actors?.[ev.userId]?.name ??
          actors?.[ev.userId]?.email ??
          ta("event.someone"),
      })
    );
  }, [log.data, ta]);

  if (log.isLoading) return <ResourceRowSkeleton count={5} />;
  if (log.isError)
    return (
      <ResourceRowError
        message={t("person.activity.failed")}
        onRetry={() => void log.refetch()}
      />
    );
  if (entries.length === 0)
    return <ResourceRowEmpty message={t("person.activity.empty")} />;
  return (
    <TimelineList
      entries={entries}
      cap={SHOWN}
      expanded={expanded}
      onExpand={() => setExpanded(true)}
      showAllLabel={ta("showAll", { n: entries.length })}
    />
  );
}
