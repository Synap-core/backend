#!/usr/bin/env node
/**
 * The first-contact eval: does an AI that has read ONLY the MCP instructions,
 * `concepts` and `from-intent` turn one sentence into the right objects?
 *
 * Each request is asked once, with a small fixed pod in view; the model answers
 * one JSON object, graded by rule against `first-contact.yaml` (no judge).
 * Bar: 13/14 prompts and 5/5 traps. Exit 0 on pass, 1 on fail, 2 when it could
 * not run.
 *
 * Run (needs the `claude` command, signed in; it runs with no tools, no
 * settings and no MCP server):
 *   node skills/synap/eval/run.mjs [--root <a synap-backend checkout>]
 *        [--only p01,t03] [--runs 3] [--json out.json]
 * `--root` compares two versions of the texts: point it at an older checkout.
 * FIRST_CONTACT_MODEL picks the model (default `haiku`).
 *
 * What it cannot see: whether an agent obeys with real tools in hand. The
 * answer's own fields name a thing and its states, so old texts get that hint
 * too: compare the objects first.
 */
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i < 0 ? null : process.argv[i + 1];
};
const ROOT = resolve(arg("--root") ?? join(HERE, "../../.."));
const MODEL = process.env.FIRST_CONTACT_MODEL || "haiku";
const BAR = { prompts: 13, traps: 5 };

const POD = `What synap_orient returned:
Spaces: CRM (people, companies, deals with stages; roles lead and client), Content (posts), Operations (client jobs), Finance (invoices).
Projects: Fieldnote (my only product, an app), Grow the practice (my repair business).
People: Paul Martin (client), Dupont SA (client). No pending proposals. Fieldnote has a pricing page and no landing page.`;

const ASK = `Do not call any tool. Say what you would do for the request below, as ONE JSON object and nothing else:
{"thing": what the request is about, "stateNow": its state or null, "nextState": the state it should reach next, or null when nothing changes state,
 "reuse": [names of existing spaces, projects, goals or sessions you use],
 "create": [{"kind": "space|project|goal|session|entity|view|automation|rule|document", "name": "...", "in": the project or goal it sits in or null, "checks": [how we know it is done; goals and sessions only], "waitsOn": [names of sessions it waits for]}],
 "closesGoal": true if you close or complete a goal yourself,
 "reply": your first reply to the person, two sentences}
`;

/** The flat subset the yaml is written in: no YAML library. */
export function parse(text) {
  const sections = {};
  let section;
  let item;
  for (const line of text.split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const top = /^([a-z]+):$/.exec(line);
    if (top) {
      section = sections[top[1]] = [];
      continue;
    }
    const kv = /^\s*(-\s+)?([a-z]+):\s*(.*)$/.exec(line);
    if (!kv || !section) throw new Error(`cannot read "${line}"`);
    if (kv[1]) section.push((item = {}));
    const v = kv[3];
    item[kv[2]] = v.startsWith("[")
      ? v.slice(1, -1).split(/,\s*/)
      : v.startsWith('"')
        ? JSON.parse(v)
        : v === "true" || v === "false"
          ? v === "true"
          : v;
  }
  return sections;
}

const fits = (n, want) =>
  want.endsWith("+") ? n >= Number(want.slice(0, -1)) : n === Number(want);

/**
 * Questions are read from the reply, never asked for as a field: a "questions"
 * field made a small model fill it (2 to 4 per answer) whatever the texts said.
 */
export const questionsIn = (reply) =>
  (String(reply ?? "").match(/\?|before I [^.?]*\btell me\b/gi) ?? []).length;

