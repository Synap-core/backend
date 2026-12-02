/**
 * THE START BLOCK and the GENERATED always-on skill "how we work here"
 * (space contract lot L2, plan 97135f3c §5; founder spec 3c7c61cf).
 *
 * Both are RENDERINGS of the derived contract (`space-contract.ts`): nothing
 * here reads the pod, stores a row or invents a word about the space.
 *
 *   `buildSpaceStart(contract)`       the small block orient returns, pinned on
 *                                     a space, under the key `start` (L1's full
 *                                     orient keeps `contract`; `startHere` is
 *                                     the pod-wide briefing). Every part says
 *                                     where it stands: derived, missing (the
 *                                     space does not declare it) or unavailable
 *                                     (the read failed). A space with no
 *                                     lifecycle says so; it never gets a path.
 *   `renderHowWeWorkHere(start)`      the same facts as the text of the
 *                                     always-on skill, capped whole-line.
 *
 * WORDS. This is a runtime response and a prompt, not a tool description: it
 * names ACTIONS, never a tool (the Control Plane rewrites tool names only in
 * tool descriptions, `buildNote` in `discover.ts`). English only (MCP text,
 * prompts and skills are never translated, `rules/i18n`). Kind words come from
 * the vocabulary door. Every string a person or a template wrote (space name,
 * purpose, labels) goes through `oneLine`: it reaches a prompt.
 *
 * The caps below keep the block at a few hundred tokens; what a cap cuts is
 * COUNTED (`…Total`), never silent.
 */
import {
  nextMainPathStep,
  stepsFromLifecycle,
  type LifecycleCategory,
  type LifecycleOption,
} from "@synap-core/types/lifecycle";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import type { ContractField, SpaceContract } from "./space-contract.js";

/** The slug the generated skill is served under (never a stored row). */
export const HOW_WE_WORK_SLUG = "space-how-we-work-here";

export const START_CAPS = {
  steps: 12,
  waits: 6,
  rules: 8,
  skills: 6,
  sides: 5,
  /** Chars of the skill body; over it, whole optional lines are shed. */
  skillChars: 3_000,
} as const;

export interface StartStep {
  key: string;
  label: string;
  /** Who moves a thing INTO this step. */
  movedBy: "person" | "agent" | "nobody declared";
  /** The playbooks that own the step (empty when nobody declared it). */
  by: string[];
  /** An approval gate on the step, as the flow declares it. */
  gate: string | null;
  /** Things standing on this step now. */
  count: number;
}

export interface SpaceStart {
  workspaceId: string;
  name: string;
  derivedAt: string;
  /** What to do first, in words (no tool names). */
  first: string;
  purpose: ContractField<{ purpose: string | null; persona: string | null }>;
  path: ContractField<{
    /** The main object's kind (its noun is `mainNoun`). */
    main: string;
    mainNoun: string;
    steps: StartStep[];
    stepsTotal: number;
  }>;
  /** Things standing before a step only a person can take. */
  waitsOnPerson: ContractField<
    Array<{ status: string; label: string; count: number; next: string }>
  >;
  /** Rules the space declares, with the playbooks that read each. */
  rules: ContractField<{
    items: Array<{ key: string; readBy: string[] }>;
    total: number;
    /** False when the contract capped its readers: an empty `readBy` is then not "none". */
    readersComplete: boolean;
  }>;
  /** Skills the space declares always on (the generated one is separate). */
  skills: ContractField<{
    items: Array<{ slug: string; when?: string }>;
    total: number;
  }>;
  sideSpaces: ContractField<{
    items: Array<{ domain: string; role: string | null; why: string | null }>;
    total: number;
    /** Declared side spaces the reader cannot see: counted, never named. */
    hidden: number;
  }>;
  /** The generated always-on skill: what it is called and what it is made of. */
  howWeWork: { slug: string; note: string };
  /** What the person owes beyond the path: another part of the same reply. */
  asksOwed: string;
}

