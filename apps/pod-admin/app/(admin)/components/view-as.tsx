"use client";

/**
 * "View as" (decision 7020a986, 29 Dec 2026): a pod owner or admin sees the
 * console as their own role or one below it. One stored choice, made in the
 * account menu; a slim banner over every page says it is on and leads back.
 *
 * It changes what the console OFFERS, never what the person may do: the data
 * on screen is their own, and a link to an admin page still opens for them.
 *
 * Saved through `/api/console-view` (the pod's `preferences.setViewAs`, on the
 * person's own row), then the console reloads on Home: the proxy asks the pod
 * again and every part of the console is drawn for the new choice at once. A
 * failure says so and changes nothing.
 */

import { Button, addToast } from "@heroui/react";
import { viewAsLevels, type ConsoleViewAs } from "@synap-core/types/console";
import { Eye } from "lucide-react";
import { useState } from "react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { SegmentedChoice } from "./segmented-choice";
import { useViewAs } from "./side-nav-role";

const CATALOGS = { en, fr };

/** The route that saves the choice (`app/api/console-view/route.ts`). */
const CONSOLE_VIEW_ROUTE = "/api/console-view";

/** Change the level the console is viewed as. */
function useChangeViewAs(): {
  saving: boolean;
  /** The level being saved: shown as chosen before the reload. */
  pending: ConsoleViewAs | null;
  change: (next: ConsoleViewAs) => void;
} {
  const t = useT(CATALOGS);
  const [pending, setPending] = useState<ConsoleViewAs | null>(null);
  const saving = pending !== null;
  async function save(next: ConsoleViewAs) {
    setPending(next);
    try {
      const res = await fetch(CONSOLE_VIEW_ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ viewAs: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      // A full load, so the whole console is drawn again for the new choice.
      window.location.assign(navHref("home"));
    } catch {
      setPending(null);
      addToast({
        title: t("viewAs.failed"),
        description: t("viewAs.failedHint"),
        color: "danger",
      });
    }
  }
  return {
    saving,
    pending,
    change: (next) => {
      if (!saving) void save(next);
    },
  };
}

/** The choice, for the account menu. Nothing for a plain member. */
export function ViewAsChoice() {
  const t = useT(CATALOGS);
  const { podRole, viewAs } = useViewAs();
  const { saving, pending, change } = useChangeViewAs();
  if (!podRole) return null;
  return (
    <div className="flex flex-col gap-1.5 px-3 py-2">
      <span aria-hidden className="type-label text-foreground/65">
        {t("viewAs.label")}
      </span>
      <SegmentedChoice
        options={viewAsLevels(podRole).map((level) => ({
          key: level,
          label: t(`viewAs.${level}`),
        }))}
        active={pending ?? viewAs}
        disabled={saving}
        onSelect={(next) => {
          if (next !== viewAs) change(next);
        }}
        ariaLabel={t("viewAs.label")}
      />
      <p className="type-label leading-snug text-foreground/65">
        {t("viewAs.hint")}
      </p>
    </div>
  );
}

/** Over every page while the viewer sees less than their own role. */
export function ViewAsBanner() {
  const t = useT(CATALOGS);
  const { podRole, viewAs } = useViewAs();
  const { saving, change } = useChangeViewAs();
  if (!podRole || viewAs === podRole || viewAs === "owner") return null;
  return (
    <div
      role="status"
      className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-b border-foreground/[0.06] bg-content2 px-4 py-1.5"
    >
      <Eye className="h-4 w-4 shrink-0 text-foreground/65" aria-hidden />
      <span className="type-meta text-foreground">
        {t(`viewAs.banner.${viewAs}`)}
      </span>
      <Button
        size="sm"
        variant="flat"
        radius="md"
        isLoading={saving}
        onPress={() => change(podRole)}
      >
        {t(`viewAs.back.${podRole}`)}
      </Button>
    </div>
  );
}
