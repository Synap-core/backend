"use client";

/**
 * One saved view as the Views lists draw it: a gallery card or a row, one
 * door to the view's page (`/open/view/:id`), its mark when this console
 * cannot show it, and, where the list may act on it, Rename and Delete
 * behind ⋯.
 */
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { useT } from "../../../../../lib/i18n/locale-provider";
import { formatRelative } from "../../../../../lib/format";
import { openIn } from "../../../../../lib/open-in";
import { CardPreview, typeMark } from "../../../components/card-preview";
import { GalleryCard } from "../../../components/gallery-card";
import { ResourceRow } from "../../../components/resource-row";
import { StatusPill } from "../../../components/status-pill";
import { CATALOGS } from "./copy";
import type { AdminViewRow } from "./views-model";

export interface ViewActs {
  onRename: () => void;
  onDelete: () => void;
}

export function viewName(row: AdminViewRow, untitled: string): string {
  return row.name?.trim() || untitled;
}

function viewWhere(row: AdminViewRow, podWide: string): string | null {
  return row.workspaceName ?? (row.workspaceId ? null : podWide);
}

/** A state is a mark: only a view this console cannot show carries one. */
function ViewMark({ drawn }: { drawn: boolean | null }) {
  const t = useT(CATALOGS);
  if (drawn !== false) return null;
  return <StatusPill kind="unknown" label={t("mark.app")} />;
}

/** A view in the gallery: its identity card, one door to its page. */
export function ViewCard({
  row,
  drawn,
  acts,
}: {
  row: AdminViewRow;
  drawn: boolean | null;
  /** Rename and Delete; none where the list is read only. */
  acts?: ViewActs;
}) {
  const t = useT(CATALOGS);
  const name = viewName(row, t("row.untitled"));
  // The view's lens mark: its own icon and colour (kanban, calendar, …).
  const mark = typeMark("view", row.type, humanizeToken(row.type));
  return (
    <li data-row-id={row.id} className="contents">
      <GalleryCard
        href={openIn({ kind: "object", objectKind: "view", id: row.id }).href}
        Icon={mark.Icon}
        color={mark.color}
        title={name}
        chip={mark.word}
        preview={<CardPreview mark={mark} />}
        description={[
          viewWhere(row, t("row.podWide")),
          t("row.changed", { when: formatRelative(row.updatedAt) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        foot={<ViewMark drawn={drawn} />}
        actions={acts ? <ViewMenu name={name} {...acts} /> : undefined}
      />
    </li>
  );
}

/** Rename and Delete, behind the row's or the card's ⋯. */
function ViewMenu({ name, onRename, onDelete }: ViewActs & { name: string }) {
  const t = useT(CATALOGS);
  return (
    <Dropdown>
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("action.more", { name })}
          className="text-foreground/55"
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("action.more", { name })}>
        <DropdownItem
          key="rename"
          startContent={<Pencil className="h-3.5 w-3.5" />}
          onPress={onRename}
        >
          {t("action.rename")}
        </DropdownItem>
        <DropdownItem
          key="delete"
          color="danger"
          startContent={<Trash2 className="h-3.5 w-3.5" />}
          onPress={onDelete}
        >
          {t("action.delete")}
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  );
}

export function ViewRowView({
  row,
  drawn,
  acts,
}: {
  row: AdminViewRow;
  /** `null` = not known (the renderers' read failed): no mark. */
  drawn: boolean | null;
  acts?: ViewActs;
}) {
  const t = useT(CATALOGS);
  const name = viewName(row, t("row.untitled"));
  const href = openIn({ kind: "object", objectKind: "view", id: row.id }).href;
  const mark = typeMark("view", row.type, humanizeToken(row.type));
  return (
    <li data-row-id={row.id}>
      <ResourceRow
        Icon={mark.Icon}
        color={mark.color}
        primary={name}
        secondary={[
          humanizeToken(row.type),
          viewWhere(row, t("row.podWide")),
          t("row.changed", { when: formatRelative(row.updatedAt) }),
        ]
          .filter(Boolean)
          .join(" · ")}
        status={
          drawn === false
            ? { kind: "unknown", label: t("mark.app") }
            : undefined
        }
        wrap
        actions={
          <div className="flex items-center gap-1">
            <Button
              as={Link}
              href={href}
              size="sm"
              variant="light"
              radius="md"
              className="text-foreground/65"
              aria-label={`${t("action.open")} ${name}`}
            >
              {t("action.open")}
            </Button>
            {acts && <ViewMenu name={name} {...acts} />}
          </div>
        }
      />
    </li>
  );
}
