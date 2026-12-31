/**
 * Tool labels — the merged door (`resolveToolLabel`), and a COVERAGE check
 * against the tools the IS actually defines.
 *
 * The coverage set is DERIVED by scanning the IS tool sources for `name: "…"`
 * definitions, never hand-listed (a hand list is how the four forked tables
 * fell behind). It reads the sibling repo, so it skips cleanly in an isolated
 * checkout where synap-intelligence-service is absent — same contract as
 * `capability-intents/parity.test.ts`.
 *
 * What it does NOT see: a tool whose name is built at runtime (dynamic skills,
 * MCP-proxied tools) — those reach the fallback, which humanizes.
 */
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  TOOL_LABEL_OVERRIDES,
  TOOL_VERB_MOODS,
  humanizeToken,
  isKnownToolName,
  resolveObjectNoun,
  resolveToolLabel,
  resolveVerbStepLabel,
} from "./index.js";

describe("resolveVerbStepLabel — a capability verb as a step reads", () => {
  it("names the action and keeps the provider, in words", () => {
    expect(resolveVerbStepLabel("apify.run_actor")).toBe("Run actor (Apify)");
  });

  it("a verb with no provider prefix is the action alone", () => {
    expect(resolveVerbStepLabel("web_search")).toBe("Search the web");
  });
});

describe("resolveToolLabel — merged seeds", () => {
  it("search reads as one answer across the old tables, in every mood", () => {
    for (const name of ["search", "search_unified", "search_entities"]) {
      expect(resolveToolLabel(name, "progressive")).toBe("Searching your pod");
      expect(resolveToolLabel(name, "past")).toBe("Searched your pod");
      expect(resolveToolLabel(name, "imperative")).toBe("Search your pod");
    }
  });

  it("defaults to the progressive mood (the live status line)", () => {
    expect(resolveToolLabel("web_search")).toBe("Searching the web");
    expect(resolveToolLabel("web_search", "past")).toBe("Searched the web");
  });

  it("keeps the delegation and memory rows the old tables carried", () => {
    expect(resolveToolLabel("dispatch_agent")).toBe("Delegating to a teammate");
    expect(resolveToolLabel("memory_search", "past")).toBe("Recalled memories");
    expect(resolveToolLabel("graph_traverse", "past")).toBe(
      "Explored connections"
    );
  });

  it("composes <verb>_<object> through the ONE noun door", () => {
    // The glossary calls an automation an Automation (D2) — the label follows it.
    expect(resolveObjectNoun("automation")).toBe("Automation");
    expect(resolveToolLabel("create_automation")).toBe("Creating automation");
    expect(resolveToolLabel("create_automation", "past")).toBe(
      "Created automation"
    );
    // A skill rule keeps the word Rule.
    expect(resolveToolLabel("create_rule")).toBe("Creating rule");
    expect(resolveToolLabel("get_document", "past")).toBe("Read document");
    // list_ takes the curated PLURAL, never singular + "s".
    expect(resolveToolLabel("list_views", "past")).toBe("Listed views");
    expect(resolveToolLabel("list_entities")).toBe("Listing entities");
    // A phrase routes each kind word through the door.
    expect(resolveToolLabel("promote_session_to_playbook", "past")).toBe(
      "Promoted job to process"
    );
    // Acronyms stay upper-case mid-sentence.
    expect(resolveToolLabel("request_mcp")).toBe("Requesting MCP server");
  });

  it("an irregular past is curated, not suffixed", () => {
    expect(resolveToolLabel("run_capability", "past")).toBe("Ran tool");
    // The object routes through the noun door: a track is a Goal (W5).
    expect(resolveToolLabel("set_track_status", "past")).toBe(
      "Set goal status"
    );
  });

  it("is case/whitespace tolerant on the name", () => {
    expect(resolveToolLabel("  Search_Unified ")).toBe("Searching your pod");
  });

  it("an unknown tool humanizes — the same words in every mood, never raw", () => {
    expect(isKnownToolName("frobnicate_thing")).toBe(false);
    for (const mood of ["progressive", "past", "imperative"] as const) {
      expect(resolveToolLabel("frobnicate_thing", mood)).toBe(
        "Frobnicate thing"
      );
    }
    expect(resolveToolLabel(null)).toBe("");
    expect(isKnownToolName(undefined)).toBe(false);
  });
});

// ─── French ──────────────────────────────────────────────────────────────────

const MOODS = ["progressive", "past", "imperative"] as const;

