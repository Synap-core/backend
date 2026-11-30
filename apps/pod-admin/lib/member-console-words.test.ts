/**
 * A member reads no internal word (founder, 29 Nov 2026). Scans the EN and
 * FR values of every member-console catalog (`member-console-catalogs.ts`)
 * for the words a non-technical employee must not read: pod, session,
 * session room, agent, proposal, criteria, audit log, workspace, playbook,
 * entity, verb, capability (and their French equivalents). The vocabulary
 * door holds the member words (`@synap-core/types/vocabulary`: Request, Job,
 * Your company, Space, Process, Goal, Computer); the AI is "AI" ("IA").
 *
 * Only VALUES are read: a catalog KEY may say `agent` or `proposalId`, and
 * so may an ICU argument name (`{agent}`, `{verb, select, …}`).
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  MEMBER_CONSOLE_CATALOG_ROOTS,
  MEMBER_CONSOLE_CATALOGS,
} from "./member-console-catalogs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const BANNED: Record<"en" | "fr", RegExp> = {
  en: /\b(pods?|sessions?|session rooms?|agents?|proposals?|criteria|criterion|audit logs?|workspaces?|playbooks?|entity|entities|verbs?|capabilit(?:y|ies))\b/i,
  fr: /\b(pods?|sessions?|salle de la session|agents?|propositions?|crit[èe]res?|journal d['’]audit|espaces? de travail|playbooks?|entit[ée]s?|verbes?|capacit[ée]s?)\b/i,
};

/**
 * Justified exceptions, by catalog file and key. Each must still exist and
 * still hold a banned word (checked below), so this list cannot rot.
 */
const ALLOWED: ReadonlyArray<{ file: string; key: string; why: string }> = [
  {
    file: "app/_lib/request/copy.ts",
    key: "detail.proposalId",
    why: "The id of the request, shown only inside Advanced, which a member does not see (#1429): the raw id is what support asks for.",
  },
  {
    file: "app/proposal/[id]/copy.ts",
    key: "advanced.proposalId",
    why: "Same: the Advanced block's id label; a member does not see Advanced.",
  },
];

/** What a person reads: ICU argument names and select/plural headers are code. */
function visibleText(value: string): string {
  return value
    .replace(/\{\s*\w+\s*,\s*(select|plural|selectordinal)\s*,/g, "{")
    .replace(/\{\s*\w+\s*\}/g, "");
}

type Catalogs = { en: Record<string, string>; fr: Record<string, string> };

async function load(file: string): Promise<Catalogs> {
  const mod = (await import(
    /* @vite-ignore */ join(ROOT, file)
  )) as Partial<Catalogs>;
  expect(mod.en, `${file} exports en`).toBeTypeOf("object");
  expect(mod.fr, `${file} exports fr`).toBeTypeOf("object");
  return mod as Catalogs;
}

function declaredCatalogs(dir: string): string[] {
  const found: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === "node_modules" || name === ".next") continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (
        /\.tsx?$/.test(name) &&
        !/\.test\.tsx?$/.test(name) &&
        /^export const en\b/m.test(readFileSync(p, "utf8"))
      )
        found.push(relative(ROOT, p));
    }
  };
  walk(join(ROOT, dir));
  return found;
}

describe("member console words", () => {
  it("lists only catalogs that exist", () => {
    for (const file of MEMBER_CONSOLE_CATALOGS) {
      expect(existsSync(join(ROOT, file)), `${file} is missing`).toBe(true);
    }
  });

  it("lists every catalog declared under a member route", () => {
    const listed = new Set(MEMBER_CONSOLE_CATALOGS);
    const unlisted = MEMBER_CONSOLE_CATALOG_ROOTS.flatMap(
      declaredCatalogs
    ).filter((f) => !listed.has(f));
    expect(
      unlisted,
      "add each to MEMBER_CONSOLE_CATALOGS so its words are scanned"
    ).toEqual([]);
  });

  it("no member catalog value (EN or FR) holds an internal word", async () => {
    const hits: string[] = [];
    let scanned = 0;
    for (const file of MEMBER_CONSOLE_CATALOGS) {
      const cats = await load(file);
      for (const locale of ["en", "fr"] as const) {
        for (const [key, value] of Object.entries(cats[locale])) {
          scanned += 1;
          const m = BANNED[locale].exec(visibleText(String(value)));
          if (!m) continue;
          if (ALLOWED.some((a) => a.file === file && a.key === key)) continue;
          hits.push(`${file} [${locale}] ${key}: "${m[0]}" in "${value}"`);
        }
      }
    }
    expect(scanned).toBeGreaterThan(300);
    expect(hits).toEqual([]);
  });

  it("every allowed exception still exists and still needs the exception", async () => {
    for (const a of ALLOWED) {
      const cats = await load(a.file);
      const value = cats.en[a.key];
      expect(
        value,
        `${a.file} ${a.key} is gone: drop the exception`
      ).toBeTypeOf("string");
      expect(
        BANNED.en.test(visibleText(value)),
        `${a.file} ${a.key} no longer holds a banned word: drop the exception`
      ).toBe(true);
    }
  });
});
