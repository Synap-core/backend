import { describe, it, expect } from "vitest";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  BUILDER_REF,
  SKILL_PACKAGES_THAT_UNLOCK,
  SKILL_STEMS_THAT_UNLOCK,
  TOOL_GROUP_NAMES,
  filterToolsForAccess,
  groupsForLoadSkillRef,
  isToolGroupRef,
  parseToolGroupRef,
  toolGroupRef,
  visibleToolNames,
} from "./tool-profiles.js";
import { BUILD_SKILLS } from "./tool-guidance.js";
import { entryToolNames, toolGroupMembers } from "./define-tool.js";

/**
 * Every seeded skill STEM on disk (`skills/<package>/*.md`) — what a bare
 * `load_skill` ref resolves to. Globbed, never hand-listed, so a skill added
 * tomorrow joins the collision check by existing.
 */
const SKILLS_ROOT = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../skills"
);
/** Every seeded skill as `system/<package>/<stem>`, the slug `ensureSystemSkills` gives it. */
const SKILL_SLUGS: string[] = readdirSync(SKILLS_ROOT, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) =>
    readdirSync(join(SKILLS_ROOT, d.name))
      .filter((f) => f.endsWith(".md"))
      .map((f) => `system/${d.name}/${f.slice(0, -3).toLowerCase()}`)
  );
const SKILL_STEMS: string[] = SKILL_SLUGS.map((s) => s.split("/")[2]!);
const packageOfSlug = (slug: string) => slug.split("/")[1]!;

/**
 * MCP tool profiles (V1 D4). A tool's place (entry or one group) is its
 * definition's `group`, so "every tool is entry or in exactly one group" holds
 * by construction (`define-tool.tripwire.test.ts` pins that every listed
 * tool is defined).
 */
