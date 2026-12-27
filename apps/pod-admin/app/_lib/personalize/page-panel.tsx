"use client";

/**
 * The Page panel: one document made into a page, slides or a PDF, then
 * shared, in ONE floating panel (validated mockup, pod document ebf927c3).
 * It draws a `PanelState`; `page-door.tsx` holds it.
 *
 * ONE state at a time, ONE filled button each, at most 15 controls (counted
 * in `personalize.dom.test.tsx`). Saving a template and asking the AI wait in
 * ⋯: they are not the next move.
 *
 * SEAM: "Open as full page" (the studio) is the next slice. It is the same
 * state and the same bricks in a wider host, and its door goes in ⋯.
 */

import { useState, type ReactNode } from "react";
import Link from "next/link";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Input,
  Spinner,
  Tab,
  Tabs,
  addToast,
} from "@heroui/react";
import { MoreHorizontal, X } from "lucide-react";
import {
  resolveActionLabel,
  resolveObjectNoun,
} from "@synap-core/types/vocabulary";
import { trpc } from "../../../lib/trpc";
import { useConsoleLocale, useT } from "../../../lib/i18n/locale-provider";
import { ResourceRowError } from "../../(admin)/components/resource-row";
import { ErrorNote } from "../copy-button";
import {
  MadePagePreview,
  PAGE_TYPES,
  PAGE_VARIABLES,
  pageDate,
  type PageRecipe,
  type PageType,
} from "../object/content/made-page";
import { currentShareLink, type ShareState } from "../object/share/share-menu";
import { PERSONALIZE_CATALOGS } from "./copy";
import {
  currentRecipe,
  madeAsShown,
  myTemplateShown,
  type PanelMove,
  type PanelState,
} from "./personalize-model";
import { SettingsFields } from "./settings-fields";
import { ShareStep } from "./share-step";
import { SourceChangedNote } from "./source-changed-note";
import { TemplateGallery } from "./template-gallery";
import { useMyTemplates, type MyTemplates } from "./use-my-templates";
import { templateWord, typeWord } from "./words";

export interface PagePanelProps {
  state: PanelState;
  onMove: (move: PanelMove) => void;
  /** Make it (or its new version), then show it or go on to Share. */
  onMake: (then: "made" | "share") => void;
  onClose: () => void;
  /** The last make was refused: this person may not write in the space. */
  refused: boolean;
  documentId: string;
  /** The document's name. */
  title: string;
  workspaceId: string | null;
  spaceName: string | null;
  documentShare: ShareState;
  pageShare: ShareState;
}

/** The panel's frame: a title and Close, a body that scrolls, one foot. */
function Shell({
  title,
  more,
  onClose,
  foot,
  children,
}: {
  title: string;
  more?: ReactNode;
  onClose: () => void;
  foot?: ReactNode;
  children: ReactNode;
}) {
  const locale = useConsoleLocale();
  return (
    <div className="flex max-h-[calc(100dvh-5rem)] w-full flex-col">
      <div className="flex items-center gap-1 px-4 pb-2 pt-3">
        <h2 className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground">
          {title}
        </h2>
        {more}
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={resolveActionLabel("close", "imperative", locale)}
          onPress={onClose}
        >
          <X className="h-4 w-4" aria-hidden />
        </Button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
        {children}
      </div>
      {foot && (
        <div className="flex items-center justify-between gap-2 border-t border-foreground/[0.06] px-4 py-3">
          {foot}
        </div>
      )}
    </div>
  );
}

