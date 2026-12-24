/**
 * TRIPWIRE: no agent is taught a devbox or loopback address to hand a person
 * (founder, 29 Nov 2026). An agent gave the founder `http://devbox:3007` as
 * the link to a design because the `synap-design` skill named it
 * (`skills/synap-design/loop.md`). The devbox is one machine on the
 * founder's private network: a phone, a client or a pod cannot open it. The
 * link to hand out is the one the pod's write door returns
 * (`${PUBLIC_URL}/open/<id>`, which sends a person to pod admin).
 *
 * The scanned set is DERIVED, so a new file joins it by existing:
 *   - every skill SOURCE under `skills/` (`*.md`, `_skill.yaml`,
 *     `_teaching.json`), except the `SKILL.md` a package with `_order.txt`
 *     assembles from those same topics: what agents load from the pod and
 *     the CLI;
 *   - every string of the committed MCP manifest (`mcp-tools.manifest.json`):
 *     what every agent is told about every tool;
 *   - when the sibling checkout is here (locally and on the devbox; CI checks
 *     out this repo alone): the catalog the pod installs from app-bases
 *     (`packages/workspace-templates/{skills,src,capabilities}`: skill
 *     bodies, playbook texts, capability descriptions) and the IS's OWN skill
 *     files (`apps/intelligence-hub/src/skills/*.md`).
 *
 * WHAT IT DOES NOT SEE, stated rather than implied: the IS `baseline/` copy
 * (a mirror of `skills/` that the IS drift test, `baseline-drift.test.ts`,
 * holds equal to it: this scan of the source covers it); the catalog and the
 * IS files in CI (no sibling there: those cases skip with the reason
 * printed); an address spelled another way (an IP of the devbox, a tailnet
 * name without `devbox`, `localhost` on a port outside 3000-3099); and TS
 * string literals of `packages/api/src` other than the manifest.
 *
 * ALLOWED: an address an agent legitimately reads, each with its reason, in
 * `ALLOWED` below. Exact (file + address), and every entry must still match,
 * so a stale one fails. The granularity is the file and the address, not
 * the count: a second `localhost:3010` in an allowed file passes. An operator runbook that names the devbox for
 * operators may be added here with its reason; prose ABOUT the devbox
 * ("render on the Mac, else the devbox:") never matches.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  siblingCheckout,
  siblingSkipReason,
} from "../../../../scripts/sibling-checkout.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "../../../..");
const SKILLS = join(REPO, "skills");
const MANIFEST = join(
  REPO,
  "packages/api/src/routers/mcp/tools/mcp-tools.manifest.json"
);
const APP = siblingCheckout("synap-app");
const IS = siblingCheckout("synap-intelligence-service");

/**
 * A devbox host (`devbox:3007`, `http://devbox`, `devbox.<tailnet>`, not a
 * file such as `devbox.sh`), a localhost port of the devbox range
 * (3000-3099), or the loopback address.
 */
const DEVBOX_ADDRESS =
  /\/\/devbox\b|\bdevbox(?::\d{2,5}\b|\.(?!(?:sh|md|ts|js|mjs|json|py|ya?ml|txt)\b)[a-z][a-z0-9-]*)|\blocalhost:30\d\d\b|\b127\.0\.0\.1\b/gi;

/** The addresses in `text`. */
function addressesIn(text: string): string[] {
  return [...text.matchAll(DEVBOX_ADDRESS)].map((m) => m[0]);
}

type Root = "backend" | "app" | "is";

interface Allowed {
  root: Root;
  /** Path relative to its repo root. */
  file: string;
  /** The address exactly as written. */
  address: string;
  reason: string;
}

const ALLOWED: readonly Allowed[] = [
  {
    root: "backend",
    file: "skills/synap-app/creating-the-base-app.md",
    address: "localhost:3010",
    reason:
      "the developer's own dev server of an app they just scaffolded, printed by `pnpm dev` on the same line",
  },
  {
    root: "app",
    file: "packages/workspace-templates/skills/open-design-edit/open-design-edit.skill.json",
    address: "127.0.0.1",
    reason:
      "Open Design runs on the agent's own computer; the agent probes its daemon there and the person opens it on that computer",
  },
  {
    root: "app",
    file: "packages/workspace-templates/capabilities/proton.capability.json",
    address: "127.0.0.1",
    reason:
      "Proton Bridge runs on the person's own computer; the description says the bridge talks to it there",
  },
];

function filesUnder(dir: string, keep: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path, keep));
    else if (keep(entry.name)) out.push(path);
  }
  return out;
}

/** A package's assembled SKILL.md: built from the topics scanned beside it. */
function isAssembled(path: string): boolean {
  return (
    path.endsWith("/SKILL.md") && existsSync(join(dirname(path), "_order.txt"))
  );
}

const skillFiles = filesUnder(
  SKILLS,
  (name) =>
    name.endsWith(".md") || name === "_skill.yaml" || name === "_teaching.json"
).filter((path) => !isAssembled(path));

/** Every string in the manifest, wherever it is nested. */
function manifestStrings(): string[] {
  const out: string[] = [];
  const walk = (node: unknown) => {
    if (typeof node === "string") out.push(node);
    else if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object")
      Object.values(node as Record<string, unknown>).forEach(walk);
  };
  walk(JSON.parse(readFileSync(MANIFEST, "utf8")));
  return out;
}