describe("tool profiles", () => {
  it("the entry surface is the 9 tools of D4 + the goal and pick-up tools of plan v5 T1 + the relay door + the ask-the-person door + the dispatcher + the standing rules", () => {
    expect(entryToolNames().sort()).toEqual(
      [
        "synap_orient",
        "synap_ask",
        "synap_capture",
        "synap_list_tracks",
        "synap_start_track",
        "synap_get_session",
        "synap_start_session",
        "synap_update_session",
        "synap_wait_for_answer",
        "synap_post_message",
        "synap_relay_answer",
        "synap_ask_person",
        "synap_complete_session",
        "synap_load_skill",
        // A wish finds its ready goal or playbook without unlocking a group.
        "synap_match_playbooks",
        "synap_call_tool",
        // K2 W1 (founder decision k2-outside-agents, 22 Dec 2026): the
        // standing rules reach every agent that connects, entry keys too.
        "synap_standing",
      ].sort()
    );
  });

  it("legacy (NULL) and builder keys list every tool; an entry key reaches the 17 entry tools and its unlocked groups", () => {
    expect(visibleToolNames({ profile: null, groups: [] })).toBeNull();
    expect(visibleToolNames({ profile: "builder", groups: [] })).toBeNull();

    expect(entryToolNames()).toHaveLength(17);
    const entry = entryToolNames(true);
    const entryOnly = visibleToolNames({ profile: "entry", groups: [] })!;
    expect([...entryOnly].sort()).toEqual([...entry].sort());

    const withSchema = visibleToolNames({
      profile: "entry",
      groups: ["schema", "not-a-group"],
    })!;
    expect(withSchema.size).toBe(
      entry.length + toolGroupMembers(true).schema.length
    );
    expect(withSchema.has("synap_define_kind")).toBe(true);
    // An unknown stored group is ignored, never widened.
    expect(withSchema.has("synap_create_view")).toBe(false);
  });

  it("filterToolsForAccess narrows an entry key and passes everything else through", () => {
    const defs = [
      { name: "synap_ask" },
      { name: "synap_define_kind" },
      { name: "synap_create_view" },
    ];
    expect(
      filterToolsForAccess(defs, { profile: "entry", groups: [] }).map(
        (t) => t.name
      )
    ).toEqual(["synap_ask"]);
    expect(filterToolsForAccess(defs, { profile: null, groups: [] })).toEqual(
      defs
    );
  });

  it("load_skill refs resolve to groups: tools:builder = all, tools:<group> = itself, a teaching skill = what it teaches", () => {
    expect(BUILDER_REF).toBe("tools:builder");
    expect(groupsForLoadSkillRef(BUILDER_REF)).toEqual(TOOL_GROUP_NAMES);
    expect(groupsForLoadSkillRef(" tools:Schema ")).toEqual(["schema"]);
    expect(groupsForLoadSkillRef("system/synap/from-intent")).toEqual([
      "schema",
      "spaces",
      "tracks",
      "build",
      "capabilities",
    ]);
    expect(groupsForLoadSkillRef("writes.md")).toEqual(["data"]);
    expect(groupsForLoadSkillRef("catalog")).toEqual([]);
    expect(isToolGroupRef("tools:builder")).toBe(true);
    expect(isToolGroupRef("tools:tracks")).toBe(true);
    expect(isToolGroupRef("focus-sessions")).toBe(false);
    // A bare group name is NOT a group ref — it is a skill ref.
    expect(isToolGroupRef("tracks")).toBe(false);
    expect(isToolGroupRef("builder")).toBe(false);
    // An unknown name in the group namespace is reported, never widened.
    expect(parseToolGroupRef("tools:everything")).toBeNull();
  });

  it("group refs and skill stems never collide (skills globbed from skills/*/*.md)", () => {
    // Non-vacuity: the glob sees the real skills, including the two stems
    // that ARE also group names — the collision this namespace exists for.
    expect(SKILL_STEMS.length).toBeGreaterThan(40);
    expect(SKILL_STEMS).toContain("governance");
    expect(SKILL_STEMS).toContain("capabilities");

    // Every skill stem resolves as a SKILL, never as a group ref…
    expect(SKILL_STEMS.filter((stem) => isToolGroupRef(stem))).toEqual([]);
    // …and no group ref is itself a skill stem.
    const refs = [
      BUILDER_REF,
      ...TOOL_GROUP_NAMES.map((g) => toolGroupRef(g)),
    ].map((r) => r.toLowerCase());
    expect(refs.filter((r) => SKILL_STEMS.includes(r))).toEqual([]);
  });

  it("every skill that unlocks a group is a real skill file", () => {
    expect(SKILL_STEMS_THAT_UNLOCK.length).toBeGreaterThan(10);
    expect(
      SKILL_STEMS_THAT_UNLOCK.filter((stem) => !SKILL_STEMS.includes(stem))
    ).toEqual([]);
  });

  it("every package that unlocks a group is a real skill package", () => {
    const packages = new Set(SKILL_SLUGS.map(packageOfSlug));
    // Non-vacuity: the glob sees the packages the family rule exists for.
    expect(SKILL_PACKAGES_THAT_UNLOCK).toContain("synap-ui");
    expect(SKILL_PACKAGES_THAT_UNLOCK).toContain("synap-app");
    expect(SKILL_PACKAGES_THAT_UNLOCK.filter((p) => !packages.has(p))).toEqual(
      []
    );
  });

  it("every chapter of synap-ui and synap-app unlocks build, by full slug and by package/stem (derived from disk)", () => {
    const chapters = SKILL_SLUGS.filter((s) =>
      ["synap-ui", "synap-app"].includes(packageOfSlug(s))
    );
    // Non-vacuity: both packages' chapters, including their SKILL.md bundles.
    expect(chapters.length).toBeGreaterThan(20);
    expect(chapters).toContain("system/synap-ui/skill");
    expect(chapters).toContain("system/synap-app/overview");
    const missing = chapters.filter(
      (slug) =>
        !groupsForLoadSkillRef(slug).includes("build") ||
        !groupsForLoadSkillRef(slug.slice("system/".length)).includes("build")
    );
    expect(missing).toEqual([]);
    // `.md` and case are forgiven, as for a stem.
    expect(groupsForLoadSkillRef("System/Synap-UI/Views.md")).toContain(
      "build"
    );
  });

  it("the same stem in ANOTHER package does not borrow the family's groups (no stem-only over-unlock)", () => {
    const familyStems = new Set(
      SKILL_SLUGS.filter((s) =>
        SKILL_PACKAGES_THAT_UNLOCK.includes(packageOfSlug(s))
      ).map((s) => s.split("/")[2]!)
    );
    // The collisions this rule exists for: the same stem in another package.
    const twins = SKILL_SLUGS.filter(
      (s) =>
        !SKILL_PACKAGES_THAT_UNLOCK.includes(packageOfSlug(s)) &&
        familyStems.has(s.split("/")[2]!)
    );
    // Topic files only: a package's SKILL.md is generated (gitignored for
    // synap-design), so a `*/skill` twin may be absent from a fresh checkout.
    expect(twins).toContain("system/synap/governance");
    expect(twins).toContain("system/synap-market/overview");
    // A twin unlocks only what its OWN stem maps to, never `build` by family.
    const borrowed = twins.filter(
      (slug) =>
        groupsForLoadSkillRef(slug).includes("build") &&
        !groupsForLoadSkillRef(slug.split("/")[2]!).includes("build")
    );
    expect(borrowed).toEqual([]);
    // A bare stem carries no package: only the stem map applies.
    expect(groupsForLoadSkillRef("skill")).toEqual([]);
    expect(groupsForLoadSkillRef("overview")).toEqual([]);
    // Agent input never reaches Object.prototype.
    expect(groupsForLoadSkillRef("constructor")).toEqual([]);
    expect(groupsForLoadSkillRef("constructor/x")).toEqual([]);
  });

  it("the build path orient teaches (yourTools.build) names real skills that unlock build", () => {
    for (const ref of Object.values(BUILD_SKILLS)) {
      expect(SKILL_SLUGS).toContain(ref);
      expect(groupsForLoadSkillRef(ref)).toContain("build");
    }
  });
});
