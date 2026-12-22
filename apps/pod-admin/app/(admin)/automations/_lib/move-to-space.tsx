"use client";

/**
 * "Move to a space" on an automation's row, behind its ⋯ menu (one rung away:
 * moving is rare, the row's one act stays Pause / Turn on / Run now). The
 * sheet asks one thing, the destination, and moves through the one move door
 * (`automations.move` → `moveObjectDoor` → `moveToSpace`, shared with Hub REST
 * and MCP). The pod answers `moved`, `proposed` (it waits in Review: said as
 * success) or a refusal naming what would break (its webhook source, a
 * project, record or channel kept in another space), shown as it said it.
 * A pod-wide automation is not moved into one space (B-D2): no menu.
 */

import {
  Button,
  Dropdown,
  DropdownItem,
  DropdownMenu,
  DropdownTrigger,
  Select,
  SelectItem,
  addToast,
} from "@heroui/react";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";
import { trpc } from "../../../../lib/trpc";
import { ConfirmModal } from "../../components/confirm-modal";
import { automationsT } from "./copy";

export interface MovingAutomation {
  id: string;
  name: string;
  workspaceId: string;
}

/**
 * The pod's own message, only when it is plain text: a JSON-looking one
 * ("{" or "[") is dropped. Joined to the catalog's "failed" line.
 */
export function failureText(err: unknown, failed: string): string {
  const m = err instanceof Error ? err.message.trim() : "";
  return m && !m.startsWith("{") && !m.startsWith("[")
    ? `${failed} ${m}`
    : failed;
}

/** The row's ⋯ menu: one verb, "Move to a space…". */
export function AutomationRowMenu({
  name,
  onMove,
}: {
  name: string;
  onMove: () => void;
}) {
  const t = automationsT();
  const label = t("move.menu", { name });
  return (
    <Dropdown placement="bottom-end">
      <DropdownTrigger>
        <Button
          isIconOnly
          size="sm"
          variant="light"
          radius="md"
          aria-label={label}
          className="min-h-9 min-w-9 text-foreground/65"
        >
          <MoreHorizontal aria-hidden className="h-4 w-4" />
        </Button>
      </DropdownTrigger>
      <DropdownMenu aria-label={label}>
        <DropdownItem key="move" onPress={onMove}>
          {t("move.item")}
        </DropdownItem>
      </DropdownMenu>
    </Dropdown>
  );
}

/** The one confirm sheet: pick the space, move. */
export function MoveToSpaceSheet({
  moving,
  spaces,
  spacesFailed = false,
  onRetrySpaces,
  onClose,
  onMoved,
}: {
  moving: MovingAutomation | null;
  /** The spaces the viewer can name (their own, or every space for an admin). */
  spaces: ReadonlyArray<{ id: string; name: string }>;
  /** The spaces read failed: not the same fact as "no other space". */
  spacesFailed?: boolean;
  onRetrySpaces?: () => void;
  onClose: () => void;
  onMoved: () => Promise<void>;
}) {
  const t = automationsT();
  const move = trpc.automations.move.useMutation();
  const [to, setTo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = spaces.filter((s) => s.id !== moving?.workspaceId);
  const close = () => {
    setTo(null);
    setError(null);
    onClose();
  };

  async function moveNow() {
    if (!moving || !to) return;
    setError(null);
    const space = options.find((s) => s.id === to)?.name ?? "";
    try {
      const result = await move.mutateAsync({
        id: moving.id,
        workspaceId: to,
      });
      addToast({
        title:
          result.status === "proposed"
            ? t("move.proposed", { name: moving.name })
            : result.warnings.length > 0
              ? t("move.doneLapsed", { name: moving.name, space })
              : t("move.done", { name: moving.name, space }),
        color: "default",
      });
    } catch (err) {
      // The pod's refusal names what would break: shown when it is plain text.
      setError(failureText(err, t("move.failed")));
      return;
    }
    close();
    // The write is done: a failed refresh is a notice, never a "failed".
    try {
      await onMoved();
    } catch {
      addToast({ title: t("move.staleList"), color: "default" });
    }
  }

  return (
    <ConfirmModal
      isOpen={moving !== null}
      onClose={close}
      onConfirm={() => void moveNow()}
      title={t("move.title", { name: moving?.name ?? "" })}
      consequence={<>{t("move.body")}</>}
      confirmLabel={t("move.confirm")}
      confirmColor="primary"
      isPending={move.isPending}
      isConfirmDisabled={!to}
    >
      {spacesFailed ? (
        <div className="flex items-center gap-2 text-[12.5px] text-status-down">
          <span>{t("move.spacesFailed")}</span>
          {onRetrySpaces && (
            <Button size="sm" variant="light" onPress={onRetrySpaces}>
              {t("move.retry")}
            </Button>
          )}
        </div>
      ) : options.length === 0 ? (
        <p className="text-[12.5px] text-foreground/65">{t("move.none")}</p>
      ) : (
        <Select
          size="sm"
          radius="md"
          variant="bordered"
          label={t("move.to")}
          selectedKeys={to ? [to] : []}
          isDisabled={move.isPending}
          onSelectionChange={(keys) => {
            setTo(Array.from(keys as Set<string>)[0] ?? null);
            setError(null);
          }}
        >
          {options.map((s) => (
            <SelectItem key={s.id}>{s.name}</SelectItem>
          ))}
        </Select>
      )}
      {to && moving && (
        <p className="mt-2 text-[12.5px] text-foreground/65">
          {t("move.fromTo", {
            from:
              spaces.find((s) => s.id === moving.workspaceId)?.name ??
              t("move.fromUnknown"),
            to: options.find((s) => s.id === to)?.name ?? "",
          })}
        </p>
      )}
      {error && <p className="mt-2 text-[12.5px] text-status-down">{error}</p>}
    </ConfirmModal>
  );
}
