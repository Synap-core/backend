"use client";

/**
 * `/members/[id]` — one person in the console (`personHref`), keyed by their
 * user id. The console frame of an agent's page (crumb back to People); the
 * body is `PersonObject`. A pod admin's page (`route-policy` opens `/members`
 * exactly, nothing under it).
 */

import { useParams, useRouter } from "next/navigation";
import { navHref } from "../../../../lib/console-nav";
import { navWord } from "../../components/copy";
import { consoleFrame } from "../../../_lib/object/views/object-frame";
import { useConsoleRole } from "../../components/side-nav-role";
import { PersonObject } from "../_lib/person-object";

const FRAME = consoleFrame({
  get label() {
    return navWord("members");
  },
  href: navHref("members"),
});

export default function PersonPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const viewerIsPodAdmin = useConsoleRole() === "admin";
  return (
    <PersonObject
      id={id}
      frame={FRAME}
      viewerIsPodAdmin={viewerIsPodAdmin}
      onRemoved={() => router.replace(navHref("members"))}
    />
  );
}
