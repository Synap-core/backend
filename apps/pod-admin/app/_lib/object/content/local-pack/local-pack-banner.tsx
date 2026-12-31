"use client";

/**
 * The ONE line every pod admin page shows while a local pack is connected
 * in this tab, floating at the bottom centre (never in the page's flow, so
 * no page moves; the toasts keep the bottom right) (`local-pack-provider.tsx`): what draws locally and how fresh
 * it is, ONE state at a time (`bannerState`): connecting · drawing ·
 * rebuilding · build failed (Details) · not answering (Retry) · refused ·
 * needs what the pod lacks (Details) · documents read-only. Its quiet acts
 * are Comment (only while the dev server names a work session:
 * `commentTargetOf`; absent otherwise, never disabled) and Stop.
 */

import { useEffect, useState } from "react";
import { Button } from "@heroui/react";
import { formatRelative } from "@synap-core/types/value-format";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { LocalPackComment } from "./local-pack-comment";
import { commentTargetOf } from "./local-pack-comment-model";
import { bannerState, drawnRead } from "./local-pack-model";
import { useLocalPack } from "./local-pack-provider";

const CATALOGS = { en, fr };

/** Re-render every `ms` (the "built 12 s ago" clock). */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function LocalPackBanner() {
  const pack = useLocalPack();
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const now = useNow(5_000);
  const [open, setOpen] = useState(false);
  const state = bannerState(pack.connection, pack.tab, pack.settings);
  if (!state || !pack.settings) return null;
  const address = pack.settings.url;
  const read = drawnRead(pack.connection);
  const commentTarget = commentTargetOf(pack.connection);
  const what =
    pack.settings.use.mode === "everything"
      ? t("localPack.banner.what.everything")
      : t("localPack.banner.what.types", {
          n: pack.settings.use.types.length,
        });
  const builtAt = read?.builtAt ?? null;
  const line = (() => {
    switch (state) {
      case "connecting":
        return t("localPack.banner.connecting", { address });
      case "drawing":
        return builtAt
          ? t("localPack.banner.drawing", {
              what,
              when: formatRelative(builtAt, now, { locale }),
            })
          : t("localPack.banner.drawingNoTime", { what });
      case "rebuilding":
        return t("localPack.banner.rebuilding", { what });
      case "build-failed":
        return t("localPack.banner.buildFailed");
      case "not-answering":
        return t("localPack.banner.notAnswering", { address });
      case "refused":
        return t("localPack.banner.refused");
      case "needs-ops":
        return t("localPack.banner.needsOps", { what });
      case "writes-off":
        return t("localPack.banner.writesOff", { what });
    }
  })();
  const detail =
    state === "needs-ops"
      ? (read?.unmet.join("\n") ?? null)
      : state === "build-failed" || state === "refused"
        ? pack.detail
        : state === "not-answering"
          ? [pack.detail, t("localPack.banner.blocked")]
              .filter(Boolean)
              .join("\n")
          : null;
  const alert =
    state === "build-failed" ||
    state === "not-answering" ||
    state === "refused";
  return (
    // Above a board's own tool bar, which sits at the bottom of the window. ONE
    // line: the words give way (whole in their tooltip), never the acts. On a
    // phone the acts take a line of their own, so none is cut off.
    <div
      role={alert ? "alert" : "status"}
      className="fixed inset-x-2 bottom-24 z-50 mx-auto flex w-fit max-w-[min(42rem,calc(100vw-1rem))] flex-col gap-1 rounded-large border border-divider bg-content1 px-3 py-1 text-small"
      data-local-pack-state={state}
    >
      <div className="flex min-w-0 items-center gap-x-3 max-sm:flex-wrap">
        <span className="shrink-0 font-medium">
          {t("localPack.banner.label")}
        </span>
        <span
          className={`min-w-0 truncate max-sm:grow max-sm:basis-40 ${alert ? "text-danger" : "text-foreground-500"}`}
          title={line}
        >
          {line}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {detail ? (
            <Button
              size="sm"
              variant="light"
              onPress={() => setOpen((o) => !o)}
              aria-expanded={open}
            >
              {t("localPack.details")}
            </Button>
          ) : null}
          {state === "not-answering" ? (
            <Button size="sm" variant="light" onPress={pack.retry}>
              {t("localPack.retry")}
            </Button>
          ) : null}
          {commentTarget ? <LocalPackComment target={commentTarget} /> : null}
          <Button size="sm" variant="light" onPress={pack.stop}>
            {t("localPack.stop")}
          </Button>
        </span>
      </div>
      {open && detail ? (
        <pre className="max-h-40 overflow-auto whitespace-pre-wrap font-mono text-tiny text-foreground-500">
          {detail}
        </pre>
      ) : null}
    </div>
  );
}
