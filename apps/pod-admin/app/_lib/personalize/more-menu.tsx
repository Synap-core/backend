"use client";

/** The ⋯ of the settings, and naming a template: one for the panel and the full page. */

import { useState } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  addToast,
} from "@heroui/react";
import { Check, MoreHorizontal } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import type { PageRecipe } from "../object/content/made-page";
import { currentShareLink } from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  currentRecipe,
  myTemplateShown,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import type { MyTemplates } from "./use-my-templates";
import { templateWord, typeWord } from "./words";

/**
 * What is not the next move: the full page, one step back, the person's own
 * templates of this type (all of them behind this one control), keep this one,
 * ask the AI.
 */
export function More({
  state,
  mine,
  title,
  documentId,
  onSave,
  onMove,
  onFull,
}: {
  state: PanelState;
  mine: MyTemplates;
  title: string;
  documentId: string;
  onSave: () => void;
  onMove: (move: PanelMove) => void;
  /** Go on in the full page; absent where this already is one. */
  onFull?: () => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const recipe = currentRecipe(state);
  const own = myTemplateShown(mine.list, recipe);
  // Until a room can change the recipe itself, asking hands the request to
  // the person's own AI (the console's rule for an ask it cannot run: Kinds).
  const ask = async () => {
    try {
      await navigator.clipboard.writeText(
        t("ask.request", {
          title,
          link: currentShareLink(`/open/document/${documentId}`),
          type: typeWord(t, recipe.type),
          template: templateWord(t, recipe.template),
        })
      );
      addToast({ title: t("ask.copied"), color: "default" });
    } catch {
      addToast({ title: t("ask.failed"), color: "danger" });
    }
  };
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={t("panel.more")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("panel.more")}
        className="max-h-80 overflow-y-auto"
      >
        {[
          ...(onFull
            ? [
                <DropdownItem key="full" onPress={onFull}>
                  {t("panel.full")}
                </DropdownItem>,
              ]
            : []),
          ...(state.past.length > 0
            ? [
                <DropdownItem key="undo" onPress={() => onMove({ do: "undo" })}>
                  {resolveActionLabel("undo", "imperative", locale)}
                </DropdownItem>,
              ]
            : []),
          ...(state.future.length > 0
            ? [
                <DropdownItem key="redo" onPress={() => onMove({ do: "redo" })}>
                  {t("panel.redo")}
                </DropdownItem>,
              ]
            : []),
          ...mine.list
            .filter((m) => m.recipe.type === recipe.type)
            .map((m) => (
              <DropdownItem
                key={m.id}
                aria-current={own?.id === m.id ? "true" : undefined}
                endContent={
                  own?.id === m.id ? (
                    <Check className="h-3.5 w-3.5" aria-hidden />
                  ) : undefined
                }
                onPress={() => onMove({ do: "recipe", recipe: m.recipe })}
              >
                {t("mine.use", { name: m.name })}
              </DropdownItem>
            )),
          ...(mine.failed
            ? [
                <DropdownItem key="unread" onPress={mine.retry}>
                  {t("mine.unread")}
                </DropdownItem>,
              ]
            : []),
          <DropdownItem key="save" onPress={onSave}>
            {t("mine.save")}
          </DropdownItem>,
          <DropdownItem key="ask" onPress={() => void ask()}>
            {t("ask")}
          </DropdownItem>,
          ...(own
            ? [
                <DropdownItem
                  key="remove"
                  onPress={() => void mine.remove(own.id)}
                >
                  {t("mine.remove", { name: own.name })}
                </DropdownItem>,
              ]
            : []),
        ]}
      </DropdownMenu>
    </Dropdown>
  );
}

export function NameTemplate({
  mine,
  recipe,
  onDone,
}: {
  mine: MyTemplates;
  recipe: PageRecipe;
  onDone: () => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const [name, setName] = useState("");
  const save = async () => {
    if (await mine.save(name.trim(), recipe)) onDone();
  };
  return (
    <form
      className="flex w-full items-center gap-2"
      // Esc drops the name being typed, not the panel around it.
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onDone();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void save();
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label={t("mine.name")}
        placeholder={t("mine.name")}
        maxLength={60}
        value={name}
        onValueChange={setName}
      />
      <Button size="sm" variant="light" onPress={onDone}>
        {t("mine.cancel")}
      </Button>
      <Button
        size="sm"
        color="primary"
        type="submit"
        isDisabled={!name.trim()}
        isLoading={mine.saving}
      >
        {resolveActionLabel("save", "imperative", locale)}
      </Button>
    </form>
  );
}
