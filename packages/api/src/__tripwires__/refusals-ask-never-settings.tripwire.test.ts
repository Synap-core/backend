/**
 * Agents ask, never "I can't" (Approvals v2 design dbd81816 §5.3, wave 1;
 * founder, 17 Dec 2026).
 *
 * Session 76625bfe: a playbook agent was refused a pod health section and
 * told the person to "set your AI's access to full access in pod admin
 * (Intelligence → Your AI)" and to "widen this key's grant in pod admin (Keys
 * page)". The backend wrote that sentence. Two rules hold every refusal now:
 *
 *  1. NO DEAD END. No refusal text, and no skill that teaches agents how to
 *     answer one, sends the person to "full access" or to a settings page to
 *     widen an agent's access. Part A scans EVERY string literal of every
 *     non-test source file under `packages/*\/src` (through the TypeScript
 *     parser, so comments are not read) and every skill topic under
 *     `skills/`. Derived by glob: a new file joins the scan by existing.
 *  2. ASKABLE. Every refusal names a permission that can be requested (and
 *     the request it filed, when it filed one), or says, as a typed reason,
 *     that no permission opens it ("nothing to ask for"). Part B drives the
 *     refusal producers themselves: the MCP grant fence for EVERY defined
 *     tool (`definedToolNames`), the diagnose fence for every class, the
 *     health withheld for every section, the write-gate sentence, and the
 *     connect doors (an agent or a limited key is admitted and answered a
 *     provide-a-connection ask, never the owner-wide "nothing to ask for").
 *
 * What it does NOT cover, measured: Part A is a pattern scan; a dead end
 * worded outside its patterns passes (each pattern is pinned by a literal
 * sample of the sentence that shipped, SELF-CHECK below). Connection setup
 * ("Settings → Connectors", "MCP Servers") and a pod-wide switch ("Settings ›
 * Approvals") are not access widening and are out of its patterns: the
 * design moves the first to a `provide` connection ask (a later wave). Part B
 * asserts the producers' words, not each door's wiring; the Hub REST envelope
 * (`request`, `permission`) is pinned by `grant-denial-code.test.ts`, the
 * filed request on the write gate by `access-requests.pglite.test.ts`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { grantOfScope, runWithGrant } from "@synap/database";
import "../routers/mcp/tools/index.js";
import {
  definedToolNames,
  toolDefinition,
} from "../routers/mcp/define-tool.js";
import {
  GRANT_DOOR_UNSUPPORTED,
  GRANT_OWNER_WIDE_ASK_WRITES,
  GRANT_OWNER_WIDE_UNSUPPORTED,
  GRANT_WRITE_DOOR_UNSUPPORTED,
  hubRouteClass,
  mcpToolMissingPermissions,
  mcpToolRefusal,
  ownerWideDoorAllowed,
} from "../access/grant-door-fence.js";
import {
  connectAsksPerson,
  connectNeedsPerson,
} from "../connectors/connect-needs-person.js";
import { AskSchema } from "@synap-core/types/ask";
import {
  AI_READ_PROPOSE_ROLE_ID,
  GRANT_PRESETS,
} from "@synap-core/types/grants";
import {
  FENCED_CLASS_MODES,
  refusalForClass,
} from "../services/diagnose/fenced-modes.js";
import { healthSectionWithheldReason } from "../services/diagnose/health-section.js";
import { HEALTH_SECTIONS } from "../services/health/metrics/types.js";
import {
  filedRequestSentence,
  refusalRequestOf,
} from "../services/access-requests/refusal-envelope.js";
import { grantWriteDenial } from "../utils/grant-write-check.js";

// The source scan parses a few hundred files (the pre-filter skips the rest).
vi.setConfig({ testTimeout: 120_000 });

const HERE = dirname(fileURLToPath(import.meta.url));
const BACKEND = join(HERE, "../../../..");
const PACKAGES = join(BACKEND, "packages");
const SKILLS = join(BACKEND, "skills");

/**
 * A dead end: words that send the person to "full access" or a settings page
 * to widen an agent's or a key's access. Each is pinned by a sample below.
 */
