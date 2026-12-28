"use client";

/**
 * `/knowhow/rules/[id]` — one rule in the console, its home (founder, 10–11
 * Dec 2026: one object, one home). A rule is a `skills` row, so the page is
 * `SkillObject` (which names it a Rule and draws Know-how's rule parts), the
 * same body `/open/skill/:id` draws in the receiver card; this route only
 * supplies the console frame, its crumb back to Rules. Not `/rules/<id>`:
 * that address still answers Automations' old links (console-nav).
 */

import { useParams } from "next/navigation";
import { navHref } from "../../../../../lib/console-nav";
import { navWord } from "../../../components/copy";
import { consoleFrame } from "../../../../_lib/object/views/object-frame";
import { SkillObject } from "../../../../_lib/object/views/skill-object";

const FRAME = consoleFrame({
  get label() {
    return navWord("rules");
  },
  href: navHref("rules"),
});

export default function KnowhowRulePage() {
  const { id: raw } = useParams<{ id: string }>();
  return (
    <SkillObject id={decodeURIComponent(raw)} frame={FRAME} knowhow="rule" />
  );
}
