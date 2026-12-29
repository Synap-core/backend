"use client";

/**
 * Where the Page panel and a made page's Share open: beside their button on a
 * wide window, a full-height sheet on a phone, so the filled button is always
 * in reach. The host is chosen when it opens and kept until it closes: turning a
 * phone, or narrowing a window, takes nothing half filled in away.
 */

import { useState, type ReactNode } from "react";
import {
  Button,
  Modal,
  ModalContent,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Spinner,
} from "@heroui/react";
import { X } from "lucide-react";
import { resolveActionLabel } from "@synap-core/types/vocabulary";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { SM_UP, useMediaQuery } from "../../../lib/use-media-query";

export function PanelHost({
  isOpen,
  onOpenChange,
  label,
  button,
  running,
  width,
  sheetTitle,
  children,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** What opens, in words. */
  label: string;
  /** The button's words. */
  button: string;
  /** Something it started is under way: the button turns. */
  running: boolean;
  /** Its width beside the button, as a class. */
  width: string;
  /** The sheet's title and Close, for content that has none of its own. */
  sheetTitle?: string;
  children: ReactNode;
}) {
  const locale = useConsoleLocale();
  const fits = useMediaQuery(SM_UP);
  const [wide, setWide] = useState(fits);
  if (!isOpen && wide !== fits) setWide(fits);
  const door = {
    size: "sm",
    color: "primary",
    radius: "md",
    className: "shrink-0",
    startContent: running ? (
      <Spinner size="sm" color="current" aria-hidden />
    ) : undefined,
  } as const;
  if (wide) {
    return (
      <Popover
        placement="bottom-end"
        isOpen={isOpen}
        onOpenChange={onOpenChange}
      >
        <PopoverTrigger>
          <Button {...door}>{button}</Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={label}
          className={`${width} max-w-[92vw] items-stretch p-0`}
        >
          <div className="flex max-h-[calc(100dvh-5rem)] w-full flex-col">
            {children}
          </div>
        </PopoverContent>
      </Popover>
    );
  }
  return (
    <>
      <Button
        {...door}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onPress={() => onOpenChange(true)}
      >
        {button}
      </Button>
      <Modal
        isOpen={isOpen}
        onClose={() => onOpenChange(false)}
        size="full"
        hideCloseButton
      >
        <ModalContent aria-label={label}>
          <div className="flex h-dvh min-h-0 w-full flex-col">
            {sheetTitle && (
              <div className="flex items-center gap-1 px-4 pt-3">
                <h2 className="type-row-title min-w-0 flex-1 truncate font-medium text-foreground">
                  {sheetTitle}
                </h2>
                <Button
                  isIconOnly
                  size="sm"
                  variant="light"
                  radius="md"
                  aria-label={resolveActionLabel("close", "imperative", locale)}
                  onPress={() => onOpenChange(false)}
                >
                  <X className="h-4 w-4" aria-hidden />
                </Button>
              </div>
            )}
            {children}
          </div>
        </ModalContent>
      </Modal>
    </>
  );
}
