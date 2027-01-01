/**
 * A member reads no internal word (founder, 29 Nov 2026). "agent" left the
 * list on 29 Dec 2026 (founder: members have the agents part too). Scans the EN and
 * FR values of every member-console catalog (`member-console-catalogs.ts`)
 * for the words a non-technical employee must not read: pod, session,
 * session room, proposal, criteria, audit log, workspace, playbook,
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
  MEMBER_ROUTE_CATALOGS,
} from "./member-console-catalogs";
import { routeAccess } from "./route-policy";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const BANNED: Record<"en" | "fr", RegExp> = {
  en: /\b(pods?|sessions?|session rooms?|proposals?|criteria|criterion|audit logs?|workspaces?|playbooks?|entity|entities|verbs?|capabilit(?:y|ies))\b/i,
  fr: /\b(pods?|sessions?|salle de la session|propositions?|crit[èe]res?|journal d['’]audit|espaces? de travail|playbooks?|entit[ée]s?|verbes?|capacit[ée]s?)\b/i,
};

/**
 * Justified exceptions, by catalog file and keys. Each key must still exist
 * and still hold a banned word (checked below), so this list cannot rot.
 */
const ENTITIES =
  "'Entities' is the page's approved name (founder, 29 Dec 2026).";
const ADMIN_ONLY = "Drawn for an admin only, in a catalog a member shares.";
const OWNER_ONLY = "Home's first day, the owner's lines only.";
const ALLOWED: ReadonlyArray<{
  file: string;
  keys: readonly string[];
  why: string;
}> = [
  {
    file: "app/_lib/request/copy.ts",
    keys: ["detail.proposalId"],
    why: "The id of the request, shown only inside Advanced, which a member does not see (#1429): the raw id is what support asks for.",
  },
  {
    file: "app/proposal/[id]/copy.ts",
    keys: ["advanced.proposalId"],
    why: "Same: the Advanced block's id label; a member does not see Advanced.",
  },
  { file: "app/(admin)/data/_lib/copy.ts", keys: ["records"], why: ENTITIES },
  {
    file: "app/(admin)/entities/copy.ts",
    keys: [
      "title",
      "view.label",
      "map.description",
      "graph.label",
      "graph.panel",
      "graph.goneBody",
    ],
    why: ENTITIES,
  },
  {
    file: "app/_lib/projects-home/copy.ts",
    keys: ["description.first.owner", "setup.intent.title"],
    why: OWNER_ONLY,
  },
  {
    file: "app/(admin)/display/_lib/copy.ts",
    keys: ["page.description.views"],
    why: ADMIN_ONLY,
  },
  {
    file: "app/(admin)/agents/_lib/copy.ts",
    keys: ["owner.pod"],
    why: ADMIN_ONLY,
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
    if (!statSync(d).isDirectory()) {
      if (/^export const en\b/m.test(readFileSync(d, "utf8")))
        found.push(relative(ROOT, d));
      return;
    }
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
          if (ALLOWED.some((a) => a.file === file && a.keys.includes(key)))
            continue;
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
      for (const key of a.keys) {
        expect(
          cats.en[key],
          `${a.file} ${key} is gone: drop the exception`
        ).toBeTypeOf("string");
        expect(
          BANNED.en.test(visibleText(cats.en[key]!)) ||
            BANNED.fr.test(visibleText(cats.fr[key]!)),
          `${a.file} ${key} no longer holds a banned word: drop the exception`
        ).toBe(true);
      }
    }
  });
});

/** Every page under `app/`, as its address. */
function pageRoutes(dir = join(ROOT, "app"), at = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      // A route group, `(admin)`, is no part of the address.
      return pageRoutes(p, name.startsWith("(") ? at : `${at}/${name}`);
    }
    return name === "page.tsx" ? [at || "/"] : [];
  });
}

describe("the member's routes", () => {
  it("each says where its words are", () => {
    const opens = pageRoutes().filter(
      (route) =>
        route !== "/" &&
        routeAccess(route.replace(/\[[^\]]+\]/g, "x")) === "signed-in"
    );
    expect(opens.length).toBeGreaterThan(40);
    expect(
      opens.filter((route) => !(route in MEMBER_ROUTE_CATALOGS)),
      "add each to MEMBER_ROUTE_CATALOGS"
    ).toEqual([]);
    expect(
      Object.keys(MEMBER_ROUTE_CATALOGS).filter((r) => !opens.includes(r)),
      "no longer a member's page: drop it"
    ).toEqual([]);
  });
});
