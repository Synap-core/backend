"use client";

/**
 * Where the Page panel and a made page's Share open: beside their button on a
 * wide window, a sheet on a phone (full height, or as tall as what it holds
 * from the bottom), so the filled button is always in reach. The host is chosen when it opens and kept until it closes: turning a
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
import { SM_UP, useMediaQuery } from "../../../lib/use-media-query";

export function PanelHost({
  isOpen,
  onOpenChange,
  label,
  button,
  mark,
  name,
  tip,
  running,
  width,
  sheet = "full",
  children,
}: {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  /** What opens, in words. */
  label: string;
  /** The button's words. */
  button: string;
  /** Beside the button's words: how what it opens stands now. */
  mark?: ReactNode;
  /** The button's words and its mark, said. */
  name?: string;
  /** What a pointer resting on the button is told. */
  tip?: string;
  /** Something it started is under way: the button turns. */
  running: boolean;
  /** Its width beside the button, as a class. */
  width: string;
  /** On a phone: the whole height, or only what it needs, from the bottom. */
  sheet?: "full" | "bottom";
  /** Told whether it is in a sheet, which has no button to press again. */
  children: ReactNode | ((inSheet: boolean) => ReactNode);
}) {
  const fits = useMediaQuery(SM_UP);
  const [wide, setWide] = useState(fits);
  if (!isOpen && wide !== fits) setWide(fits);
  const door = {
    size: "sm",
    color: "primary",
    radius: "md",
    className: "shrink-0",
    "aria-label": name,
    title: tip,
    endContent: mark,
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
            {typeof children === "function" ? children(false) : children}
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
        {...(sheet === "bottom" && {
          placement: "bottom" as const,
          classNames: {
            wrapper: "h-dvh items-end",
            base: "h-auto min-h-0 !rounded-t-3xl",
          },
        })}
      >
        <ModalContent aria-label={label}>
          <div
            className={
              sheet === "bottom"
                ? "flex max-h-[85dvh] min-h-0 w-full flex-col pb-[env(safe-area-inset-bottom)]"
                : "flex h-dvh min-h-0 w-full flex-col"
            }
          >
            {typeof children === "function" ? children(true) : children}
          </div>
        </ModalContent>
      </Modal>
    </>
  );
}
