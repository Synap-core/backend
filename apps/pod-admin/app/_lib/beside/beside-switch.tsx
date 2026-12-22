"use client";

/**
 * The person's switch ("Always open in this tab", and back), where it bites
 * (founder, 18 Dec 2026: a room opens in the side panel by default): the
 * panel's head More, and the More window control over a page cell in full
 * screen (`page-window.ts`). Never over a page cell in the side panel: the
 * cell has its own ⋯ (founder, 22 Dec 2026). The console's side nav keeps
 * its own (`scope-side-nav.tsx`).
 *
 * Outside a beside host it draws nothing: there is no switch to turn.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  addToast,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useT } from "../../../lib/i18n/locale-provider";
import { useBeside } from "./beside-host";
import { CATALOGS } from "./copy";

/** Turn the switch over, and say what it does now. Null outside a host. */
export function useBesideToggle(): (() => void) | null {
  const door = useBeside();
  const t = useT(CATALOGS);
  if (!door) return null;
  return () => {
    const next = !door.on;
    door.setOn(next);
    addToast({
      title: t(next ? "panel.switch.onDone" : "panel.switch.offDone"),
      color: "default",
    });
  };
}

/**
 * The More window control over a page cell: the switch, as its one item.
 * Turning it OFF is offered only where it can be undone (`canSwitchOff`);
 * turning it back ON always.
 */
export function BesideSwitchControl() {
  const door = useBeside();
  const toggle = useBesideToggle();
  const t = useT(CATALOGS);
  if (!door || !toggle) return null;
  const item = door.on ? "switch-off" : "switch-on";
  if (item === "switch-off" && !door.canSwitchOff) return null;
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="full"
          aria-label={t("panel.more")}
          title={t("panel.more")}
          className="bg-background/80 backdrop-blur-sm"
        >
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={t("panel.more")}>
        <DropdownItem key={item} onPress={toggle}>
          {t(item === "switch-off" ? "panel.switch.off" : "panel.switch.on")}
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  );
}
