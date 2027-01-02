import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * Pod admin is the one app (decision 544dfb81), and no screen of it sends the
 * person to the Synap desktop app (founder, 9 Dec 2026, decision 497bfce6):
 * no "Open in app" button, no "…in the Synap app" sentence, no exit target
 * that names it.
 *
 * A SOURCE scan, because the defect is words: it typechecks and it renders.
 * Every `.ts` / `.tsx` under the app is read (the walk excludes, it does not
 * list), comments stripped, and matched against the spellings that were in
 * the tree before the change, English and French.
 *
 * What it does NOT see:
 *   - a pointer written without the word "app" or "Synap" ("open it on your
 *     computer"), or built from pieces at run time;
 *   - words that arrive from the pod or from `@synap-core/types` (a catalog
 *     outside this app);
 *   - a `synap://` link: `exit-door.test.ts` holds that one (one minter, the
 *     phone's pairing link).
 * Granularity is the line: an allowed phrase is removed from its own file
 * only, so a second pointer on the same line still fails.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(ts|tsx)$/.test(entry)) continue;
      if (/\.test\.tsx?$/.test(entry)) continue;
      if (/\.d\.ts$/.test(entry)) continue;
      out.push(full);
    }
  };
  walk(APP_ROOT);
  return out;
}

/** The spellings of a pointer to the desktop app, as they were written. */
const POINTERS: readonly RegExp[] = [
  // "Open in app", "Create in app", "in the app", "in the Synap app",
  // "in the desktop app". Not "in the mobile app", not "in your apps".
  /\bin (?:the |your )?(?:synap |desktop )?app\b/i,
  // "the desktop app creates one", "Open the Synap app".
  /\b(?:desktop|synap) app\b/i,
  // "Ouvrir dans l’app", "dans l’application" (not "l’application mobile").
  /\bdans l[’']app(?:lication)?\b(?! mobile)/i,
  // "L’app Synap dessine…", "l’app de bureau".
  /\bl[’']app(?:lication)? (?:synap|de bureau)\b/i,
  /\bapp(?:lication)? de bureau\b/i,
  // "Open the plan in Synap", "Ouvrir dans Synap".
  /\b(?:in|dans) synap\b/i,
  // The exit target and its props.
  // No closing \b: `OpenInAppLink`, `openInAppHref`.
  /\b(?:openInApp|OpenInApp|objectInApp|openInDesktop)/,
];

/**
 * Class (c): a phrase that matches a spelling and is NOT a pointer. Each is
 * the exact text, in one file, with why it stays.
 */
const KEPT: ReadonlyArray<{ file: string; text: string; why: string }> = [
  {
    file: "app/_lib/presence/ways-in/copy.ts",
    text: "Touch ID in the desktop app",
    why: "a fact about where a device key was made (Touch ID lives on that device), in the list of the person's ways in",
  },
  {
    file: "app/_lib/presence/ways-in/copy.ts",
    text: "Touch ID dans l’app de bureau",
    why: "the same fact, in French",
  },
  {
    file: "app/_lib/object/views/copy.ts",
    text: "it acts for you in Synap and in your apps",
    why: "Synap is the product here (the pod), not an app to go to",
  },
  {
    file: "app/_lib/object/views/copy.ts",
    text: "elle agit pour vous dans Synap et dans vos apps",
    why: "the same sentence, in French",
  },
  {
    file: "app/oauth/consent/copy.ts",
    text: "Create a space in Synap",
    why: "Synap is the product here; a space is created on the pod",
  },
  {
    file: "app/oauth/consent/copy.ts",
    text: "Créez un espace dans Synap",
    why: "the same sentence, in French",
  },
  {
    file: "app/oauth/consent/copy.ts",
    text: '"tier.verified": "Synap app"',
    why: "the trust tier of a CONNECTING app (first-party), on the consent screen",
  },
  {
    file: "app/apps/_lib/pod-app-view.ts",
    text: '"Synap app" : "Unverified app"',
    why: "the same trust tier, on a connected app's page",
  },
  {
    file: "app/start/apps/_lib/copy.ts",
    text: 'synapApp: "Synap app"',
    why: "the same trust tier (first-party), on an app the admin approved, in the onboarding's apps step",
  },
  {
    file: "app/(admin)/my-connections/_lib/copy.ts",
    text: '"company.synapApp": "Synap app"',
    why: "the same trust tier (first-party), on an app the pod admin approved for everyone (Apps your company uses)",
  },
  {
    file: "app/(admin)/my-connections/page.tsx",
    text: "Every Synap app you're signed in to",
    why: "the person's own sign-ins to first-party apps, listed to sign out of",
  },
  {
    file: "app/(admin)/my-connections/page.tsx",
    text: '"synap app connect"',
    why: "a CLI command shown to copy",
  },
  {
    file: "app/(admin)/applications/_lib/copy.ts",
    text: "hat can be approved in the app",
    why: "the app is the connected one whose page this is (a pod app), and the setting says what its people approve there",
  },
];

interface Scanned {
  path: string;
  body: string;
}

const FILES: Scanned[] = sourceFiles().map((path) => ({
  path: relative(APP_ROOT, path),
  body: stripComments(readFileSync(path, "utf8"), "ts"),
}));

/** The lines of `file` that point at the desktop app, kept phrases aside. */
function pointersIn(file: Scanned): string[] {
  let body = file.body;
  for (const kept of KEPT) {
    if (kept.file === file.path) body = body.split(kept.text).join("");
  }
  return body
    .split("\n")
    .filter((line) => POINTERS.some((p) => p.test(line)))
    .map((line) => `${file.path}: ${line.trim()}`);
}

describe("pod admin never points at the desktop app", () => {
  it("scans the whole app (guards against a broken walker)", () => {
    expect(FILES.length).toBeGreaterThan(400);
    // The files that held the most pointers are in the scan.
    for (const path of [
      "lib/open-in.ts",
      "lib/exit-link.tsx",
      "app/_lib/object/views/copy.ts",
      "app/(admin)/tools/_lib/copy.ts",
      "app/proposal/[id]/copy.ts",
    ]) {
      expect(FILES.some((f) => f.path === path)).toBe(true);
    }
  });

  it("no source file holds a pointer to the desktop app", () => {
    expect(FILES.flatMap(pointersIn)).toEqual([]);
  });

  it("every kept phrase is still in its file, and still matches a spelling", () => {
    // A stale entry is a hole with a reason attached; one that matches no
    // spelling keeps nothing and only reads as cover.
    for (const kept of KEPT) {
      const file = FILES.find((f) => f.path === kept.file);
      expect(file?.body.includes(kept.text), `${kept.file}: ${kept.text}`).toBe(
        true
      );
      expect(
        POINTERS.some((p) => p.test(kept.text)),
        `${kept.file}: ${kept.text}`
      ).toBe(true);
      expect(kept.why.length).toBeGreaterThan(10);
    }
  });
});

describe("the scan sees what it hunts", () => {
  // Each line is one that stood in the tree before 9 Dec 2026.
  it.each([
    ['label="Open in app"'],
    ['"exit.create": "Create in app",'],
    ['"exit.edit": "Edit kinds in app",'],
    ['"skill.turnOnInApp": "Turn on in the app",'],
    ['"history.showAll": "Show all its runs in the desktop app",'],
    ['title="Secrets are created and edited in the desktop app"'],
    ['? "You haven\'t set up a vault yet. The desktop app creates one."'],
    [
      '"Drawn by {name} in the Synap app. Pod admin can’t draw this cell here.",',
    ],
    ["The pod owner has to let you in. Open the Synap app (Relay or"],
    ['"plan.open": "Open the plan in Synap",'],
    ['"mark.app": "Opens in the app",'],
    ['openInDesktop: "Open in the Synap desktop app",'],
    ['"project.openInApp": "Ouvrir dans l’app",'],
    ['openInApp: "Ouvrir dans l’application",'],
    ['"L’app Synap dessine cette cellule.",'],
    ['"Voir toutes ses exécutions dans l’app de bureau",'],
    ['"done.open": "Ouvrir dans Synap",'],
    ['exit={openIn({ kind: "objectInApp", objectKind: "agent", id })}'],
    ['<OpenInAppLink type="session" id={id} />'],
    ["secondaryActions: openInApp,"],
  ])("%s", (line) => {
    expect(pointersIn({ path: "sample.tsx", body: line })).toHaveLength(1);
  });

  it.each([
    ['"done.phoneGet": "Get the Synap mobile app",'],
    ['"done.open": "Ouvrir dans l’application mobile Synap",'],
    ["If the mobile app asks for this pod&apos;s address:"],
    ['"Views are made in your apps: a board, a table, a bento."'],
    ['"edit.appOpen": "Ouvrir l’application",'],
    ["Allow apps that are not Synap apps"],
    ["const DIAGNOSE_IN_APP = new Set();"],
  ])("leaves alone: %s", (line) => {
    expect(pointersIn({ path: "sample.tsx", body: line })).toEqual([]);
  });

  it("a kept phrase is removed from its own file only", () => {
    const phrase = "Touch ID in the desktop app";
    expect(
      pointersIn({ path: "app/_lib/presence/ways-in/copy.ts", body: phrase })
    ).toEqual([]);
    expect(pointersIn({ path: "app/other.tsx", body: phrase })).toHaveLength(1);
    // A second pointer on a kept line still fails.
    expect(
      pointersIn({
        path: "app/_lib/presence/ways-in/copy.ts",
        body: `${phrase}. Open in app`,
      })
    ).toHaveLength(1);
  });

  it("reads a pointer in a string, and not one in a comment", () => {
    const strip = (text: string) => stripComments(text, "ts");
    expect(
      pointersIn({ path: "s.tsx", body: strip('const l = "Open in app";') })
    ).toHaveLength(1);
    expect(
      pointersIn({
        path: "s.tsx",
        body: strip("// it used to say Open in app\nconst l = 1;"),
      })
    ).toEqual([]);
  });
});
