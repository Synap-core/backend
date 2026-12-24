"use client";

/**
 * The header moves of ANY connection, drawn once from the server's `actions`
 * (`controlsOf`): the ⋯ menu (destructive last, in danger colour) and the ONE
 * filled Reconnect. A page passes only what each move DOES (its existing write
 * door); a move the server did not offer, or the page has no door for, is not
 * drawn.
 */

import type { ReactNode } from "react";
import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { CONNECTION_CATALOGS } from "./connection-copy";
import {
  menuItemsOf,
  type ConnectionControls,
  type ConnectionHandlers,
} from "./connection-model";

export function ConnectionMenu({
  controls,
  handlers,
  extra = [],
}: {
  controls: ConnectionControls;
  handlers: ConnectionHandlers;
  /** Links that are not moves (e.g. open the tool), above the moves. */
  extra?: { key: string; label: string; href: string }[];
}): ReactNode {
  const t = useT(CONNECTION_CATALOGS);
  const items = menuItemsOf(controls, handlers);
  if (items.length === 0 && extra.length === 0) return undefined;
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={t("more.label")}
          title={t("more.label")}
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("more.label")}>
        {[
          ...extra.map((e) => (
            <DropdownItem key={e.key} href={e.href}>
              {e.label}
            </DropdownItem>
          )),
          ...items.map((m) => (
            <DropdownItem
              key={m.action}
              className={m.destructive ? "text-danger" : undefined}
              color={m.destructive ? "danger" : "default"}
              onPress={handlers[m.action as keyof ConnectionHandlers]}
            >
              {t(`action.${m.action}`)}
            </DropdownItem>
          )),
        ]}
      </DropdownMenu>
    </Dropdown>
  );
}

/** The ONE filled button: Reconnect, through the connect door the page knows. */
export function ReconnectButton({
  controls,
  href,
  external,
}: {
  controls: ConnectionControls;
  /** Where signing in again happens; null = no door is known (nothing is drawn). */
  href: string | null;
  external?: boolean;
}): ReactNode {
  const t = useT(CONNECTION_CATALOGS);
  if (controls.filled !== "reconnect" || !href) return undefined;
  return (
    <Button
      as="a"
      size="sm"
      radius="md"
      color="primary"
      href={href}
      {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {t("action.reconnect")}
    </Button>
  );
}