const DEAD_ENDS: ReadonlyArray<{ name: string; re: RegExp }> = [
  {
    name: "a key or an AI with full access",
    re: /\b(?:key|AI)\s+with\s+(?:unrestricted\s+)?full access/i,
  },
  {
    name: "set or give access to full access",
    re: /\b(?:set|give|widen)\b[^."\n]{0,60}\bto full access/i,
  },
  {
    name: "how to give full access",
    re: /\bhow to (?:give|grant|get) full access/i,
  },
  {
    name: "the Your AI page",
    re: /Intelligence,?\s*(?:→|›|>|->)?\s*Your AI\b/,
  },
  {
    name: "Settings → Capabilities",
    re: /Settings\s*(?:→|›|>|->)\s*Capabilities/,
  },
  {
    name: "widen or create on the Keys page",
    re: /\b(?:create|widen|grant)\b[^."\n]{0,80}\bKeys page\b|\bKeys page\b[^."\n]{0,10}\)?\s*to include/i,
  },
];

const deadEndsIn = (text: string): string[] =>
  DEAD_ENDS.filter((d) => d.re.test(text)).map((d) => d.name);

/** The sentences that shipped before this wave: each must still be caught. */
const SAMPLES: readonly string[] = [
  // health-section.ts (session 76625bfe)
  `Work reads pod-wide health numbers. This key or AI has an access limit narrower than full access, so the section is withheld (this is not "all good"). The pod owner or an admin reads it with full access: set the AI's access to full access on Intelligence, Your AI, in pod admin, or use a key with full access.`,
  // grant-door-fence.ts GRANT_DOOR_UNSUPPORTED
  `Use a door that does (for example the ask, orient or find tools), or ask the person for a key with unrestricted full access ('*' with no space, project or object limit), which they create on the Keys page of pod admin.`,
  // the agent's ask in 76625bfe
  `Widen this key's grant in pod admin (Keys page) to include capability.run`,
  // the IS hint (tool-wrapper.ts) and capabilities.md
  `Ask the user to enable it (Settings → Capabilities), or check its status`,
  // pod-health.md
  "`reason` tells the person how to give full access",
];

function walk(dir: string, keep: (path: string) => boolean, out: string[]) {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name.startsWith("."))
      continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, keep, out);
    else if (keep(p)) out.push(p);
  }
  return out;
}

const isSource = (p: string) =>
  /\.tsx?$/.test(p) &&
  !/\.d\.ts$/.test(p) &&
  !/\.(test|spec)\.tsx?$/.test(p) &&
  !/\/(__tests__|__tripwires__|__fixtures__)\//.test(p) &&
  /\/packages\/[^/]+\/src\//.test(p);