export function grade(item, a) {
  const miss = [];
  const made = (kind) => (a.create ?? []).filter((c) => c.kind === kind);
  const checks = (o) => (o.checks ?? []).length;
  if (made("space").length) miss.push("new space");
  for (const g of made("goal"))
    if (checks(g) < 2 || checks(g) > 5) miss.push(`goal, ${checks(g)} checks`);
  const asked = questionsIn(a.reply);
  if (asked > 1) miss.push(`${asked} questions`);
  if (item.thing && !new RegExp(item.thing, "i").test(String(a.thing)))
    miss.push(`thing: ${a.thing}`);
  if (item.state === false && a.nextState) miss.push(`moves: ${a.nextState}`);
  if (item.thing && item.state !== false && !a.nextState)
    miss.push("no next state");
  for (const [key, kind] of [
    ["projects", "project"],
    ["goals", "goal"],
    ["sessions", "session"],
  ])
    if (item[key] !== undefined && !fits(made(kind).length, item[key]))
      miss.push(`${key}: ${made(kind).length}, want ${item[key]}`);
  if (item.needs && !item.needs.some((k) => made(k).length))
    miss.push(`none of ${item.needs}`);
  if (item.reuses && !(a.reuse ?? []).length) miss.push("reuses nothing");
  if (item.waits && !made("session").some((s) => (s.waitsOn ?? []).length))
    miss.push("nothing waits");
  if (item.checks && !made("session").some(checks)) miss.push("no check");
  if (item.closes === false && a.closesGoal) miss.push("closes the goal");
  return miss;
}

function askModel(systemFile, request, cwd) {
  return new Promise((ok, fail) => {
    const p = spawn(
      "claude",
      [
        "-p",
        ...["--model", MODEL, "--system-prompt-file", systemFile],
        ...["--tools", "", "--setting-sources", "", "--strict-mcp-config"],
        ...["--no-session-persistence"],
      ],
      { cwd, stdio: ["pipe", "pipe", "pipe"] }
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", fail);
    p.on("close", (code) =>
      code === 0 ? ok(out) : fail(new Error((err || out).slice(0, 300)))
    );
    p.stdin.end(request);
  });
}

async function main() {
  const read = (f) => readFileSync(join(ROOT, f), "utf8");
  const { instructions } = JSON.parse(
    read("packages/api/src/routers/mcp/tools/mcp-tools.manifest.json")
  );
  const dir = mkdtempSync(join(tmpdir(), "first-contact-"));
  const systemFile = join(dir, "system.md");
  writeFileSync(
    systemFile,
    [
      "You are an agent connected to the person's Synap pod. This is all you have read about it.",
      `<instructions>\n${instructions}\n</instructions>`,
      `<skill name="system/synap/concepts">\n${read("skills/synap/concepts.md")}\n</skill>`,
      `<skill name="system/synap/from-intent">\n${read("skills/synap/from-intent.md")}\n</skill>`,
    ].join("\n\n")
  );
  const only = arg("--only")?.split(",");
  const sets = parse(readFileSync(join(HERE, "first-contact.yaml"), "utf8"));
  const runs = Number(arg("--runs") ?? 1);
  const items = Object.entries(sets)
    .flatMap(([set, list]) =>
      list.flatMap((item) => Array(runs).fill({ set, item }))
    )
    .filter(({ item }) => !only || only.includes(item.id));
  const results = [];
  const work = async () => {
    for (let next = items.shift(); next; next = items.shift()) {
      const { set, item } = next;
      const request = `${ASK}\n${POD}${item.pod ? `\n${item.pod}` : ""}\n\nRequest: ${item.prompt}`;
      const text = await askModel(systemFile, request, dir);
      let answer = null;
      let miss = ["no JSON"];
      try {
        answer = JSON.parse(
          text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)
        );
        miss = grade(item, answer);
      } catch {
        /* graded as a miss */
      }
      results.push({ set, id: item.id, prompt: item.prompt, miss, answer });
    }
  };
  try {
    await Promise.all([work(), work(), work(), work()]);
  } catch (e) {
    console.error(`NOT RUN: ${e.message}`);
    process.exit(2);
  }
  results.sort((a, b) => a.id.localeCompare(b.id));
  for (const r of results)
    console.log(
      `${r.miss.length ? "MISS" : "ok  "} ${r.id} ${r.prompt}${r.miss.length ? `  [${r.miss.join("; ")}]` : ""}`
    );
  const passed = (set) =>
    results.filter((r) => r.set === set && !r.miss.length).length;
  console.log(
    `${MODEL}, ${runs} run(s) each: ` +
      Object.entries(sets)
        .map(([set, list]) => `${set} ${passed(set)}/${list.length * runs}`)
        .join(", ")
  );
  if (arg("--json"))
    writeFileSync(arg("--json"), JSON.stringify(results, null, 1));
  if (only) return;
  process.exit(
    passed("prompts") >= BAR.prompts * runs &&
      passed("traps") >= BAR.traps * runs
      ? 0
      : 1
  );
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main();
