"use client";

/**
 * "Show pod operations" — the pod OWNER's own switch, in their account menu
 * (founder, 15 Dec 2026, managed pods U1/U2). Off (the default), they are
 * shown the member console: their work, their requests, their spaces. On,
 * the admin console their operator uses. They can change it at any time.
 *
 * Shown to the owner only (`useOwnerOperations`: the proxy stamps the choice
 * for an owner and nobody else). It changes what the console OFFERS, never
 * what the owner may do.
 *
 * Saved through `/api/console-view` (the pod's `preferences.setShowOperations`
 * on the person's own row), then the console reloads on Home: the proxy asks
 * the pod again and every part of the console (menu, Home, palette) is drawn
 * for the new choice at once. A failure says so and changes nothing.
 */

import { Switch, addToast } from "@heroui/react";
import { useId, useState } from "react";
import { navHref } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import type { OperationsChoice } from "../../../lib/route-policy";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

/** The route that saves the choice (`app/api/console-view/route.ts`). */
export const CONSOLE_VIEW_ROUTE = "/api/console-view";

export function OperationsSwitch({ choice }: { choice: OperationsChoice }) {
  const t = useT(CATALOGS);
  const hintId = useId();
  const [saving, setSaving] = useState(false);

  async function change(next: boolean) {
    setSaving(true);
    try {
      const res = await fetch(CONSOLE_VIEW_ROUTE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ showOperations: next }),
      });
      if (!res.ok) throw new Error(String(res.status));
      // A full load, so the whole console is drawn again for the new choice.
      window.location.assign(navHref("home"));
    } catch {
      setSaving(false);
      addToast({
        title: t("operations.failed"),
        description: t("operations.failedHint"),
        color: "danger",
      });
    }
  }

  return (
    <div className="flex flex-col gap-1 px-3 py-2">
      <Switch
        size="sm"
        isSelected={choice === "on"}
        isDisabled={saving}
        onValueChange={(next) => void change(next)}
        aria-describedby={hintId}
        classNames={{ label: "text-[12.5px] text-foreground/85" }}
      >
        {t("operations.label")}
      </Switch>
      <p id={hintId} className="text-[11px] leading-snug text-foreground/65">
        {t("operations.hint")}
      </p>
    </div>
  );
}
