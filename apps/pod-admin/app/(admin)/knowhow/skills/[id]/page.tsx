"use client";

/**
 * `/knowhow/skills/[id]` — one instruction skill in the console, its home
 * (founder, 10–11 Dec 2026: one object, one home). The page is
 * `SkillObject`, the same body `/open/skill/:id` draws in the receiver card
 * (where a member lands); this route only supplies the console frame, its
 * crumb back to Skills.
 */

import { useParams } from "next/navigation";
import { navHref, navLabel } from "../../../../../lib/console-nav";
import { consoleFrame } from "../../../../_lib/object/views/object-frame";
import { SkillObject } from "../../../../_lib/object/views/skill-object";

const FRAME = consoleFrame({
  label: navLabel("skills"),
  href: navHref("skills"),
});

export default function KnowhowSkillPage() {
  const { id: raw } = useParams<{ id: string }>();
  return (
    <SkillObject id={decodeURIComponent(raw)} frame={FRAME} knowhow="skill" />
  );
}
