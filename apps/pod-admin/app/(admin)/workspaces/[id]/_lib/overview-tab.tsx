"use client";

/**
 * Overview tab — workspace metadata, the owner card, and the space's own
 * approval settings (their one home). No raw settings (founder, 22 Dec 2026).
 */

import { useMemo } from "react";
import { trpc } from "../../../../../lib/trpc";
import { SectionCard } from "../../../components/section-card";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { formatRelative, formatTimestamp } from "../../../../../lib/format";
import { ApprovalSettings } from "./approval-settings";
import { OpenToPod } from "./open-to-pod";

interface Workspace {
  id: string;
  name: string;
  type: string;
  description: string | null;
  settings: Record<string, unknown>;
  memberCount: number;
  subscriptionTier: string | null;
  subscriptionStatus: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="type-label uppercase tracking-wider text-foreground/65">
        {label}
      </span>
      <span className="truncate text-right type-meta text-foreground">
        {value}
      </span>
    </div>
  );
}

export function OverviewTab({ ws }: { ws: Workspace }) {
  const membersQuery = trpc.workspaces.listMembers.useQuery(
    { workspaceId: ws.id },
    { staleTime: 60_000 }
  );

  const owner = useMemo(() => {
    if (!membersQuery.data) return null;
    return (
      (
        membersQuery.data as Array<{
          id: string;
          role: string;
          userId: string;
          user: {
            name: string | null;
            email: string | null;
            userType?: string | null;
          };
        }>
      ).find((m) => m.role === "owner" && m.user?.userType === "human") ?? null
    );
  }, [membersQuery.data]);

  return (
    <div className="flex flex-col gap-5">
      <SectionCard title="Details">
        <div className="flex flex-col gap-3 pt-1">
          {ws.description ? (
            <p className="type-meta text-foreground/65 pb-1">
              {ws.description}
            </p>
          ) : null}
          <DetailRow label="Type" value={humanizeToken(ws.type)} />
          <DetailRow
            label="Members"
            value={`${ws.memberCount} ${ws.memberCount === 1 ? "member" : "members"}`}
          />
          <DetailRow label="Created" value={formatTimestamp(ws.createdAt)} />
          <DetailRow label="Last update" value={formatRelative(ws.updatedAt)} />
          <DetailRow
            label="Subscription"
            value={
              ws.subscriptionTier
                ? `${ws.subscriptionTier}${ws.subscriptionStatus ? ` · ${ws.subscriptionStatus}` : ""}`
                : "—"
            }
          />
        </div>
      </SectionCard>

      <SectionCard title="Owner">
        {membersQuery.isLoading ? (
          <p className="type-meta text-foreground/65 py-2">Loading…</p>
        ) : owner ? (
          <div className="flex items-center justify-between gap-3 rounded-md border border-foreground/[0.06] bg-foreground/[0.02] px-3 py-2 mt-1">
            <div className="flex min-w-0 flex-col">
              <span className="truncate type-meta font-medium text-foreground">
                {owner.user.name ?? owner.user.email}
              </span>
              <span className="truncate font-mono type-label text-foreground/65">
                {owner.user.email}
              </span>
            </div>
            <span className="shrink-0 rounded-full bg-foreground/[0.06] px-2 py-0.5 type-label text-foreground/65">
              owner
            </span>
          </div>
        ) : (
          <p className="type-meta text-foreground/65 py-2">
            No human owner found.
          </p>
        )}
      </SectionCard>

      <OpenToPod ws={ws} />

      <ApprovalSettings ws={ws} />
    </div>
  );
}
