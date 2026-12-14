#!/usr/bin/env node
/**
 * gate-plan-replay.mjs — would gate-plan.mjs have asked for the gates that
 * went red on main? The recall measurement of phase 1 (shadow): its number
 * decides whether a plan may ever be enforced.
 *
 *   node scripts/ci/gate-plan-replay.mjs <repo> <A..B | --since YYYY-MM-DD>
 *        [--dir <repo git dir>] [--wt ~/wt] [--format table|json]
 *
 * Read-only. Its inputs are the devbox's own records, read where they lie
 * (run it ON the devbox, `nice -n 19`):
 *   - ~/wt/baseline/culprits/*.json  every NEW red of a main baseline
 *     (culprit.py: green in the previous baseline that ran the gate, red in
 *     this one), with the commit ranges each repo moved by and, when
 *     attributed, the culprit commit;
 *   - ~/wt/done.log + the run summaries it names: the gates actually asked
 *     at each landed sha (a private repo lands the exact sha it gated).
 *
 * Landing units:
 *   synap-backend  each first-parent merge on main (a PR), c^1..c
 *   other repos    each gated sha now on main, from the landed sha before
 *                  it (the nearest gated ancestor; else its first parent)
 * A culprit record counts against the unit holding its culprit sha; an
 * unattributed record (ambiguous, or closed before a bisect) against the
 * repo's whole range in it (base=from, head=to): "range recall", weaker.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gitIn, loadMap, plan } from "./gate-plan.mjs";

const GATE_LINE = /^([A-Za-z0-9][\w:.@/-]*) exit=-?\d+/;
const SETUP = /^(install|app|backend|be|be-build|be-tree)$/;

/** a summary LINE id → the gate id that writes it (gate.sh gate()). */
export function gateIdOf(line) {
  if (/^be-file-/.test(line)) return "be-file";
  if (/^be-touched-/.test(line)) return "be-touched";
  if (/^be-app-(tsc|file|touched|tripwires)-/.test(line))
    return line.match(/^be-app-(tsc|file|touched|tripwires)/)[0];
  if (/^be-types-(build|test)$/.test(line)) return "be-types";
  if (line === "app-check-flows") return "app-flows";
  if (/^app-check:/.test(line)) return "app-design";
  return line;
}

/** The gate ids a summary asked: its gate lines, setup lines left out. */
export function askedOf(text) {
  const ids = new Set();
  let repo = null;
  let ref = null;
  for (const raw of text.split("\n")) {
    // ANSI escapes in a gate summary line: the control character is the point of this regex.
    // eslint-disable-next-line no-control-regex
    const s = raw.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
    const h = s.match(/^== (\S+)\s+repo=(\S+) ref=(\S+)/);
    if (h) {
      repo = h[2];
      ref = h[3];
      continue;
    }
    const m = s.match(GATE_LINE) ?? s.match(/^([\w:.-]+) skipped: /);
    if (!m) continue;
    const id = m[1];
    if (SETUP.test(id) || /^(app|be) (dists|tree|build)/.test(s)) continue;
    if (/^(install|app dists|backend dists|be tree|be build)/.test(s)) continue;
    ids.add(gateIdOf(id));
  }
  return { repo, ref, ids: [...ids].sort() };
}

function readRuns(wt, since) {
  const log = join(wt, "done.log");
  const runs = [];
  if (!existsSync(log)) return runs;
  for (const line of readFileSync(log, "utf8").split("\n")) {
    const c = line.split("\t");
    if (c.length < 5 || c[0] < since) continue;
    // a negative control, a main baseline or a culprit probe is no landing's ask
    if (/-neg\d*$/.test(c[1]) || /^baseline/.test(c[1])) continue;
    if (/\/baseline\/culprits\//.test(c[4])) continue;
    const path = c[4];
    if (!path || !existsSync(path)) continue;
    let text;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    const a = askedOf(text);
    if (a.repo && a.ref && /^[0-9a-f]{40}$/.test(a.ref))
      runs.push({ at: c[0], name: c[1], ...a });
  }
  return runs;
}

function readCulprits(wt, since) {
  const dir = join(wt, "baseline", "culprits");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      try {
        return JSON.parse(readFileSync(join(dir, f), "utf8"));
      } catch {
        return null;
      }
    })
    .filter((d) => d && (d.created ?? d.named_at ?? "") >= since);
}