const appFiles = APP
  ? ["skills", "src", "capabilities"].flatMap((sub) =>
      filesUnder(
        join(APP, "packages/workspace-templates", sub),
        (name) =>
          !/\.test\.[cm]?[jt]s$/.test(name) &&
          (name.endsWith(".md") ||
            name.endsWith(".json") ||
            /\.ya?ml$/.test(name))
      )
    )
  : [];

/** The IS's own skill files (its `baseline/` is the mirror of `skills/`). */
const IS_SKILLS = IS ? join(IS, "apps/intelligence-hub/src/skills") : null;
/** Empty when the folder moved: the IS case's non-vacuity floor then fails. */
const isFiles =
  IS_SKILLS && existsSync(IS_SKILLS)
    ? readdirSync(IS_SKILLS)
        .filter((name) => name.endsWith(".md"))
        .map((name) => join(IS_SKILLS, name))
    : [];

interface Hit {
  root: Root;
  file: string;
  address: string;
  line: string;
}

function hitsIn(root: Root, base: string, files: string[]): Hit[] {
  const hits: Hit[] = [];
  for (const path of files) {
    const file = relative(base, path);
    for (const line of readFileSync(path, "utf8").split("\n"))
      for (const address of addressesIn(line))
        hits.push({ root, file, address, line: line.trim().slice(0, 160) });
  }
  return hits;
}

const isAllowed = (hit: Hit) =>
  ALLOWED.some(
    (a) =>
      a.root === hit.root && a.file === hit.file && a.address === hit.address
  );

/** Allowed entries of `root` that no hit matches any more. */
function staleAllowed(root: Root, hits: Hit[]): Allowed[] {
  return ALLOWED.filter(
    (a) =>
      a.root === root &&
      !hits.some((h) => h.file === a.file && h.address === a.address)
  );
}

const show = (hits: Hit[]) =>
  hits.map((h) => `${h.root}:${h.file}: ${h.address} — ${h.line}`);

if (!APP) console.warn(siblingSkipReason("synap-app", "no-devbox-address"));
if (!IS)
  console.warn(
    siblingSkipReason("synap-intelligence-service", "no-devbox-address")
  );

describe("tripwire: no devbox or loopback address taught to agents", () => {
  it("SELF-CHECK: the detector finds the addresses it hunts, and passes prose about the devbox", () => {
    expect(
      addressesIn("the Design app at `http://devbox:3007`: the Map")
    ).toEqual(["//devbox"]);
    expect(addressesIn("open devbox:3006/mcp")).toEqual(["devbox:3006"]);
    expect(addressesIn("at devbox.tail1234.ts.net")).toEqual([
      "devbox.tail1234",
    ]);
    expect(addressesIn("served on localhost:3007 and 127.0.0.1:6006")).toEqual([
      "localhost:3007",
      "127.0.0.1",
    ]);
    expect(
      addressesIn(
        "Example: render on the Mac, else the devbox: run devbox.sh, read devbox-gates, ssh devbox"
      )
    ).toEqual([]);
  });

  it("SELF-CHECK: the scan reads the skills and the manifest (non-vacuity)", () => {
    expect(skillFiles.length).toBeGreaterThan(80);
    expect(
      skillFiles.some((p) => p.endsWith("skills/synap-design/loop.md"))
    ).toBe(true);
    // An assembled SKILL.md is left out; a standalone one is read.
    expect(skillFiles.some((p) => p.endsWith("skills/synap/SKILL.md"))).toBe(
      false
    );
    expect(skillFiles.some((p) => p.endsWith("skills/agent-os/SKILL.md"))).toBe(
      true
    );
    expect(manifestStrings().length).toBeGreaterThan(500);
  });

  it("no skill source teaches a devbox or loopback address", () => {
    const hits = hitsIn("backend", REPO, skillFiles);
    expect(show(hits.filter((h) => !isAllowed(h)))).toEqual([]);
    expect(staleAllowed("backend", hits)).toEqual([]);
  });

  it("no MCP tool text names a devbox or loopback address", () => {
    const found = manifestStrings().flatMap((text) =>
      addressesIn(text).map((a) => `${a} — ${text.slice(0, 160)}`)
    );
    expect(found).toEqual([]);
  });

  it.runIf(APP !== null)(
    "no catalog skill, playbook or capability text names one (app-bases checkout)",
    () => {
      expect(appFiles.length).toBeGreaterThan(50);
      const hits = hitsIn("app", APP!, appFiles);
      expect(show(hits.filter((h) => !isAllowed(h)))).toEqual([]);
      expect(staleAllowed("app", hits)).toEqual([]);
    }
  );

  it.runIf(IS !== null)(
    "no IS-own skill file names one (intelligence-service checkout)",
    () => {
      expect(isFiles.length).toBeGreaterThan(3);
      const hits = hitsIn("is", IS!, isFiles);
      expect(show(hits.filter((h) => !isAllowed(h)))).toEqual([]);
      expect(staleAllowed("is", hits)).toEqual([]);
    }
  );
});
