"use client";

/**
 * A type's settings, drawn from what the type DECLARES
 * (`made-page/recipe.ts`): a choice is a select, an on/off a checkbox. A
 * setting added there shows here with no code; its words are the catalog's.
 */

import { Checkbox, Select, SelectItem } from "@heroui/react";
import { settingsOf, type PageRecipe } from "../object/content/made-page";
import { useT } from "../../../lib/i18n/locale-provider";
import { PERSONALIZE_CATALOGS } from "./copy";
import type { PanelMove } from "./personalize-model";
import { optionKey, settingKey } from "./words";

export function SettingsFields({
  recipe,
  onMove,
}: {
  recipe: PageRecipe;
  onMove: (move: PanelMove) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <div className="grid grid-cols-2 items-center gap-x-3 gap-y-2">
      {settingsOf(recipe.type).map((field) => {
        const value = recipe.settings[field.key];
        const set = (next: string | boolean) =>
          onMove({ do: "setting", key: field.key, value: next });
        return field.type === "boolean" ? (
          <Checkbox
            key={field.key}
            size="sm"
            isSelected={value === true}
            onValueChange={set}
          >
            {t(settingKey(field))}
          </Checkbox>
        ) : (
          <Select
            key={field.key}
            size="sm"
            label={t(settingKey(field))}
            selectedKeys={[String(value)]}
            disallowEmptySelection
            onSelectionChange={(keys) => {
              const [next] = Array.from(keys as Set<string>);
              if (next) set(next);
            }}
          >
            {field.options.map((option) => (
              <SelectItem key={option}>
                {t(optionKey(field, option))}
              </SelectItem>
            ))}
          </Select>
        );
      })}
    </div>
  );
}