export function PagePanel(props: PagePanelProps) {
  const { state, onMove, onMake, onClose, title } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const recipe = currentRecipe(state);
  const made = madeAsShown(state);
  switch (state.step) {
    case "personalize":
      return <Personalize {...props} />;
    case "making":
      return (
        <Shell title={t("making.title")} onClose={onClose}>
          <p
            role="status"
            className="type-caption flex items-center gap-3 text-foreground/70"
          >
            <Spinner size="sm" aria-hidden />
            {t("making.line", {
              title,
              template: templateWord(t, recipe.template),
            })}
          </p>
        </Shell>
      );
    case "failed":
      return (
        <Shell
          title={t("failed.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("failed.back")}
              </Button>
              <Button
                size="sm"
                color="primary"
                onPress={() => onMake(state.then)}
              >
                {resolveActionLabel("retry", "imperative", locale)}
              </Button>
            </>
          }
        >
          <ErrorNote
            message={t(props.refused ? "failed.refused" : "failed.line")}
          />
        </Shell>
      );
    case "made":
      return (
        <Shell
          title={t("made.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("made.edit")}
              </Button>
              <Button
                size="sm"
                color="primary"
                onPress={() => onMove({ do: "share" })}
              >
                {t("act.share")}
              </Button>
            </>
          }
        >
          <Preview {...props} recipe={recipe} />
          {made && (
            <>
              <SourceChangedNote pageId={made.pageId} />
              <Button
                as={Link}
                href={`/open/document/${made.pageId}`}
                size="sm"
                variant="flat"
                className="self-start"
              >
                {resolveActionLabel("open", "imperative", locale)}
              </Button>
            </>
          )}
        </Shell>
      );
    case "share":
      return (
        <Shell
          title={t("share.title")}
          onClose={onClose}
          foot={
            <>
              <Button
                size="sm"
                variant="light"
                onPress={() => onMove({ do: "personalize" })}
              >
                {t("share.back")}
              </Button>
              {state.sharing === "page" && !made && (
                <Button
                  size="sm"
                  color="primary"
                  onPress={() => onMake("share")}
                >
                  {t("share.make")}
                </Button>
              )}
            </>
          }
        >
          <ShareStep {...props} />
        </Shell>
      );
  }
}

function Personalize(props: PagePanelProps) {
  const { state, onMove, onMake, onClose, title } = props;
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const recipe = currentRecipe(state);
  const mine = useMyTemplates();
  const [naming, setNaming] = useState(false);
  return (
    <Shell
      title={t("panel.title")}
      onClose={onClose}
      more={
        // Naming a template is its own small step: the menu waits.
        !naming && (
          <More
            recipe={recipe}
            mine={mine}
            title={title}
            documentId={props.documentId}
            onSave={() => setNaming(true)}
          />
        )
      }
      foot={
        naming ? (
          <NameTemplate
            mine={mine}
            recipe={recipe}
            onDone={() => setNaming(false)}
          />
        ) : (
          <>
            <Button size="sm" variant="light" onPress={() => onMake("made")}>
              {t("act.justSave")}
            </Button>
            <Button
              size="sm"
              color="primary"
              onPress={() => onMove({ do: "share" })}
            >
              {t("act.share")}
            </Button>
          </>
        )
      }
    >
      <Tabs
        size="sm"
        variant="underlined"
        aria-label={t("type.label")}
        selectedKey={state.type}
        onSelectionChange={(key) =>
          onMove({ do: "type", type: key as PageType })
        }
      >
        {PAGE_TYPES.map((type) => (
          <Tab key={type} title={typeWord(t, type, locale)} />
        ))}
      </Tabs>
      <TemplateGallery recipe={recipe} mine={mine.list} onMove={onMove} />
      {mine.failed && (
        <ResourceRowError
          compact
          message={t("mine.unread")}
          onRetry={mine.retry}
        />
      )}
      <SettingsFields recipe={recipe} onMove={onMove} />
      <Preview {...props} recipe={recipe} />
    </Shell>
  );
}

/** What it will look like, with the document's own facts named under it. */
function Preview({
  documentId,
  workspaceId,
  recipe,
}: {
  documentId: string;
  workspaceId: string | null;
  recipe: PageRecipe;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  // Fresh each time the panel opens: the live editor changes the text without
  // telling this page.
  const text = trpc.documents.get.useQuery(
    { documentId, format: "readable" },
    { retry: false, staleTime: 0 }
  );
  const facts = trpc.documents.pageVariables.useQuery(
    { documentId },
    { retry: false }
  );
  if (text.isError || facts.isError) {
    return (
      <ResourceRowError
        compact
        message={t("preview.failed")}
        onRetry={() => {
          void text.refetch();
          void facts.refetch();
        }}
      />
    );
  }
  if (!text.data || !facts.data) {
    return (
      <div
        role="status"
        aria-label={t("preview.loading")}
        className="h-40 w-full shrink-0 animate-pulse rounded-xl bg-foreground/[0.04]"
      />
    );
  }
  const { title } = text.data.document;
  const values = {
    title,
    owner: facts.data.owner,
    date: pageDate(facts.data.date),
  };
  return (
    <div className="flex flex-col gap-2">
      <MadePagePreview
        documentId={documentId}
        workspaceId={workspaceId}
        title={title}
        markdown={text.data.content}
        variables={facts.data}
        recipe={recipe}
        label={t("preview.label", {
          type: typeWord(t, recipe.type, locale),
          template: templateWord(t, recipe.template),
        })}
      />
      <p className="type-label flex flex-wrap items-center gap-1.5 text-foreground/65">
        {t("variables.label")}
        {PAGE_VARIABLES.filter((name) => values[name]).map((name) => (
          <span
            key={name}
            title={values[name] ?? undefined}
            className="rounded-full px-2 font-mono ring-1 ring-inset ring-foreground/10"
          >
            {`{{${name}}}`}
          </span>
        ))}
      </p>
    </div>
  );
}

/** What is not the next move: keep this as a template, ask the AI. */
function More({
  recipe,
  mine,
  title,
  documentId,
  onSave,
}: {
  recipe: PageRecipe;
  mine: MyTemplates;
  title: string;
  documentId: string;
  onSave: () => void;
}) {
  const t = useT(PERSONALIZE_CATALOGS);
  const locale = useConsoleLocale();
  const own = myTemplateShown(mine.list, recipe);
  // Until a room can change the recipe itself, asking hands the request to
  // the person's own AI (the console's rule for an ask it cannot run: Kinds).
  const ask = async () => {
    try {
      await navigator.clipboard.writeText(
        t("ask.request", {
          title,
          link: currentShareLink(`/open/document/${documentId}`),
          type: typeWord(t, recipe.type, locale),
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
      <DropdownMenu aria-label={t("panel.more")}>
        {[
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

function NameTemplate({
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
