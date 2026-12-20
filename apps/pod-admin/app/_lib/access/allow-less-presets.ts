/**
 * The preset row of an access request's "Allow less…" (founder, 19 Dec
 * 2026: the same presets on every screen that sets an AI's access). This
 * door stores area levels only (`access.requests.allow`), so it offers the
 * presets that ARE levels:
 *  - "What it asks for" (pre-selected): the levels Allow would give;
 *  - "Read & suggest": its reads, creates and edits, each area capped at
 *    what Allow gives (an Allow less is never more). Offered only when it
 *    is narrower than what it asks for.
 * Ask first is a posture, which this door cannot store: never offered here.
 * An app's key is never offered "Read & suggest" (lead default, 20 Dec
 * 2026: an app cannot suggest, it holds no posture): What it asks for plus
 * the area levels below (Customise), the same as an app's consent.
 * Pure, so the rule is tested without a browser.
 */
import type { TFunction } from "@synap-core/types/i18n";
import type { AccessAreaId, AreaLevel } from "@synap-core/types/grants";
import type { en } from "./agent-access-copy";
import type { LevelPreset } from "./access-editor";
import { readSuggestLevels, sameLevels } from "./agent-access-model";

export function allowLessPresets(
  t: TFunction<typeof en>,
  allow: Readonly<Record<AccessAreaId, AreaLevel>>,
  holder: { readonly app: boolean }
): {
  label: string;
  customNote: string;
  options: LevelPreset[];
} {
  const asks: LevelPreset = {
    id: "asks",
    name: t("preset.asks.name"),
    line: t("preset.allowLess.asks.line"),
    levels: { ...allow },
  };
  const rs = readSuggestLevels(allow);
  return {
    label: t("preset.startFrom"),
    customNote: t("chooser.custom"),
    options:
      sameLevels(rs, allow) // NEGCTL: the app flag is ignored again
        ? [asks]
        : [
            asks,
            {
              id: "read-suggest",
              name: t("chooser.preset.read-suggest.name"),
              line: t("preset.allowLess.read-suggest.line"),
              levels: rs,
            },
          ],
  };
}