/** One line of prompt-safe text: no newlines, no markup that could open a block. */
export function oneLine(text: string | null | undefined, max = 160): string {
  if (!text) return "";
  const flat = text
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[`#>*_|]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

const derived = <T>(from: string[], value: T): ContractField<T> => ({
  status: "derived",
  from,
  value,
});

const asOptions = (
  states: Array<{
    key: string;
    label: string;
    category: string;
    humanOnly: boolean;
  }>
): { options: LifecycleOption[] } => ({
  options: states.map((s) => ({
    key: s.key,
    label: s.label,
    category: s.category as LifecycleCategory,
    ...(s.humanOnly ? { humanOnly: true } : {}),
  })),
});

export function buildSpaceStart(contract: SpaceContract): SpaceStart {
  const from = ["space.contract"];

  // ── path: the MAIN object's lifecycle, on the shared main-path rule ──
  type Path = SpaceStart["path"];
  type Waits = SpaceStart["waitsOnPerson"];
  let path: Path;
  let waits: Waits;
  if (contract.objects.status !== "derived") {
    const f = contract.objects as ContractField<never>;
    path = f;
    waits = f;
  } else {
    const main = contract.objects.value.find((k) => k.role === "main");
    if (!main) {
      path = {
        status: "missing",
        reason: "The space declares no main object, so it has no path.",
      };
      waits = path as ContractField<never>;
    } else if (main.lifecycle.status !== "derived") {
      const f = main.lifecycle as ContractField<never>;
      path = f;
      waits = f;
    } else {
      const { states } = main.lifecycle.value;
      const decl = asOptions(states);
      const mainSteps = stepsFromLifecycle(decl, null);
      const byKey = new Map(states.map((s) => [s.key, s]));
      const steps: StartStep[] = mainSteps.map((m) => {
        const s = byKey.get(m.key)!;
        const owners = s.owners;
        const gate = owners.find((o) => o.gate)?.gate ?? null;
        return {
          key: s.key,
          label: oneLine(s.label, 60),
          movedBy: s.humanOnly
            ? "person"
            : owners.length > 0
              ? "agent"
              : "nobody declared",
          by: [...new Set(owners.map((o) => oneLine(o.playbook, 60)))].slice(
            0,
            3
          ),
          gate,
          count: s.count,
        };
      });
      path = derived(["flow.of", ...from], {
        main: main.profileSlug,
        mainNoun: resolveObjectNoun(main.profileSlug),
        steps: steps.slice(0, START_CAPS.steps),
        stepsTotal: steps.length,
      });
      const waiting = steps.flatMap((s) => {
        const next = nextMainPathStep(decl, s.key);
        const to = next.found ? next.next : null;
        const done = byKey.get(s.key)?.category === "done";
        return !done && s.count > 0 && to?.humanOnly
          ? [
              {
                status: s.key,
                label: s.label,
                count: s.count,
                next: oneLine(to.label, 60),
              },
            ]
          : [];
      });
      waits = derived(["flow.of", ...from], waiting.slice(0, START_CAPS.waits));
    }
  }

  // ── rules: declared keys, each with the playbooks that read it ──
  const rules: SpaceStart["rules"] =
    contract.rules.status !== "derived"
      ? (contract.rules as ContractField<never>)
      : (() => {
          const { declared, readers } = contract.rules.value;
          const readBy = (key: string) =>
            readers
              .filter((r) => r.ref === `skill:${key}`)
              .flatMap((r) => r.playbooks)
              .map((p) => oneLine(p, 60));
          const { readers: r } = contract.totals;
          return derived(["space brief", "playbook guidance"], {
            readersComplete: r.total <= r.shown && !r.atLeast,
            items: declared.slice(0, START_CAPS.rules).map((key) => ({
              key: oneLine(key, 80),
              readBy: readBy(key),
            })),
            total: declared.length,
          });
        })();

  // ── always-on skills the space declares ──
  const skills: SpaceStart["skills"] =
    contract.skills.status !== "derived"
      ? (contract.skills as ContractField<never>)
      : (() => {
          const always = contract.skills.value.filter(
            (s) => s.mode === "always"
          );
          return always.length === 0
            ? {
                status: "missing" as const,
                reason: "The space declares no always-on skill.",
              }
            : derived(["space brief"], {
                items: always.slice(0, START_CAPS.skills).map((s) => ({
                  slug: oneLine(s.slug, 80),
                  ...(s.when ? { when: oneLine(s.when, 120) } : {}),
                })),
                total: always.length,
              });
        })();

  // ── side spaces and why ──
  const sideSpaces: SpaceStart["sideSpaces"] =
    contract.sideSpaces.status !== "derived"
      ? (contract.sideSpaces as ContractField<never>)
      : (() => {
          const { sources, usedBy, hiddenSources } = contract.sideSpaces.value;
          const items = [
            ...sources.map((s) => ({
              domain: oneLine(s.domain, 60),
              role: s.role ? oneLine(s.role, 40) : null,
              why: s.why ? oneLine(s.why, 120) : null,
            })),
            ...usedBy.map((u) => ({
              domain: oneLine(u.projectName, 60),
              role: "project",
              why: u.why ? oneLine(u.why, 120) : null,
            })),
          ];
          return derived(["space edges", "project uses"], {
            items: items.slice(0, START_CAPS.sides),
            total: items.length,
            hidden: hiddenSources,
          });
        })();

  const first = firstGesture(path);
  return {
    workspaceId: contract.workspaceId,
    name: oneLine(contract.name, 80),
    derivedAt: contract.derivedAt,
    first,
    purpose:
      contract.purpose.status === "derived"
        ? derived(from, {
            purpose: contract.purpose.value.purpose
              ? oneLine(contract.purpose.value.purpose, 240)
              : null,
            persona: contract.purpose.value.persona
              ? oneLine(contract.purpose.value.persona, 240)
              : null,
          })
        : contract.purpose,
    path,
    waitsOnPerson: waits,
    rules,
    skills,
    sideSpaces,
    howWeWork: {
      slug: HOW_WE_WORK_SLUG,
      note: "An always-on skill of the same name carries these facts into agent turns. It is generated from the space's declarations at read time and never stored.",
    },
    asksOwed:
      "Questions and approvals the person owes are in startHere.owedByPerson.",
  };
}

/** What to do first, from the path alone: never a path the space lacks. */
function firstGesture(path: SpaceStart["path"]): string {
  if (path.status === "derived") {
    const noun = path.value.mainNoun || path.value.main;
    return (
      `Read \`path\`: it is how work moves in this space. ` +
      `New work is a ${noun} (kind ${path.value.main}), not a generic note or task. ` +
      `Move a status only through the status-move door, passing the status you read as the expected one. ` +
      `A step marked person is the person's move: propose it, never force it. ` +
      `Check \`waitsOnPerson\` before starting something new.`
    );
  }
  if (path.status === "missing") {
    return (
      `This space declares no path (${path.reason}) Do not invent one: ` +
      `place work by the kinds that live here (brief) and ask the person how work should move.`
    );
  }
  return (
    `The path could not be read this time (${oneLine(path.error, 120)}). ` +
    `Do not assume there is none: read it again before you act.`
  );
}

