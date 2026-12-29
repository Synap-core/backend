"use client";

/**
 * One key on Connected (`/my-connections`): its name, holder and tool, what it
 * may touch and when it was used. The key prefix sits behind Details.
 */

import { Button, Card, CardBody, Chip } from "@heroui/react";
import { Ban } from "lucide-react";
import {
  FULL_ACCESS_ACCESSIBLE_NAME,
  FULL_ACCESS_LABEL,
  resolveHolderAccess,
  type KeyAccess,
  type KeyAccessGrant,
} from "@synap-core/types/grants";
import {
  categorize,
  categoryLabel,
  holderName,
  keyStatus,
  type UnifiedKey,
} from "../../(admin)/keys/_lib/key-model";
import { KEYS_CATALOGS } from "../../(admin)/keys/_lib/copy";
import { StatusPill } from "../../(admin)/components/status-pill";
import { AdvancedPanel } from "../../_lib/object/advanced-panel";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";

/**
 * A key as `apiKeys.list` returns it: `access` + every live grant. Both are on
 * the wire but not yet in the generated api-types, so they are typed here.
 */
export type ConnectionKey = UnifiedKey & {
  access: KeyAccess;
  grants: KeyAccessGrant[];
};

/** Human label for a key's `hubId` — mirrors ConnectForm's integration list. */

function connectionLabel(hubId: string | null | undefined): string {
  if (!hubId) return "Personal access token";
  if (hubId === "integration:cli") return "Synap CLI";
  if (hubId === "integration:raycast") return "Raycast";
  // Keys minted before OpenClaw was unbundled (2026-10-14) still exist.
  if (hubId === "integration:openclaw") return "OpenClaw";
  if (hubId === "integration:custom") return "Custom integration";
  if (hubId.startsWith("integration:"))
    return hubId.slice("integration:".length);
  return hubId;
}

export function KeyCard({
  apiKey,
  isRevoking = false,
  onRevoke,
}: {
  apiKey: ConnectionKey;
  isRevoking?: boolean;
  onRevoke?: () => void;
}) {
  const t = useT(KEYS_CATALOGS);
  const category = categorize(apiKey);
  const holder = holderName(apiKey);
  // Honest STATUS (Active / Expiring soon / Expired / Revoked) — separate from
  // the TYPE badge, so an expired key never reads as a green "active" one.
  const status = keyStatus(apiKey);
  const meta = [
    apiKey.createdAt ? `created ${formatRelative(apiKey.createdAt)}` : null,
    apiKey.lastUsedAt
      ? `last used ${formatRelative(apiKey.lastUsedAt)}`
      : "never used",
    apiKey.isActive
      ? apiKey.expiresAt
        ? `expires ${formatRelative(apiKey.expiresAt)}`
        : "no expiry"
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <Card shadow="none" className="border border-foreground/10 bg-content1">
      <CardBody className="gap-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">{apiKey.keyName}</p>
            <p className="mt-1 text-xs text-foreground/65">
              {holder ? `${holder} · ` : null}
              {connectionLabel(apiKey.hubId)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Chip size="sm" variant="flat" color="default">
              {categoryLabel(category)}
            </Chip>
            <StatusPill {...status} />
          </div>
        </div>

        {apiKey.isActive ? <KeyAccessLine apiKey={apiKey} /> : null}
        <p className="text-xs text-foreground/65">{meta}</p>
        {apiKey.keyPrefix ? (
          <AdvancedPanel
            ids={[{ label: t("detail.prefix"), value: apiKey.keyPrefix }]}
          />
        ) : null}

        {onRevoke ? (
          <div className="pt-1">
            <Button
              color="danger"
              size="sm"
              className="min-h-10"
              variant="flat"
              startContent={<Ban size={14} />}
              isLoading={isRevoking}
              onPress={onRevoke}
            >
              Revoke
            </Button>
          </div>
        ) : null}
      </CardBody>
    </Card>
  );
}

/** The key as every holder reads: the ONE sentence, and the red Full-access mark. */
function KeyAccessLine({ apiKey }: { apiKey: ConnectionKey }) {
  const access = resolveHolderAccess({
    kind: "key",
    name: apiKey.keyName,
    limits: { source: "grants", access: apiKey.access, grants: apiKey.grants },
    expiresAt: apiKey.expiresAt ?? null,
    revokedAt: apiKey.revokedAt ?? null,
  });
  return (
    <p className="flex flex-wrap items-center gap-2 text-xs text-foreground/70">
      <span>{access.sentence}</span>
      {access.danger.full ? (
        <Chip
          size="sm"
          variant="flat"
          color="danger"
          aria-label={FULL_ACCESS_ACCESSIBLE_NAME}
        >
          {FULL_ACCESS_LABEL}
        </Chip>
      ) : null}
    </p>
  );
}