const covers = (ids, gate, map) => {
  if (ids.includes(gate)) return true;
  return ids.some((a) => (map.covers?.[a] ?? []).includes(gate));
};

/**
 * PLAN-vs-ASK at the id level: a summary shows how many test files a *-file
 * gate ran, not which, so the files of a planned *-file call count as asked
 * when the same *-file gate, its *-touched twin or its full suite ran.
 */
export function idCoverage(p, asked, map) {
  const fg = p.fileArgs.gate;
  const missing = p.ids.filter(
    (id) =>
      !covers(asked, id, map) &&
      !(
        id === fg &&
        asked.some(
          (a) =>
            a === fg ||
            (map.covers?.[a] ?? []).some((c) => c.startsWith(`${fg}:`))
        )
      )
  );
  return { covered: missing.length === 0, missing };
}

export function replay({ repo, range, since, dir, wt, map = loadMap() }) {
  const git = gitIn(dir);
  const tip = git("rev-parse", "origin/main").trim();
  const sinceDate = since ?? "1970-01-01";
  const runs = readRuns(wt, sinceDate);
  const culprits = readCulprits(wt, sinceDate);
  const onMain = (sha) => {
    try {
      git("merge-base", "--is-ancestor", sha, tip);
      return true;
    } catch {
      return false;
    }
  };
  // landing units
  const units = [];
  if (repo === "synap-backend") {
    const list = git(
      "rev-list",
      "--first-parent",
      ...(range ? [range] : [`--since=${sinceDate}`, tip])
    )
      .split("\n")
      .filter(Boolean);
    for (const c of list) units.push({ head: c, base: `${c}^1`, asked: null });
  } else {
    const mine = runs.filter((r) => r.repo === repo);
    const byRef = new Map();
    for (const r of mine) {
      if (!byRef.has(r.ref)) byRef.set(r.ref, new Set());
      for (const id of r.ids) byRef.get(r.ref).add(id);
    }
    const landed = [...byRef.keys()].filter(onMain);
    const set = new Set(landed);
    for (const s of landed) {
      const anc = git("rev-list", "--max-count=3000", `${s}^`)
        .split("\n")
        .filter(Boolean);
      const prev = anc.find((a) => set.has(a));
      units.push({
        head: s,
        base: prev ?? `${s}^1`,
        asked: [...byRef.get(s)].sort(),
      });
    }
  }
  const rows = [];
  for (const u of units) {
    let p;
    try {
      p = plan({ repo, dir, head: u.head, base: u.base, map });
    } catch (e) {
      rows.push({ ...u, error: String(e.message).slice(0, 160) });
      continue;
    }
    const subject = git("log", "-1", "--format=%s", u.head).trim().slice(0, 70);
    const reds = culprits
      .filter((d) => d.culprit?.sha === u.head)
      .map((d) => ({
        gate: d.gate,
        record: d.id,
        inPlan: covers(p.ids, d.gate, map),
        inAsk: u.asked ? covers(u.asked, d.gate, map) : null,
      }));
    rows.push({
      head: u.head,
      base: u.base,
      subject,
      plan: p.ids,
      wide: p.wide,
      why: p.why,
      planFiles:
        p.fileArgs.changed.length +
        p.fileArgs.tripwire.length +
        p.fileArgs.declared.length,
      asked: u.asked,
      askCovers: u.asked ? idCoverage(p, u.asked, map) : null,
      reds,
    });
  }
  // unattributed records: the repo's whole range
  const ranged = [];
  for (const d of culprits.filter((x) => !x.culprit?.sha && x.ranges?.[repo])) {
    const r = d.ranges[repo];
    try {
      const p = plan({ repo, dir, head: r.to, base: r.from, map });
      ranged.push({
        gate: d.gate,
        record: d.id,
        state: d.state,
        commits: r.commits?.length ?? null,
        inPlan: covers(p.ids, d.gate, map),
        plan: p.ids,
      });
    } catch (e) {
      ranged.push({
        gate: d.gate,
        record: d.id,
        error: String(e.message).slice(0, 120),
      });
    }
  }
  const reds = rows.flatMap((r) => r.reds ?? []);
  const sized = rows.filter((r) => r.plan);
  const asked = rows.filter((r) => r.asked);
  const avg = (xs) =>
    xs.length ? +(xs.reduce((a, b) => a + b, 0) / xs.length).toFixed(2) : null;
  return {
    repo,
    since: sinceDate,
    units: rows.length,
    recall: {
      attributed: reds.length,
      inPlan: reds.filter((x) => x.inPlan).length,
      inAsk: reds.filter((x) => x.inAsk).length,
    },
    rangeRecall: {
      records: ranged.length,
      inPlan: ranged.filter((x) => x.inPlan).length,
    },
    planSize: avg(sized.map((r) => r.plan.length)),
    planWide: sized.filter((r) => r.wide).length,
    askedSize: avg(asked.map((r) => r.asked.length)),
    planSizeWhereAsked: avg(
      asked.filter((r) => r.plan).map((r) => r.plan.length)
    ),
    askCoversPlan: asked.filter((r) => r.askCovers?.covered).length,
    askedUnits: asked.length,
    rows,
    ranged,
  };
}

