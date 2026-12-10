"use client";

/**
 * "All projects": the space Home's project filter, one rung away in the page
 * header (never a column or an at-rest section). Its menu lists the projects
 * homed in or used by the space; the choice is the page's `?project=`.
 *
 * States: loading (a disabled button, no list yet), failed (a plain sentence
 * with Retry, never an empty menu), no project in this space (nothing drawn:
 * there is nothing to narrow to), ready (the menu).
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ChevronDown } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { SCOPE_HOME_CATALOGS } from "../scope-home/copy";
import type { ProjectsRead, SpaceProject } from "./model";

const ALL = "__all__";

export function ProjectFilterMenu({
  read,
  selected,
  onSelect,
}: {
  read: ProjectsRead;
  selected: SpaceProject | null;
  /** A project id, or null for all projects. */
  onSelect: (id: string | null) => void;
}) {
  const t = useT(SCOPE_HOME_CATALOGS);
  if (read.state === "failed") {
    return (
      <span role="alert" className="flex items-center gap-2 text-small">
        <span className="text-status-down">{t("home.filter.failed")}</span>
        <Button size="sm" variant="flat" radius="md" onPress={read.retry}>
          {t("home.filter.retry")}
        </Button>
      </span>
    );
  }
  if (read.state === "ready" && read.projects.length === 0) return null;
  const projects = read.state === "ready" ? read.projects : [];
  return (
    <Dropdown>
      <DropdownTrigger>
        <Button
          size="sm"
          variant="flat"
          radius="md"
          isDisabled={read.state === "loading"}
          endContent={<ChevronDown className="h-3.5 w-3.5" aria-hidden />}
          aria-label={t("home.filter.label")}
        >
          {selected ? selected.name : t("home.filter.all")}
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("home.filter.label")}
        selectionMode="single"
        disallowEmptySelection
        selectedKeys={[selected?.id ?? ALL]}
        onAction={(key) => onSelect(key === ALL ? null : String(key))}
      >
        {[
          <DropdownItem key={ALL}>{t("home.filter.all")}</DropdownItem>,
          ...projects.map((p) => (
            <DropdownItem key={p.id}>{p.name}</DropdownItem>
          )),
        ]}
      </DropdownMenu>
    </Dropdown>
  );
}
