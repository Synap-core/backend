"use client";

/**
 * Display › Pages › one page, as its own full page (founder, 7 Dec 2026):
 * `/display/pages/<id>`.
 */
import { useParams } from "next/navigation";
import { displayItemKey } from "../../_lib/display-tabs";
import { PageItem } from "../_lib/pages-tab";

export default function DisplayPageItemPage() {
  const { id } = useParams<{ id: string }>();
  return <PageItem id={displayItemKey(id)} />;
}