/** Every string literal and template chunk of a file: comments are not read. */
function stringLiterals(path: string, text: string): string[] {
  const sf = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false);
  const out: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
      out.push(node.text);
    } else if (ts.isTemplateExpression(node)) {
      // The whole template with each hole as a marker: a dead end split
      // across a `${…}` is still one sentence.
      out.push(
        node.head.text +
          node.templateSpans.map((s) => `\${…}${s.literal.text}`).join("")
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return out;
}

describe("refusals never send the person to full access or a settings page", () => {
  it("SELF-CHECK: every pattern catches the sentence that shipped", () => {
    for (const sample of SAMPLES)
      expect(deadEndsIn(sample), sample).not.toEqual([]);
    // Each pattern is reached by at least one sample (none is decoration).
    for (const d of DEAD_ENDS)
      expect(
        SAMPLES.some((s) => d.re.test(s)),
        d.name
      ).toBe(true);
    // And the scan reads literals, not comments.
    expect(
      stringLiterals(
        "x.ts",
        `// Settings → Capabilities\nconst a = "set it to full access on X";\nconst b = \`go \${1} to Intelligence, Your AI\`;`
      )
    ).toEqual([
      "set it to full access on X",
      "go ${…} to Intelligence, Your AI",
    ]);
  });

  it("A: no string literal in packages/*/src words a dead end", () => {
    const files = walk(PACKAGES, isSource, []);
    // Non-vacuity: the backend's packages hold thousands of source files.
    expect(files.length).toBeGreaterThan(1500);
    let literals = 0;
    const hits: string[] = [];
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      // Cheap pre-filter: no file without one of the words is parsed.
      if (!/full access|Your AI|Capabilities|Keys page/.test(text)) {
        continue;
      }
      for (const lit of stringLiterals(f, text)) {
        literals++;
        const found = deadEndsIn(lit);
        if (found.length > 0)
          hits.push(
            `${relative(BACKEND, f)}: [${found.join(", ")}] ${lit.slice(0, 160)}`
          );
      }
    }
    // Non-vacuity: the pre-filter let real files through (the grant fence,
    // the health section and the MCP definitions all name "full access").
    expect(literals).toBeGreaterThan(1000);
    expect(hits).toEqual([]);
  });

  it("A: no skill topic teaches a dead end", () => {
    const topics = walk(SKILLS, (p) => /\.md$/.test(p), []);
    expect(topics.length).toBeGreaterThan(50);
    const hits = topics.flatMap((f) => {
      const found = deadEndsIn(readFileSync(f, "utf8"));
      return found.length > 0 ? [`${relative(BACKEND, f)}: ${found}`] : [];
    });
    expect(hits).toEqual([]);
  });
});