describe("resolveToolLabel — French", () => {
  it("reads whole-name rows in the three moods, first person, plain words", () => {
    expect(resolveToolLabel("search_unified", "progressive", "fr")).toBe(
      "Je cherche dans vos fiches"
    );
    expect(resolveToolLabel("search_unified", "past", "fr")).toBe(
      "J’ai cherché dans vos fiches"
    );
    expect(resolveToolLabel("search_unified", "imperative", "fr")).toBe(
      "Chercher dans vos fiches"
    );
    expect(resolveToolLabel("web_search", "progressive", "fr")).toBe(
      "Je cherche sur le web"
    );
    expect(resolveToolLabel("send_message_external", "past", "fr")).toBe(
      "J’ai envoyé un message"
    );
  });

  it("composes <verb>_<kind> with the kind's article", () => {
    expect(resolveToolLabel("create_task", "progressive", "fr")).toBe(
      "Je crée une tâche"
    );
    expect(resolveToolLabel("get_document", "past", "fr")).toMatch(
      /^J’ai lu (le|la|l’)/
    );
  });

  it("is English, unchanged, when no locale is passed", () => {
    expect(resolveToolLabel("create_task")).toBe("Creating task");
    expect(resolveToolLabel("search_unified", "past")).toBe(
      "Searched your pod"
    );
  });

  it("every whole-name row and every verb has French, in every mood, free of jargon", () => {
    for (const name of Object.keys(TOOL_LABEL_OVERRIDES)) {
      for (const mood of MOODS) {
        const fr = resolveToolLabel(name, mood, "fr");
        const en = resolveToolLabel(name, mood, "en");
        expect(fr, `${name}/${mood}`).not.toBe(en);
        expect(fr, `${name}/${mood}`).not.toMatch(
          /\b(pod|entit|workspace|crm|agent)\b/i
        );
      }
    }
    for (const verb of Object.keys(TOOL_VERB_MOODS)) {
      for (const mood of MOODS) {
        const fr = resolveToolLabel(`${verb}_task`, mood, "fr");
        expect(fr, `${verb}/${mood}`).toMatch(/\btâches?\b/i);
        expect(fr, `${verb}/${mood}`).not.toMatch(/ing |ed /);
      }
    }
  });

  it("an act that waits for approval says it prepares it while it runs", () => {
    expect(resolveToolLabel("send_message_external", "progressive", "fr")).toBe(
      "Je prépare un message"
    );
    expect(resolveToolLabel("proactive_post", "progressive", "fr")).toBe(
      "Je prépare une mise à jour"
    );
    expect(resolveToolLabel("delete_task", "progressive", "fr")).toBe(
      "Je prépare la suppression de la tâche"
    );
    expect(resolveToolLabel("delete_task", "past", "fr")).toBe(
      "J’ai supprimé la tâche"
    );
    expect(resolveToolLabel("delete_knowledge", "progressive", "fr")).toMatch(
      /^Je prépare/
    );
  });

  it("the tools an owner sees most have their own French, not the generic line", () => {
    for (const name of [
      "get_knowledge",
      "list_knowledge",
      "generate_deck",
      "get_entity",
      "list_entities",
    ]) {
      expect(resolveToolLabel(name, "progressive", "fr")).not.toBe(
        "Je m’en occupe"
      );
    }
    expect(resolveToolLabel("list_views", "progressive", "fr")).toBe(
      "Je parcours vos listes"
    );
  });

  it("a name that is not one kind, or a tool nobody named, says it is working on it", () => {
    expect(resolveToolLabel("get_work_guidelines", "progressive", "fr")).toBe(
      "Je m’en occupe"
    );
    expect(resolveToolLabel("frobnicate_thing", "progressive", "fr")).toBe(
      "Je m’en occupe"
    );
    expect(resolveToolLabel("frobnicate_thing", "past", "fr")).toBe(
      "Je m’en suis occupé"
    );
    // English keeps its humanized fallback.
    expect(resolveToolLabel("frobnicate_thing")).toBe("Frobnicate thing");
  });
});

// ─── Coverage over the IS's real tool names ──────────────────────────────────

const HERE = dirname(fileURLToPath(import.meta.url));
// src/vocabulary → src → types → packages → synap-backend → monorepo root
const IS_TOOLS_DIR = join(
  HERE,
  "../../../../../synap-intelligence-service/apps/intelligence-hub/src/tools"
);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return walk(path);
    return /\.ts$/.test(entry) && !/\.test\.ts$/.test(entry) ? [path] : [];
  });
}

/** `name: "search_unified",` — a tool definition's name line, line-anchored. */
const NAME_LINE = /^\s*name:\s*["']([a-z][a-z0-9_]*)["']/gm;

function deriveIsToolNames(): string[] {
  const names = new Set<string>();
  for (const file of walk(IS_TOOLS_DIR)) {
    for (const m of readFileSync(file, "utf8").matchAll(NAME_LINE)) {
      names.add(m[1]!);
    }
  }
  return [...names].sort();
}

describe.skipIf(!existsSync(IS_TOOLS_DIR))(
  "resolveToolLabel — covers every tool the IS defines",
  () => {
    it("the scan can still see its own target (self-check)", () => {
      NAME_LINE.lastIndex = 0;
      expect([...`  name: "search_unified",`.matchAll(NAME_LINE)][0]?.[1]).toBe(
        "search_unified"
      );
    });

    it("finds a plausible number of tools (non-vacuity)", () => {
      const names = deriveIsToolNames();
      // 98 on 2026-10-05. A floor, not an exact count: the IS adds tools.
      expect(names.length).toBeGreaterThan(60);
      expect(names).toContain("search_unified");
      expect(names).toContain("create_entity");
    });

    it("every IS tool has curated words, in every mood", () => {
      const uncurated: string[] = [];
      for (const name of deriveIsToolNames()) {
        if (!isKnownToolName(name)) {
          uncurated.push(name);
          continue;
        }
        for (const mood of ["progressive", "past", "imperative"] as const) {
          const label = resolveToolLabel(name, mood);
          expect(label, `${name}/${mood}`).not.toMatch(/_/);
          expect(label, `${name}/${mood}`).not.toBe("");
        }
        // A known tool must say MORE than the humanized fallback in the moods
        // that carry tense — otherwise "known" is a claim nobody earned.
        expect(resolveToolLabel(name, "progressive"), name).not.toBe(
          humanizeToken(name)
        );
      }
      // Add an override row (or a verb) in tool-labels.ts for each of these.
      expect(uncurated).toEqual([]);
    });
  }
);
