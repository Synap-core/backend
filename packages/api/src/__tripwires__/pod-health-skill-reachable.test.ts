/**
 * TRIPWIRE — the pod health skill (`skills/synap/pod-health.md`, served as
 * `system/synap/pod-health`, pod health W2) REACHES an agent and says what
 * the pod does.
 *
 * The playbook "Analyze pod health" loads this skill and nothing else tells
 * an agent how to read the health marks and file a cleanup pack. A skill that
 * names a metric the registry dropped, misses an action the pack gained, or
 * shows a filing the verb would refuse teaches a guess. Checked, each against
 * the code rather than a copy:
 *
 *   1. Reachable: in `_order.txt`, taught in `_teaching.json` (autoSeed,
 *      cliBundle, teaching `synap_diagnose` and `synap_run_capability`), its
 *      whole body in the assembled `SKILL.md` (a rebuild never run is caught),
 *      and `diagnostics` (the runs door, its neighbour) points at it.
 *   2. Every registered health metric (`HEALTH_METRICS`) is named, and every
 *      metric-shaped token it names is registered.
 *   3. The action table lists EXACTLY `CLEANUP_PACK_ACTIONS` (first cell of
 *      each row), and no legacy action is taught.
 *   4. The filing example parses through the verb's own parameter schema
 *      (`BUILTIN_VERB_PARAM_SCHEMAS["pod_hygiene.propose_pack"]`).
 *   5. The marks' words and the numbers it quotes are the code's.
 *   6. It reads each registered section through the read verb a playbook run
 *      can name (`pod_health.read_section`), with an example the verb's own
 *      parameter schema accepts, and names the verb's withheld answer.
 *
 * WHAT IT CANNOT SEE: that an agent obeys it; the prose judgement of when an
 * item is justified (reviewed, not tested); whether the pod's AI can run the
 * playbook (its run tools and grant: a runtime fact); the IS and CLI mirrors
 * (held by their own baseline parity tests).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CLEANUP_PACK_ACTIONS,
  LEGACY_CLEANUP_PACK_ACTIONS,
  MAX_ANALYSIS_CLAIM_CHARS,
} from "@synap-core/types/pod-hygiene";
import {
  BUILTIN_VERB_PARAM_SCHEMAS,
  podHealthReadSectionParams,
  podHygieneProposePackParams,
} from "../services/capabilities/builtin-verbs.js";
import { HEALTH_MARK_WORDS } from "../services/diagnose/health-section.js";
import { HEALTH_METRICS } from "../services/health/metrics/registry.js";
import { HEALTH_SECTIONS } from "../services/health/metrics/types.js";
import {
  ENDED_ASK_DAYS,
  KIND_MIN_AGE_DAYS,
  STALE_SESSION_DAYS,
} from "../services/pod-hygiene/cleanup-pack.js";
import { MAX_PROPOSE_CANDIDATES } from "../services/pod-hygiene/propose-pack.js";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILLS_DIR = resolve(HERE, "../../../../skills");
const SLUG = "system/synap/pod-health";
const [, PKG, STEM] = SLUG.split("/") as [string, string, string];
const FILE = join(SKILLS_DIR, PKG, `${STEM}.md`);
const VERB = "pod_hygiene.propose_pack";
const READ_VERB = "pod_health.read_section";
const read = (p: string) => readFileSync(p, "utf8");
const body = () => read(FILE);

/**
 * The rows of the table whose header's first cell is `Action` (prettier pads
 * cells, so the header is matched by its trimmed first cell), by first cell.
 */
function actionRows(md: string): string[] {
  const at = md.search(/^\| Action +\|/m);
  if (at < 0) return [];
  const rows: string[] = [];
  for (const line of md.slice(at).split("\n").slice(2)) {
    if (!line.startsWith("|")) break;
    const first = line.split("|")[1]!.trim();
    const m = /^`([a-z_]+)`$/.exec(first);
    rows.push(m ? m[1]! : first);
  }
  return rows;
}

/** The first ```json block after `heading`. */
function jsonAfter(md: string, heading: string): unknown {
  const at = md.indexOf(heading);
  const open = at < 0 ? -1 : md.indexOf("```json", at);
  const close = open < 0 ? -1 : md.indexOf("```", open + 7);
  if (open < 0 || close < 0) return null;
  return JSON.parse(md.slice(open + 7, close));
}

describe("tripwire: the pod health skill reaches an agent", () => {
  it("is a seeded topic: ordered, taught, assembled", () => {
    expect(existsSync(FILE), `${FILE} is missing`).toBe(true);
    const order = read(join(SKILLS_DIR, PKG, "_order.txt"))
      .split("\n")
      .map((l) => l.trim());
    expect(order, "_order.txt assembles it").toContain(`${STEM}.md`);

    const teaching = JSON.parse(read(join(SKILLS_DIR, "_teaching.json")))[
      `${PKG}/${STEM}`
    ];
    expect(teaching, "no _teaching.json entry").toBeTruthy();
    expect(teaching.delivery).toMatchObject({
      autoSeed: true,
      cliBundle: true,
    });
    for (const tool of ["synap_diagnose", "synap_run_capability"]) {
      expect(teaching.teachesTools).toContain(tool);
    }

    // The bundle carries the topic as it is now, not an older copy.
    const topic = body().replace(/\s*$/, "");
    expect(read(join(SKILLS_DIR, PKG, "SKILL.md"))).toContain(topic);
  });

  it("the runs door points at it", () => {
    expect(read(join(SKILLS_DIR, PKG, "diagnostics.md"))).toContain(SLUG);
  });
});