function main() {
  const a = process.argv.slice(2);
  const o = { wt: join(homedir(), "wt"), format: "table" };
  const pos = [];
  for (let i = 0; i < a.length; i++) {
    if (a[i] === "--since") o.since = a[++i];
    else if (a[i] === "--dir") o.dir = a[++i];
    else if (a[i] === "--wt") o.wt = a[++i];
    else if (a[i] === "--format") o.format = a[++i];
    else pos.push(a[i]);
  }
  o.repo = pos[0];
  if (pos[1]) o.range = pos[1];
  if (!o.repo)
    throw new Error(
      "usage: gate-plan-replay.mjs <repo> <A..B | --since YYYY-MM-DD> [--dir D] [--wt W]"
    );
  o.dir ??= join(homedir(), "Documents/Code/synap", o.repo);
  const r = replay(o);
  if (o.format === "json")
    return void process.stdout.write(`${JSON.stringify(r, null, 2)}\n`);
  const out = [];
  for (const x of r.rows) {
    if (x.error) {
      out.push(`${x.head.slice(0, 9)}  ERROR ${x.error}`);
      continue;
    }
    const red = x.reds
      .map(
        (d) =>
          `${d.gate}:${d.inPlan ? "IN-PLAN" : "MISSED"}${d.inAsk === null ? "" : d.inAsk ? "/asked" : "/not-asked"}`
      )
      .join(",");
    out.push(
      `${x.head.slice(0, 9)}  plan=${x.plan.length}${x.wide ? "W" : ""}  asked=${x.asked ? x.asked.length : "-"}${x.askCovers ? (x.askCovers.covered ? " covers" : " misses:" + x.askCovers.missing.join("+")) : ""}  ${red ? `RED ${red}  ` : ""}${x.subject}`
    );
  }
  for (const x of r.ranged)
    out.push(
      `range  ${x.gate} ${x.record} ${x.error ? `ERROR ${x.error}` : `${x.inPlan ? "IN-PLAN" : "MISSED"} (${x.commits} commits, plan=${x.plan.join(" ")})`}`
    );
  out.push(
    `SUMMARY ${r.repo} since ${r.since}: units=${r.units} recall(attributed) ${r.recall.inPlan}/${r.recall.attributed} in plan, ${r.recall.inAsk}/${r.recall.attributed} were asked · range recall ${r.rangeRecall.inPlan}/${r.rangeRecall.records} · plan size avg ${r.planSize} (wide ${r.planWide}) · asked avg ${r.askedSize} over ${r.askedUnits} gated landings (plan avg there ${r.planSizeWhereAsked}; ask covered plan ${r.askCoversPlan}/${r.askedUnits})`
  );
  process.stdout.write(`${out.join("\n")}\n`);
}

if (process.argv[1]?.endsWith("gate-plan-replay.mjs")) main();
