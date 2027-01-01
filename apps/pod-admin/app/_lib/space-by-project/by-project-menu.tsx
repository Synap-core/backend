"use client";

/**
 * "For one project": the doors to a space as each of its projects sees it, one
 * rung away in the space page's header (never a column or an at-rest section).
 *
 * States: loading (a disabled button, no list yet), failed (a plain sentence
 * with Retry, never an empty menu), no project in this space (nothing drawn),
 * ready (the menu).
 */

import { useRouter } from "next/navigation";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { ChevronDown } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { projectSpaceHref } from "../lens/hrefs";
import { SCOPE_HOME_CATALOGS } from "../scope-home/copy";
import type { ProjectsRead } from "./model";
import { ResourceRowError } from "../../(admin)/components/resource-row";

export function ByProjectMenu({
  spaceId,
  read,
}: {
  spaceId: string;
  read: ProjectsRead;
}) {
  const router = useRouter();
  const t = useT(SCOPE_HOME_CATALOGS);
  if (read.state === "failed") {
    return (
      <ResourceRowError
        compact
        message={t("home.filter.failed")}
        onRetry={read.retry}
      />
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
          {t("home.filter.open")}
        </Button>
      </DropdownTrigger>
      <DropdownMenu
        aria-label={t("home.filter.label")}
        onAction={(key) => router.push(projectSpaceHref(String(key), spaceId))}
      >
        {projects.map((p) => (
          <DropdownItem key={p.id}>{p.name}</DropdownItem>
        ))}
      </DropdownMenu>
    </Dropdown>
  );
}
