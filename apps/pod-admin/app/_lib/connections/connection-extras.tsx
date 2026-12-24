"use client";

/**
 * What every connection page shows after its kind's own body: when it was last
 * used, and what uses it (tools, capabilities; each a door to its own page).
 * A failed read of what uses it is said, with a retry; it never reads as
 * "nothing uses it".
 */

import { Button } from "@heroui/react";
import { formatRelative } from "../../../lib/format";
import { useT } from "../../../lib/i18n/locale-provider";
import { SectionCard } from "../../(admin)/components/section-card";
import { objectPage } from "../object/content/markdown-model";
import { ObjectPageLink } from "../beside/beside-door";
import { CONNECTION_CATALOGS } from "./connection-copy";
import { usedByView, type UsedByRead } from "./connection-model";

export function ConnectionExtras({
  usedBy,
  lastUsedAt,
  onRetry,
}: {
  usedBy: UsedByRead;
  lastUsedAt: string | null;
  onRetry: () => void;
}) {
  const t = useT(CONNECTION_CATALOGS);
  const view = usedByView(usedBy);
  return (
    <>
      <SectionCard title={t("lastUsed.title")}>
        <p className="type-meta text-foreground/85">
          {lastUsedAt ? formatRelative(lastUsedAt) : t("lastUsed.never")}
        </p>
      </SectionCard>
      <SectionCard title={t("usedBy.title")}>
        {view === "unavailable" && (
          <div className="flex items-center gap-3 type-meta text-foreground/85">
            <span>{t("usedBy.unavailable")}</span>
            <Button size="sm" variant="flat" radius="md" onPress={onRetry}>
              {t("usedBy.retry")}
            </Button>
          </div>
        )}
        {view === "empty" && (
          <p className="type-meta text-foreground/65">{t("usedBy.empty")}</p>
        )}
        {view === "items" && usedBy.status === "ok" && (
          <ul className="flex flex-col gap-1.5 type-meta">
            {usedBy.items.map((item) => {
              const href = objectPage(item.kind, item.id);
              return (
                <li key={`${item.kind}:${item.id}`} className="flex gap-2">
                  {href ? (
                    <ObjectPageLink
                      href={href}
                      className="font-medium text-primary underline-offset-2 hover:underline"
                    >
                      {item.name}
                    </ObjectPageLink>
                  ) : (
                    <span className="font-medium">{item.name}</span>
                  )}
                  <span className="text-foreground/65">
                    {t(
                      `usedBy.kind.${item.kind === "tool" ? "tool" : "capability"}`
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </SectionCard>
    </>
  );
}