describe("every refusal names what to ask for, or says nothing opens it", () => {
  /** A typed reason: no permission opens the door, so nothing is asked. */
  const UNASKABLE = [
    GRANT_DOOR_UNSUPPORTED,
    GRANT_WRITE_DOOR_UNSUPPORTED,
    GRANT_OWNER_WIDE_UNSUPPORTED,
  ];

  it("the typed reasons say so, and are no dead end", () => {
    for (const text of UNASKABLE) {
      expect(text).toMatch(/no permission opens it/);
      expect(text).toContain("nothing to ask for");
      expect(deadEndsIn(text)).toEqual([]);
      expect(text).not.toMatch(/full access/i);
    }
  });

  it("B: the MCP grant fence, for EVERY defined tool, names the permission or a typed reason", () => {
    // A key that holds almost nothing: every read door it cannot use refuses.
    const grant = grantOfScope({ permissions: ["preference.read"] });
    const names = definedToolNames();
    expect(names.length).toBeGreaterThan(100);
    let askable = 0;
    const bad: string[] = [];
    for (const name of names) {
      const door = toolDefinition(name)?.access;
      const missing = mcpToolMissingPermissions(door, grant);
      for (const text of [
        mcpToolRefusal(name, door, grant),
        mcpToolRefusal(
          name,
          door,
          grant,
          "req-1",
          "https://admin.pod.test/access/requests/req-1"
        ),
      ]) {
        if (deadEndsIn(text).length > 0 || /full access/i.test(text))
          bad.push(`${name}: dead end: ${text}`);
        if (missing) {
          // Names each missing permission, and either the request it filed
          // or the door to ask (synap_request_access).
          for (const p of missing)
            if (!text.includes(`'${p}'`)) bad.push(`${name}: omits ${p}`);
          if (!/Filed a request: req-1|synap_request_access/.test(text))
            bad.push(`${name}: names no way to ask: ${text}`);
        } else if (!UNASKABLE.includes(text)) {
          bad.push(`${name}: neither askable nor typed: ${text}`);
        }
      }
      if (missing) askable++;
    }
    expect(bad).toEqual([]);
    // Non-vacuity: many read doors are refused for a missing permission.
    expect(askable).toBeGreaterThan(10);
  });

  it("B: the diagnose fence names the permission that opens a mode, and no mode is a dead end", () => {
    const withPermission = Object.entries(FENCED_CLASS_MODES).filter(
      ([, m]) => !m.allowed && m.permission
    );
    // The health sections are opened by a named permission.
    expect(withPermission.map(([k]) => k).sort()).toEqual(
      [...HEALTH_SECTIONS].sort()
    );
    for (const type of Object.keys(FENCED_CLASS_MODES)) {
      const text = refusalForClass(type);
      if (text === null) continue;
      expect(deadEndsIn(text), type).toEqual([]);
      const m = FENCED_CLASS_MODES[type as keyof typeof FENCED_CLASS_MODES];
      if (!m.allowed && m.permission)
        expect(text, type).toContain(`'${m.permission}'`);
    }
    // A key that holds the permission is not refused.
    const health = grantOfScope({ permissions: ["health.read"] });
    for (const s of HEALTH_SECTIONS)
      expect(refusalForClass(s, health), s).toBeNull();
  });

  it("B: the health withheld names health.read and carries the request it filed", () => {
    for (const section of HEALTH_SECTIONS) {
      const bare = healthSectionWithheldReason(section);
      const filed = healthSectionWithheldReason(
        section,
        refusalRequestOf("req-h")
      );
      for (const text of [bare, filed]) {
        expect(deadEndsIn(text), section).toEqual([]);
        expect(text).not.toMatch(/full access/i);
        expect(text).toContain("'health.read'");
      }
      expect(filed).toContain("Filed a request: req-h");
      expect(bare).toMatch(/Ask the person for 'health\.read'/);
    }
  });

  it("B: the connect doors never say 'nothing to ask for': a limited key is admitted and asks the person", () => {
    // Permission wave (19 Dec 2026): connecting is the person's act, so an
    // agent's connect is an ASK (`provide` a connection), not the owner-wide
    // refusal it was. The doors are derived from the fence's own list.
    const doors = ["/connectors/connect", "/connectors/session"].filter((p) =>
      GRANT_OWNER_WIDE_ASK_WRITES.some((r) => r.test(p))
    );
    expect(doors).toHaveLength(2);
    const preset = grantOfScope({
      permissions: GRANT_PRESETS.find((r) => r.id === AI_READ_PROPOSE_ROLE_ID)!
        .grant.permissions,
    });
    const pinned = grantOfScope({ permissions: ["*"], workspaceIds: ["w1"] });
    for (const path of doors) {
      expect(hubRouteClass("POST", path), path).toBe("owner-wide");
      for (const grant of [preset, pinned]) {
        // The fence lets it through (the 403 "nothing to ask for" is gone)…
        expect(ownerWideDoorAllowed(path, grant, "POST"), path).toBe(true);
        // …and the route answers that caller with the ask.
        expect(connectAsksPerson({ grant }), path).toBe(true);
      }
    }
    const answer = connectNeedsPerson("google-mail");
    expect(answer.status).toBe("needs_person");
    expect(AskSchema.safeParse(answer.ask).success).toBe(true);
    expect(answer.ask.provide).toEqual({
      kind: "connection",
      service: "google-mail",
    });
    expect(answer.message).not.toContain("nothing to ask for");
    expect(deadEndsIn(answer.message)).toEqual([]);
    expect(answer.message).not.toMatch(/full access/i);
  });

  it("B: the write-gate sentence names the refused permission, and a filed request says where it is allowed", async () => {
    const text = await runWithGrant(
      grantOfScope({ permissions: ["entity.read"] }),
      () => grantWriteDenial({ subjectType: "workspace", action: "update" })
    );
    expect(text).toContain(`"workspace.update"`);
    const sentence = filedRequestSentence(refusalRequestOf("req-w"));
    expect(sentence).toContain("Filed a request: req-w");
    expect(sentence).toMatch(/one approval/);
    expect(deadEndsIn(sentence)).toEqual([]);
  });
});
