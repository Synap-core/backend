"use client";

/**
 * Changing which cell draws a part of a kind's look, step by step, inside
 * the inspector (it replaces the "Change how X looks" dialog): pick what is
 * missing (the cell for a kind's part, or the kind for a cell), then for
 * whom, then Apply. One door underneath, `useLookWrite`.
 *
 * Only what fits is offered: the cells made for that part
 * (`pickableCells`), and "Only me" or "Everyone in the pod". "Everyone in
 * the pod" is chosen first, as the dialog did.
 */
import { Button, Select, SelectItem } from "@heroui/react";
import { useState } from "react";
import { SegmentedChoice } from "../../../components/segmented-choice";
import { kindLooksT } from "./copy";
import {
  pickableCells,
  type CellMetaLike,
  type KindLookRow,
  type LookPart,
} from "./kind-looks-model";
import { useLookWrite } from "./use-look-write";

/** The scopes a change made here may take (see `use-look-write.ts`). */
const SCOPES = ["user", "pod"] as const;
type ConsoleScope = (typeof SCOPES)[number];

export function ChangeLook({
  part,
  kind,
  kinds,
  cellKey,
  cells,
  onDone,
}: {
  part: LookPart;
  /** The kind whose part changes; absent: the person picks one of `kinds`. */
  kind?: KindLookRow;
  kinds?: readonly KindLookRow[];
  /** The cell to apply; absent: the person picks one of `cells`. */
  cellKey?: string;
  cells?: {
    data?: readonly CellMetaLike[];
    isError: boolean;
    isLoading: boolean;
  };
  onDone: () => void;
}) {
  const t = kindLooksT();
  const { send, isPending } = useLookWrite();
  const [pickedKind, setPickedKind] = useState<string | null>(null);
  const [pickedCell, setPickedCell] = useState<string | null>(null);
  const [scope, setScope] = useState<ConsoleScope>("pod");
  const target = kind ?? kinds?.find((k) => k.slug === pickedKind) ?? null;
  const cell = cellKey ?? pickedCell;
  const options = pickableCells(cells?.data ?? [], part);
  return (
    <div className="flex flex-col gap-3 rounded-lg py-1">
      {!kind && (
        <Select
          size="sm"
          radius="md"
          variant="bordered"
          label={t("change.kind")}
          placeholder={t("change.kindPlaceholder")}
          selectedKeys={pickedKind ? [pickedKind] : []}
          onSelectionChange={(keys) =>
            setPickedKind(Array.from(keys as Set<string>)[0] ?? null)
          }
        >
          {(kinds ?? []).map((k) => (
            <SelectItem key={k.slug}>{k.name}</SelectItem>
          ))}
        </Select>
      )}
      {!cellKey &&
        (cells?.isError ? (
          <p className="text-[12.5px] text-status-down">
            {t("change.cellsFailed")}
          </p>
        ) : !cells?.isLoading && options.length === 0 ? (
          <p className="text-[12.5px] text-foreground/65">
            {t("change.noCells")}
          </p>
        ) : (
          <Select
            size="sm"
            radius="md"
            variant="bordered"
            label={t("change.cell")}
            placeholder={t("change.cellPlaceholder")}
            isLoading={cells?.isLoading}
            selectedKeys={pickedCell ? [pickedCell] : []}
            onSelectionChange={(keys) =>
              setPickedCell(Array.from(keys as Set<string>)[0] ?? null)
            }
          >
            {options.map((c) => (
              <SelectItem key={c.typeKey}>{c.name}</SelectItem>
            ))}
          </Select>
        ))}
      {/* The next step shows once the previous one is answered. */}
      {target && cell && (
        <>
          <div className="flex flex-col gap-1">
            <span className="text-[12px] text-foreground/65">
              {t("change.for")}
            </span>
            <SegmentedChoice<ConsoleScope>
              ariaLabel={t("change.for")}
              active={scope}
              onSelect={setScope}
              options={SCOPES.map((s) => ({
                key: s,
                label: t(`change.for.${s}`),
              }))}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              radius="md"
              color="primary"
              isLoading={isPending}
              onPress={() =>
                send(
                  {
                    kind: {
                      slug: target.slug,
                      name: target.name,
                      workspaceId: target.workspaceId,
                    },
                    part,
                    cellKey: cell,
                    scope,
                  },
                  onDone
                )
              }
            >
              {t("change.submit")}
            </Button>
            <Button size="sm" radius="md" variant="light" onPress={onDone}>
              {t("change.cancel")}
            </Button>
          </div>
        </>
      )}
      {!(target && cell) && (
        <div>
          <Button size="sm" radius="md" variant="light" onPress={onDone}>
            {t("change.cancel")}
          </Button>
        </div>
      )}
    </div>
  );
}
