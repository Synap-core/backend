"use client";

/**
 * Display › Looks › one kind's look, as its own full page (founder, 7 Dec
 * 2026): `/building-blocks/looks/kinds/<slug>`.
 */
import { useParams } from "next/navigation";
import { displayItemKey } from "../../_lib/display-tabs";
import { LookItem } from "../../_lib/kind-looks/kind-looks-tab";

export default function DisplayLookPage() {
  const { slug } = useParams<{ slug: string }>();
  return <LookItem slug={displayItemKey(slug)} />;
}