describe("tripwire: the pod health skill says what the pod does", () => {
  it("names every registered health metric, and only registered ones", () => {
    const md = body();
    expect(HEALTH_METRICS.length).toBeGreaterThan(5);
    for (const m of HEALTH_METRICS) {
      expect(md, `the skill names ${m.key}`).toContain(`\`${m.key}\``);
    }
    const registered = new Set<string>(HEALTH_METRICS.map((m) => m.key));
    const named = [...md.matchAll(/`([a-z]+\.[a-z_]+)`/g)]
      .map((m) => m[1]!)
      .filter((k) =>
        (HEALTH_SECTIONS as readonly string[]).includes(k.split(".")[0]!)
      );
    expect(named.length).toBeGreaterThan(5);
    expect(named.filter((k) => !registered.has(k))).toEqual([]);
  });

  it("reads each section the registry has, through the read verb", () => {
    const md = body();
    const example = jsonAfter(md, "### 1. Read the marks") as {
      verbId: string;
      parameters: Record<string, unknown>;
    } | null;
    expect(example, "a ```json read example under §1").toBeTruthy();
    expect(example!.verbId).toBe(READ_VERB);
    // Registered under its id, and parsed with the verb's own zod schema.
    expect(BUILTIN_VERB_PARAM_SCHEMAS[READ_VERB]).toBe(
      podHealthReadSectionParams
    );
    const schema = podHealthReadSectionParams;
    expect(() => schema.parse(example!.parameters)).not.toThrow();
    // Every registered section is one the verb takes and the skill names.
    for (const s of HEALTH_SECTIONS) {
      expect(() => schema.parse({ section: s })).not.toThrow();
      expect(md).toContain(`\`${s}\``);
    }
    // The fenced answer (HealthSectionRead's "withheld" arm) is taught as a
    // refusal, never read as "all good", with the permission it names and
    // the request it filed (Approvals v2 wave 1: relay the link, never "full
    // access").
    expect(md).toContain(
      '`{ status: "withheld", section, reason, allowed, permission, request }`'
    );
    expect(md).toContain("`health.read`");
  });

  it("SELF-GUARD: the table reader finds rows and stops at the table's end", () => {
    const sample =
      "x\n| Action     | Subject |\n| --- | --- |\n| `close_session` | s |\n| `frob` | t |\n\nafter | `x` |";
    expect(actionRows(sample)).toEqual(["close_session", "frob"]);
    expect(actionRows("no table")).toEqual([]);
  });

  it("its action table lists exactly the pack's actions", () => {
    const rows = actionRows(body());
    expect([...rows].sort()).toEqual([...CLEANUP_PACK_ACTIONS].sort());
    for (const legacy of LEGACY_CLEANUP_PACK_ACTIONS) {
      expect(body()).not.toContain(`\`${legacy}\``);
    }
  });

  it("its filing example is one the verb accepts", () => {
    const example = jsonAfter(body(), "### 5. File ONE pack") as {
      verbId: string;
      parameters: Record<string, unknown>;
    } | null;
    expect(example, "a ```json example under §5").toBeTruthy();
    expect(example!.verbId).toBe(VERB);
    expect(BUILTIN_VERB_PARAM_SCHEMAS[VERB]).toBe(podHygieneProposePackParams);
    const schema = podHygieneProposePackParams;
    // The placeholder session id stands for a real one.
    const params: Record<string, unknown> = {
      ...example!.parameters,
      sessionId: "00000000-0000-4000-8000-000000000000",
    };
    expect(() => schema.parse(params)).not.toThrow();
    const verdicts = (
      params.items as Array<{ analysis: { verdict: string } }>
    ).map((i) => i.analysis.verdict);
    // Both verdicts are shown, so "inconclusive" reads as a real answer.
    expect(new Set(verdicts)).toEqual(new Set(["evidence", "inconclusive"]));
  });

  it("words the marks as the surfaces do and quotes the code's numbers", () => {
    const md = body();
    for (const [mark, words] of Object.entries(HEALTH_MARK_WORDS)) {
      expect(md).toContain(`\`${mark}\` (${words})`);
    }
    expect(md).toContain(`at most ${MAX_PROPOSE_CANDIDATES}`);
    expect(md).toContain(`at most ${MAX_ANALYSIS_CLAIM_CHARS} characters`);
    expect(md).toContain(`"Active in the last ${STALE_SESSION_DAYS} days"`);
    expect(md).toContain(`idle ${STALE_SESSION_DAYS} days or more`);
    // Ended or stale (decision a93a7086 Q8, backend#1719): a stale session's
    // asks are withdrawn like an ended one's.
    expect(md).toContain(
      `ended or went stale ${ENDED_ASK_DAYS} days ago or more`
    );
    expect(md).toContain(`${KIND_MIN_AGE_DAYS} days old or more`);
  });
});
