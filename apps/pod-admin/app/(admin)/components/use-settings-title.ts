"use client";

/**
 * A Settings page's title: the words of its row in the Settings menu, so the
 * door and the page it opens never name it twice.
 */
import type { SettingsPageId } from "../../../lib/console-nav";
import { useT } from "../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";

const CATALOGS = { en, fr };

export function useSettingsTitle(id: SettingsPageId): string {
  const t = useT(CATALOGS);
  return t(`settings.page.${id}` as keyof typeof en);
}
