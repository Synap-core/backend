"use client";

/**
 * Display › Cells › one cell, as its own full page (founder, 7 Dec 2026):
 * `/display/blocks/cells/<key>`, the key encoded (`consoleItemHref`).
 */
import { useParams } from "next/navigation";
import { displayItemKey } from "../../../_lib/display-tabs";
import { CellItem } from "../_lib/cell-item";

export default function DisplayCellPage() {
  const { key } = useParams<{ key: string }>();
  return <CellItem cellKey={displayItemKey(key)} />;
}
