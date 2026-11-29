"use client";

/**
 * "What it can do" on a computer's page: one row per key on the computer, its
 * access in words (`computerAccess`, over THE holder reading), and a Change
 * action that opens the key permissions editor (`KeyPermissionsModal`, saved
 * through `apiKeys.setGrants`) for whoever the server lets change it: the
 * key's owner or a pod admin (founder decision 2, 29 Nov 2026).
 *
 * Answers: a computer with no key is OMITTED (the Keys section says it holds
 * none); a read in flight is a skeleton; a failed read is a failure with its
 * retry, never "no access".
 */

import { Button } from "@heroui/react";
import { KeyRound } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { useT } from "../../../../lib/i18n/locale-provider";
import {
  ResourceRow,
  ResourceRowError,
  ResourceRowSkeleton,
} from "../../components/resource-row";
import { SectionCard } from "../../components/section-card";
import type { StatusKind } from "../../components/status-pill";
import { KeyPermissionsModal } from "../../keys/_lib/key-permissions-modal";
import { useListedKeys } from "../../keys/_lib/use-listed-key";
import { computerAccess, type ComputerAccessRow } from "./computer-access";
import type { ComputerLike } from "./computer-model";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function ComputerAccessSection({
  computer,
  keyHref,
}: {
  computer: ComputerLike;
  /** A key's row on the Keys page, when the viewer may follow it. */
  keyHref?: (keyId: string) => string;
}) {
  const t = useT(CATALOGS);
  const router = useRouter();
  const keys = useListedKeys();
  const spaces = trpc.workspaces.list.useQuery(undefined, {
    staleTime: 60_000,
  });
  const workspaceNames = useMemo(
    () => Object.fromEntries((spaces.data ?? []).map((w) => [w.id, w.name])),
    [spaces.data]
  );
  const [editing, setEditing] = useState<ComputerAccessRow | null>(null);
  const access = computerAccess(computer, keys, { workspaceNames });
  if (access.kind === "omit") return null;

  const mark = (
    row: ComputerAccessRow
  ): { kind: StatusKind; label: string } | undefined => {
    switch (row.access?.state) {
      case "full":
        return { kind: "down", label: t("access.full") };
      case "nothing":
        return { kind: "unknown", label: t("access.nothing") };
      case "ended":
        return { kind: "unknown", label: t("access.ended") };
      default:
        return undefined;
    }
  };

  return (
    <SectionCard title={t("access.title")} hint={t("access.hint")}>
      {access.kind === "loading" ? (
        <div role="status" aria-label={t("access.loading")}>
          <ResourceRowSkeleton
            count={Math.min(3, computer.agents.length + 1)}
          />
        </div>
      ) : access.kind === "failed" ? (
        <ResourceRowError
          message={`${t("access.loadFailed")} ${access.message}`}
          onRetry={keys.refetch}
        />
      ) : (
        <div className="-mx-2 divide-y divide-foreground/[0.05]">
          {access.rows.map((row) => (
            <ResourceRow
              key={row.keyId}
              Icon={KeyRound}
              wrap
              primary={row.own ? t("access.ownKey") : row.holderName}
              secondary={row.access?.sentence ?? t("access.unread")}
              status={mark(row)}
              onSelect={
                keyHref ? () => router.push(keyHref(row.keyId)) : undefined
              }
              actions={
                row.door === "edit" ? (
                  <Button
                    size="sm"
                    radius="md"
                    variant="flat"
                    onPress={() => setEditing(row)}
                  >
                    {t("access.change")}
                  </Button>
                ) : undefined
              }
            />
          ))}
        </div>
      )}
      {editing ? (
        <KeyPermissionsModal
          keyId={editing.keyId}
          keyName={editing.own ? computer.name : editing.holderName}
          confinedSpaceId={editing.confinedSpaceId}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </SectionCard>
  );
}
