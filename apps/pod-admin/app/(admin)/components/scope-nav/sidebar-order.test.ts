/**
 * The pod sidebar and a space's or project's sidebar list their shared
 * sections in ONE order (founder, 21 Dec 2026): Interfaces, Data, Engine. Both
 * are derived here, never typed twice, so one cannot move without the other.
 */
import { spaceNav } from "@synap-core/types/space-nav";
import { describe, expect, it } from "vitest";
import { navFor } from "../../../../lib/console-nav";

describe("the pod sidebar and the scope sidebars share one section order", () => {
  const pod = navFor("admin")
    .flatMap((g) => g.sections)
    .map((s) => s.section.id as string);

  for (const scope of [
    { kind: "workspace", id: "w1" },
    { kind: "project", id: "p1" },
  ] as const) {
    it(`a ${scope.kind}'s sections appear in the pod sidebar's relative order`, () => {
      const scoped = spaceNav({ scope })
        .sections.map((r) =>
          r.target.kind === "section" ? r.target.section : null
        )
        .filter((id): id is NonNullable<typeof id> => id !== null);
      // Non-vacuous: the scope lists more than one section, all in the pod's.
      expect(scoped.length).toBeGreaterThan(1);
      for (const id of scoped) expect(pod, id).toContain(id);
      expect(pod.filter((id) => scoped.includes(id as never))).toEqual(scoped);
    });
  }
});
