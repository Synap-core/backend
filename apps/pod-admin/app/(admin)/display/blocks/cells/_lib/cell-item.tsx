"use client";

/**
 * One cell as its own page (`/building-blocks/cells/<key>`, founder, 7 Dec
 * 2026): the cell console at full width, its trail back to Cells with the
 * filters it was opened from. Retire (a custom cell of one space,
 * `cells-model.ts` says which and why) is in its ⋯ menu, confirmed; once
 * retired, the page goes back to the list (code review U11: it no longer
 * leaves the person on "not found").
 */
import { addToast } from "@heroui/react";
import { useRouter } from "next/navigation";
import { Suspense, useState } from "react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useT } from "../../../../../../lib/i18n/locale-provider";
import { trpc } from "../../../../../../lib/trpc";
import { errorDetail } from "../../../../../_lib/copy-button";
import { ConfirmModal } from "../../../../components/confirm-modal";
import { PageSkeleton } from "../../../../components/page-header";
import { CATALOGS as DISPLAY } from "../../../_lib/copy";
import { filtersOf } from "../../../_lib/console/console-filters";
import {
  ConsoleItemMissing,
  type ConsoleBack,
} from "../../../_lib/console/object-console";
import { useConsoleQuery } from "../../../_lib/console/use-console-query";
import { consoleItemHref } from "../../../_lib/display-tabs";
import { CellConsole } from "./cell-console";
import type { CellRow } from "./cells-model";
import { CATALOGS } from "./copy";
import { useCells } from "./use-cells";

export function CellItem({ cellKey }: { cellKey: string }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <CellItemInner cellKey={cellKey} />
    </Suspense>
  );
}

function CellItemInner({ cellKey }: { cellKey: string }) {
  const t = useT(CATALOGS);
  const shell = useT(DISPLAY);
  const router = useRouter();
  const utils = trpc.useUtils();
  const { query } = useConsoleQuery();
  const cells = useCells();
  const [confirming, setConfirming] = useState<CellRow | null>(null);
  const [retiring, setRetiring] = useState(false);
  const back: ConsoleBack = {
    href: consoleItemHref("cells", null, filtersOf(query)),
    label: shell("section.cells"),
    section: "cells",
  };

  async function retire(row: CellRow) {
    if (!row.workspaceId) return;
    setRetiring(true);
    try {
      await utils.client.widgetDefinitions.deactivate.mutate(
        { typeKey: row.key },
        { context: { workspaceId: row.workspaceId } }
      );
      addToast({
        title: t("cells.retire.done", { name: row.name }),
        color: "success",
      });
      void utils.widgetDefinitions.invalidate();
      void utils.surfaces.usageHealth.invalidate();
      // The cell is gone from the list: back to it, never "not found".
      router.push(back.href);
    } catch (err) {
      addToast({
        title: t("cells.retire.failed", { name: row.name }),
        description: errorDetail(err),
        color: "danger",
      });
    } finally {
      setRetiring(false);
      setConfirming(null);
    }
  }

  // The first row of a key: a custom cell shadowing a built-in opens itself.
  const row = cells.rows.find((r) => r.key === cellKey);
  return (
    <>
      {row ? (
        <CellConsole
          key={row.key}
          row={row}
          back={back}
          spaceName={cells.spaceName}
          contentKind={cells.contentKinds.get(row.key) ?? null}
          onRetire={() => setConfirming(row)}
        />
      ) : cells.custom.isLoading ? (
        <PageSkeleton />
      ) : (
        <ConsoleItemMissing
          back={back}
          failed={cells.custom.isError}
          failedMessage={t("cells.custom.failed.only")}
          onRetry={() => void cells.custom.refetch()}
        />
      )}
      <ConfirmModal
        isOpen={confirming !== null}
        onClose={() => setConfirming(null)}
        onConfirm={() => confirming && void retire(confirming)}
        title={t("cells.retire.title", { name: confirming?.name ?? "" })}
        consequence={t("cells.retire.consequence")}
        confirmLabel={resolveActionLabel("retire", "imperative")}
        isPending={retiring}
        confirmColor="danger"
      />
    </>
  );
}