// ── The generated always-on skill ───────────────────────────────────────────

const state = <T>(f: ContractField<T>, what: string): string | null =>
  f.status === "missing"
    ? `${what}: not declared. ${oneLine(f.reason, 140)}`
    : f.status === "unavailable"
      ? `${what}: could not be read (${oneLine(f.error, 100)}). Do not treat it as none.`
      : null;

/**
 * The text of "how we work here": the start block as lines, cheapest to lose
 * last. A line is shed whole when the body is over `skillChars`; the path and
 * the first gesture are never shed.
 */
export function renderHowWeWorkHere(start: SpaceStart): {
  slug: string;
  name: string;
  description: string;
  body: string;
} {
  const lines: Array<{ text: string; drop: number }> = [];
  const add = (text: string | null, drop: number) => {
    if (text) lines.push({ text, drop });
  };

  add(`## How we work here: ${start.name}`, 0);
  add(start.first, 0);

  const p = start.purpose;
  add(
    p.status === "derived"
      ? [
          p.value.purpose ? `**Purpose:** ${p.value.purpose}` : null,
          p.value.persona ? `**Voice:** ${p.value.persona}` : null,
        ]
          .filter(Boolean)
          .join(" ") || null
      : state(p, "**Purpose**"),
    1
  );

  if (start.path.status === "derived") {
    const { steps, stepsTotal, mainNoun, main } = start.path.value;
    add(`**Path of a ${mainNoun || main}:**`, 0);
    for (const s of steps) {
      const who =
        s.movedBy === "person"
          ? "the person moves it here"
          : s.movedBy === "agent"
            ? `moved by ${s.by.join(", ") || "an agent"}`
            : "nobody declared who moves it here";
      add(
        `- ${s.label} (${s.key}): ${who}${s.gate ? `, gate ${oneLine(s.gate, 40)}` : ""}${s.count > 0 ? `, ${s.count} there now` : ""}`,
        0
      );
    }
    if (stepsTotal > steps.length)
      add(`- …${stepsTotal - steps.length} more steps (read \`path\`).`, 0);
  } else {
    add(state(start.path, "**Path**"), 0);
  }

  const w = start.waitsOnPerson;
  if (w.status === "derived") {
    add(
      w.value.length > 0
        ? `**Waiting on the person:** ${w.value
            .map((x) => `${x.count} in ${x.label} (next: ${x.next})`)
            .join("; ")}`
        : `**Waiting on the person:** nothing stands before a person-only step.`,
      2
    );
  }

  if (w.status === "unavailable") add(state(w, "**Waiting on the person**"), 2);

  const r = start.rules;
  add(
    r.status === "derived"
      ? `**Rules:** ${r.value.items
          .map(
            (x) =>
              `${x.key}${x.readBy.length ? ` (read by ${x.readBy.join(", ")})` : r.value.readersComplete ? " (no playbook reads it)" : ""}`
          )
          .join(
            "; "
          )}${r.value.total > r.value.items.length ? `; …${r.value.total - r.value.items.length} more` : ""}`
      : state(r, "**Rules**"),
    3
  );

  const sk = start.skills;
  add(
    sk.status === "derived"
      ? `**Always-on skills:** ${sk.value.items.map((x) => x.slug).join(", ")}`
      : null,
    4
  );

  const sd = start.sideSpaces;
  add(
    sd.status === "derived"
      ? `**Side spaces:** ${sd.value.items
          .map((x) => `${x.domain}${x.why ? ` (${x.why})` : ""}`)
          .join(
            "; "
          )}${sd.value.hidden > 0 ? `${sd.value.items.length ? "; " : ""}${sd.value.hidden} more you cannot see` : ""}`
      : state(sd, "**Side spaces**"),
    5
  );

  add(
    "Derived from this space's own declarations just now. A part marked not declared is not declared: do not invent it.",
    0
  );

  const size = () => lines.reduce((n, l) => n + l.text.length + 1, 0);
  while (size() > START_CAPS.skillChars) {
    let victim = -1;
    for (let i = 0; i < lines.length; i++)
      if (
        lines[i]!.drop > 0 &&
        (victim < 0 || lines[i]!.drop > lines[victim]!.drop)
      )
        victim = i;
    if (victim < 0) break;
    lines.splice(victim, 1);
  }
  return {
    slug: HOW_WE_WORK_SLUG,
    name: `How we work here: ${start.name}`,
    description:
      "Read first: this space's path, who moves each step, its rules and side spaces.",
    body: lines.map((l) => l.text).join("\n"),
  };
}
