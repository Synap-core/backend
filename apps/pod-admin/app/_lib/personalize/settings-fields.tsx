"use client";

/**
 * A type's settings, drawn from what the type DECLARES
 * (`made-page/recipe.ts`): a choice is a select, an on/off a switch on
 * the select's own line. A
 * setting added there shows here with no code; its words are the catalog's.
 */

import { Select, SelectItem, Switch } from "@heroui/react";
import {
  settingsOf,
  type PageRecipe,
  type PageSettingField,
  type PageSettings,
} from "../object/content/made-page";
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
  return (
    <Fields
      fields={settingsOf(recipe.type)}
      values={recipe.settings}
      onSet={(key, value) => onMove({ do: "setting", key, value })}
    />
  );
}

/** A control per declared field: a page's settings, or its paper. */
export function Fields({
  fields,
  values,
  onSet,
}: {
  fields: readonly PageSettingField[];
  values: PageSettings;
  onSet: (key: string, value: string | boolean) => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  return (
    <div className="grid grid-cols-2 items-end gap-x-4 gap-y-3">
      {fields.map((field, i) => {
        const value = values[field.key];
        const set = (next: string | boolean) => onSet(field.key, next);
        return field.type === "boolean" ? (
          <Switch
            key={field.key}
            size="sm"
            isSelected={value === true}
            onValueChange={set}
            classNames={{
              base: "h-8 w-full max-w-none flex-row-reverse justify-between",
              label: "ms-0",
            }}
          >
            {t(settingKey(field))}
          </Switch>
        ) : (
          <Select
            key={field.key}
            // The last one alone takes its row.
            className={
              i === fields.length - 1 && i % 2 === 0 ? "col-span-2" : undefined
            }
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
