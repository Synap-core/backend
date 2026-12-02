/**
 * Fixture tests for dev-repo-snapshot.mjs: the parsers and the stage inputs, with no network.
 * Run anywhere with node (no install): `node --test scripts/dev-repo-snapshot.test.mjs`.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  authorLogin,
  buildPr,
  checksFromDevbox,
  checksFromRollup,
  combineMainHealth,
  dependsOnFromBody,
  fingerprint,
  fixedByFromPrs,
  parseFixedByOverrides,
  inheritedFromMain,
  mainFailingNames,
  mainHealthFromBaselines,
  mainHealthFromGithub,
  mainHealthFromCiResult,
  mergeableFrom,
  mergedTodayFrom,
  podSessionFromBody,
  liveCompareOf,
  liveFromPublishRuns,
  mainNodeFromGithub,
  mainOfRepo,
  readLive,
  snapshotObservation,
  startOfDayMs,
} from "./dev-repo-snapshot.mjs";

const SID = "0f1e2d3c-4b5a-4968-8777-665544332211";
const R = "Synap-core/backend";

test("podSessionFromBody reads the Pod session line", () => {
  assert.equal(
    podSessionFromBody(`text\n\nPod session: ${SID.toUpperCase()}\n`),
    SID
  );
  assert.equal(podSessionFromBody("no line"), null);
  assert.equal(podSessionFromBody(`see the Pod session: ${SID} inline`), null);
});

test("dependsOnFromBody: the three phrasings, cross-repo, lists, urls, code, self", () => {
  assert.deepEqual(dependsOnFromBody("Depends on #363", R, 9), [
    { repo: R, number: 363 },
  ]);
  assert.deepEqual(
    dependsOnFromBody(
      "after Synap-core/browser#51, #52 and Synap-core/relay-app#7",
      R,
      9
    ),
    [
      { repo: "Synap-core/browser", number: 51 },
      { repo: R, number: 52 },
      { repo: "Synap-core/relay-app", number: 7 },
    ]
  );
  assert.deepEqual(
    dependsOnFromBody(
      "Stacked on https://github.com/Synap-core/app-bases/pull/108",
      R,
      9
    ),
    [{ repo: "Synap-core/app-bases", number: 108 }]
  );
  assert.deepEqual(dependsOnFromBody("depends on #9", R, 9), []);
  assert.deepEqual(
    dependsOnFromBody("```\ndepends on #1\n```\nand `after #2`", R, 9),
    []
  );
  assert.deepEqual(dependsOnFromBody("fixes #12, mentions #13", R, 9), []);
  assert.deepEqual(dependsOnFromBody(null, R, 9), []);
});

test("mergeableFrom", () => {
  assert.equal(mergeableFrom("CLEAN"), "clean");
  for (const s of ["BLOCKED", "BEHIND", "UNSTABLE", "DRAFT"])
    assert.equal(mergeableFrom(s), "blocked");
  assert.equal(mergeableFrom("DIRTY"), "dirty");
  assert.equal(mergeableFrom("UNKNOWN"), "unknown");
  assert.equal(mergeableFrom(undefined), "unknown");
});

test("authorLogin marks bots", () => {
  assert.equal(
    authorLogin({ login: "app/dependabot", is_bot: true }),
    "dependabot[bot]"
  );
  assert.equal(
    authorLogin({ login: "Antoinesrvt", is_bot: false }),
    "Antoinesrvt"
  );
  assert.equal(authorLogin(null), "unknown");
});

const run = (name, status, conclusion, extra = {}) => ({
  __typename: "CheckRun",
  name,
  status,
  conclusion,
  workflowName: "CI",
  ...extra,
});

test("checksFromRollup", () => {
  assert.deepEqual(checksFromRollup([]), { checks: "none", failing: [] });
  assert.equal(
    checksFromRollup([
      run("a", "COMPLETED", "SUCCESS"),
      run("b", "COMPLETED", "SKIPPED"),
    ]).checks,
    "green"
  );
  const red = checksFromRollup([
    run("a", "COMPLETED", "SUCCESS"),
    run("b", "COMPLETED", "FAILURE"),
    run("c", "IN_PROGRESS", null),
  ]);
  assert.deepEqual(red, { checks: "red", failing: ["b"] });
  assert.equal(
    checksFromRollup([
      run("a", "COMPLETED", "SUCCESS"),
      run("c", "IN_PROGRESS", null),
    ]).checks,
    "running"
  );
  assert.equal(checksFromRollup([run("a", "QUEUED", null)]).checks, "queued");
  assert.equal(
    checksFromRollup([
      { __typename: "StatusContext", context: "devbox-ci", state: "FAILURE" },
    ]).checks,
    "red"
  );
  // a superseded cancelled run does not turn the rerun red
  const rerun = [
    run("Full suite", "COMPLETED", "CANCELLED", {
      startedAt: "2026-10-27T19:00:00Z",
    }),
    run("Full suite", "COMPLETED", "SUCCESS", {
      startedAt: "2026-10-27T19:30:00Z",
    }),
  ];
  assert.equal(checksFromRollup(rerun).checks, "green");
});

test("inheritedFromMain needs every failing check red on main", () => {
  assert.equal(inheritedFromMain(["typecheck"], ["typecheck", "docs"]), true);
  assert.equal(inheritedFromMain(["typecheck", "e2e"], ["typecheck"]), false);
  assert.equal(inheritedFromMain([], ["typecheck"]), false);
  assert.equal(inheritedFromMain(["typecheck"], []), false);
});

const node = (oid, state, failing = [], extra = {}) => ({
  oid,
  state,
  failing,
  committedDate: `2026-10-27T${oid.length}:00:00Z`,
  ...extra,
});

test("mainHealthFromGithub: ok, red with redSince, pending head, no checks", () => {
  assert.equal(
    mainHealthFromGithub([node("c3", "SUCCESS"), node("c2", "FAILURE", ["x"])])
      .main.health,
    "ok"
  );
  const red = mainHealthFromGithub([
    node("c5", "PENDING"),
    node("c4", "FAILURE", ["typecheck"]),
    node("c3", "FAILURE", ["typecheck"], { prNumber: 348 }),
    node("c2", "SUCCESS"),
    node("c1", "FAILURE"),
  ]);
  assert.equal(red.main.health, "red");
  assert.equal(red.main.sha, "c5");
  assert.equal(red.main.redSince.sha, "c3");
  assert.equal(red.main.redSince.prNumber, 348);
  assert.deepEqual(red.mainFailing, ["typecheck"]);
  assert.match(red.main.reason, /typecheck/);
  const none = mainHealthFromGithub([node("c1", null), node("c0", null)]);
  assert.deepEqual(
    [none.main.health, none.main.source],
    ["unmeasured", "none"]
  );
  assert.equal(
    mainHealthFromGithub([node("c1", "PENDING")]).main.health,
    "unmeasured"
  );
});

const gate = (id, status, vs_main = null) => ({ id, status, vs_main });
const base = (name, done, sha, subject, gates) => ({
  name,
  status: gates.some((g) => g.status === "red") ? "red" : "green",
  done,
  repos: { browser: { sha, subject } },
  gates,
});

test("mainHealthFromBaselines: newest gate result, infra is not red, redSince walks back", () => {
  const recent = [
    base(
      "baseline-3",
      "2026-10-27T20:00:00Z",
      "ccc",
      "Merge pull request #53 from x",
      [gate("browser-tsc", "red"), gate("browser-full", "red")]
    ),
    base(
      "baseline-l-2",
      "2026-10-27T19:00:00Z",
      "bbb",
      "Merge pull request #52 from x",
      [gate("browser-tsc", "red")]
    ),
    base(
      "baseline-1",
      "2026-10-27T18:00:00Z",
      "aaa",
      "Merge pull request #51 from x",
      [gate("browser-tsc", "green")]
    ),
    {
      name: "lane-run",
      status: "red",
      done: "2026-10-27T20:30:00Z",
      repos: { browser: { sha: "zzz" } },
      gates: [gate("browser-tsc", "red")],
    },
  ];
  const r = mainHealthFromBaselines(recent, "browser");
  assert.equal(r.main.health, "red");
  assert.equal(r.main.source, "devbox-baseline");
  assert.equal(r.main.sha, "ccc");
  assert.deepEqual(r.main.redSince, {
    sha: "bbb",
    prNumber: 52,
    at: "2026-10-27T19:00:00Z",
  });
  const infra = mainHealthFromBaselines(
    [base("baseline-1", "t", "a", "", [gate("browser-tsc", "infra")])],
    "browser"
  );
  assert.equal(infra.main.health, "infra");
  assert.equal(mainHealthFromBaselines(recent, "relay-app"), null);
  assert.equal(mainHealthFromBaselines([], "browser"), null);
});

test("mainHealthFromCiResult", () => {
  assert.equal(
    mainHealthFromCiResult("GREEN blocking 7/7", "abc").health,
    "ok"
  );
  const red = mainHealthFromCiResult("RED blocking 2/3 · red: cp-test", "abc");
  assert.equal(red.health, "red");
  assert.match(red.reason, /cp-test/);
  assert.equal(mainHealthFromCiResult("garbage", "abc"), null);
});

const head = "a38bbc4c7717535bd6ee194770976971f605dac2";
const lane = (over) => ({
  name: "lane",
  repo: "browser",
  ref: "feat/x",
  status: "red",
  done: "2026-10-27T20:00:00Z",
  repos: { browser: { sha: "a38bbc4c7" } },
  gates: [],
  ...over,
});

test("checksFromDevbox: inherited vs own red, infra, queued, other head", () => {
  const own = checksFromDevbox(
    {
      recent: [
        lane({
          gates: [
            gate("browser-tsc", "red", "same-as-main b"),
            gate("browser-file", "red", "NEW 2 not on main: x"),
          ],
        }),
      ],
    },
    "browser",
    head
  );
  assert.equal(own.checks, "red");
  assert.equal(own.redInheritedFromMain, false);
  const inh = checksFromDevbox(
    {
      recent: [
        lane({
          gates: [
            gate("browser-tsc", "red", "same-as-main b"),
            gate("browser-file", "green"),
          ],
        }),
      ],
    },
    "browser",
    head
  );
  assert.equal(inh.redInheritedFromMain, true);
  assert.equal(
    checksFromDevbox(
      {
        recent: [
          lane({ status: "green", gates: [gate("browser-file", "green")] }),
        ],
      },
      "browser",
      head
    ).checks,
    "green"
  );
  const infra = checksFromDevbox(
    { recent: [lane({ gates: [gate("browser-tsc", "infra")] })] },
    "browser",
    head
  );
  assert.equal(infra.checks, "infra");
  assert.equal(
    checksFromDevbox(
      { recent: [lane({ gates: [gate("browser-file", "green")] })] },
      "browser",
      "ffffffffffff"
    ).checks,
    "none"
  );
  assert.equal(
    checksFromDevbox(
      {
        recent: [],
        queued: { heavy: [{ repo: "browser", ref: head }], light: [] },
      },
      "browser",
      head
    ).checks,
    "queued"
  );
  // a baseline never answers for a PR head
  assert.equal(
    checksFromDevbox(
      {
        recent: [
          lane({
            name: "baseline-1",
            status: "green",
            gates: [gate("browser-tsc", "green")],
          }),
        ],
      },
      "browser",
      head
    ).checks,
    "none"
  );
});

test("buildPr: GitHub checks first, devbox when none, inherited, session, dependsOn, autoMerge", () => {
  const raw = {
    number: 400,
    title: "t",
    url: "u",
    headRefOid: head,
    isDraft: false,
    author: { login: "a", is_bot: false },
    updatedAt: "x",
    mergeStateStatus: "CLEAN",
    autoMergeRequest: { mergeMethod: "MERGE" },
    body: `Pod session: ${SID}\n\nDepends on #363`,
    isCrossRepository: false,
    statusCheckRollup: [run("Release gate", "COMPLETED", "FAILURE")],
  };
  const pr = buildPr(raw, R, {
    mainFailing: ["Release gate"],
    devbox: () => assert.fail("not asked"),
  });
  assert.deepEqual(
    [
      pr.checks,
      pr.redInheritedFromMain,
      pr.mergeable,
      pr.autoMerge,
      pr.podSessionId,
    ],
    ["red", true, "clean", true, SID]
  );
  assert.deepEqual(pr.dependsOn, [{ repo: R, number: 363 }]);
  const fromDevbox = buildPr({ ...raw, statusCheckRollup: [] }, R, {
    mainFailing: [],
    devbox: () => ({ checks: "green" }),
  });
  assert.equal(fromDevbox.checks, "green");
  assert.equal("redInheritedFromMain" in fromDevbox, false);
  // A fork's PR (an outsider's) names no session, whatever its body says;
  // nor does one whose origin gh did not say.
  for (const isCrossRepository of [true, undefined]) {
    const fork = buildPr({ ...raw, isCrossRepository }, R, {
      mainFailing: [],
      devbox: () => assert.fail("not asked"),
    });
    assert.equal(fork.podSessionId, null);
  }
});

test("mergedTodayFrom and startOfDayMs", () => {
  const now = Date.parse("2026-10-27T21:40:00Z"); // 22:40 in Paris (CET, +1)
  const start = startOfDayMs(now, "Europe/Paris");
  assert.equal(new Date(start).toISOString(), "2026-10-26T23:00:00.000Z");
  const out = mergedTodayFrom(
    [
      { number: 1, mergedAt: "2026-10-26T22:59:00Z" },
      {
        number: 2,
        mergedAt: "2026-10-27T08:00:00Z",
        body: `Pod session: ${SID}`,
        isCrossRepository: false,
      },
      {
        number: 3,
        mergedAt: "2026-10-27T20:00:00Z",
        body: `Pod session: ${SID}`,
        isCrossRepository: true,
      },
    ],
    start
  );
  assert.deepEqual(
    out.map((p) => p.number),
    [3, 2]
  );
  assert.equal(out[1].podSessionId, SID);
  assert.equal(out[0].podSessionId, null); // a fork's merged PR
});

test("fingerprint ignores observedAt; observation shape", () => {
  const s = { repo: R, observedAt: "a", prs: [] };
  assert.equal(fingerprint(s), fingerprint({ ...s, observedAt: "b" }));
  assert.notEqual(fingerprint(s), fingerprint({ ...s, prs: [1] }));
  const o = snapshotObservation(s);
  assert.deepEqual(
    [o.type, o.subjectId, o.data.repo],
    ["dev.repo_snapshot", R, R]
  );
  // Pod-wide unless a space is named; a named space is stamped on the event.
  assert.equal("workspaceId" in o, false);
  const WS = "808939d1-86b3-4c52-a153-ae06ece2c54e";
  assert.equal(snapshotObservation(s, WS).workspaceId, WS);
});

test("mainFailingNames: a pending head does not hide a slow check that fails on main", () => {
  const ck = (name, kind) => ({ name, kind });
  const nodes = [
    {
      oid: "c3",
      state: "FAILURE",
      failing: ["docs"],
      checks: [ck("docs", "fail"), ck("Release gate", "run")],
    },
    {
      oid: "c2",
      state: "FAILURE",
      failing: ["Release gate"],
      checks: [ck("docs", "pass"), ck("Release gate", "fail")],
    },
  ];
  assert.deepEqual(mainFailingNames(nodes).sort(), ["Release gate", "docs"]);
  assert.deepEqual(mainHealthFromGithub(nodes).mainFailing.sort(), [
    "Release gate",
    "docs",
  ]);
  // main fixed the check since: the newest finished result wins
  const fixed = [
    {
      oid: "c3",
      state: "SUCCESS",
      failing: [],
      checks: [ck("Release gate", "pass")],
    },
    nodes[1],
  ];
  assert.deepEqual(mainFailingNames(fixed), []);
});

test("fixedBy: only a PR that says it fixes main, or the founder's mark; branch rides on the PR", () => {
  const open = [
    { number: 7, title: "feat: x", body: "unrelated" },
    { number: 9, title: "fix: typecheck", body: "Fixes main (the #348 break)" },
    { number: 8, title: "Fix main typecheck", body: "", isDraft: true },
    { number: 11, title: "fixes main", body: "" },
  ];
  assert.deepEqual(fixedByFromPrs(open, R), { repo: R, number: 9 });
  assert.equal(
    fixedByFromPrs(
      [{ number: 1, title: "fix mainstream", body: "`fixes main`" }],
      R
    ),
    null
  );
  assert.deepEqual(
    parseFixedByOverrides(
      "Synap-core/browser=Synap-core/backend#278; bad Synap-core/app-bases=Synap-core/backend#337"
    ),
    {
      "Synap-core/browser": { repo: R, number: 278 },
      "Synap-core/app-bases": { repo: R, number: 337 },
    }
  );
  const pr = buildPr(
    {
      number: 1,
      headRefOid: head,
      headRefName: "negctl/x",
      statusCheckRollup: [],
      mergeStateStatus: "CLEAN",
    },
    R,
    { mainFailing: [], devbox: () => ({ checks: "infra" }) }
  );
  assert.deepEqual([pr.branch, pr.checks], ["negctl/x", "infra"]);
});

test("readLive reads the control plane and IS /health: sha + behindBy, unknown -> null, unreachable throws", async () => {
  const CP = "Synap-core/control-plane-api";
  const IS = "Synap-core/intelligence-hub";
  const SHA = "0123456789abcdef0123456789abcdef01234567";
  const urls = [];
  const health = (buildSha) => async (url) => {
    urls.push(url);
    return { status: "healthy", buildSha };
  };
  const behind = async (repo, sha) =>
    sha === SHA ? { behindBy: 4, notLive: ["aaaaaaaaaaaa"] } : { behindBy: 99 };

  const live = await readLive(CP, {
    getJson: health(SHA.toUpperCase()),
    compareWithMain: behind,
  });
  assert.deepEqual(live, {
    kind: "site",
    sha: SHA,
    label: "control plane",
    behindBy: 4,
    notLive: ["aaaaaaaaaaaa"],
  });
  assert.equal(urls[0], "https://api.synap.live/health");

  for (const bad of ["unknown", "", "  ", "v1.2.3", "dev", undefined, 42]) {
    const l = await readLive(CP, {
      getJson: health(bad),
      compareWithMain: behind,
    });
    assert.equal(l.sha, null, `buildSha ${JSON.stringify(bad)}`);
    assert.equal(l.behindBy, null);
  }

  // IS: env-only URL; unset is "not configured" (null), never a guessed address
  delete process.env.SNAPSHOT_IS_HEALTH_URL;
  const before = urls.length;
  assert.equal(
    await readLive(IS, { getJson: health(SHA), compareWithMain: behind }),
    null
  );
  assert.equal(urls.length, before, "no request without a configured URL");
  process.env.SNAPSHOT_IS_HEALTH_URL = "http://hub.test/health/details";
  try {
    const is = await readLive(IS, {
      getJson: health(SHA),
      compareWithMain: behind,
    });
    assert.equal(is.kind, "site");
    assert.equal(is.sha, SHA);
    assert.equal(urls.at(-1), "http://hub.test/health/details");
    assert.equal(
      (
        await readLive(IS, {
          getJson: health("unknown"),
          compareWithMain: behind,
        })
      ).sha,
      null
    );
  } finally {
    delete process.env.SNAPSHOT_IS_HEALTH_URL;
  }

  // the pod's own health goes through the same hex check
  const pod = await readLive("Synap-core/backend", {
    getJson: health("unknown"),
    compareWithMain: behind,
  });
  assert.deepEqual(pod, {
    kind: "pod",
    sha: null,
    label: "pod antoinesrvt",
    behindBy: null,
  });

  await assert.rejects(
    readLive(CP, {
      getJson: async () => {
        throw new Error("HTTP 502");
      },
      compareWithMain: behind,
    }),
    /502/
  );
});

test("liveCompareOf: notLive only when the compare listed EVERY commit the live build lacks", () => {
  const sha = (n) => n.toString(16).padStart(40, "A");
  // complete: every commit listed, kept as lowercase 12-character prefixes
  assert.deepEqual(liveCompareOf(2, [sha(1), sha(2)]), {
    behindBy: 2,
    notLive: [
      sha(1).slice(0, 12).toLowerCase(),
      sha(2).slice(0, 12).toLowerCase(),
    ],
  });
  // up to date: an empty list is a complete list (nothing missing)
  assert.deepEqual(liveCompareOf(0, []), { behindBy: 0, notLive: [] });
  // cut short (GitHub listed fewer than ahead_by): no list, never a partial one
  assert.deepEqual(liveCompareOf(3, [sha(1), sha(2)]), { behindBy: 3 });
  // past the schema's bound (300): no list
  const many = Array.from({ length: 301 }, (_, i) => sha(i + 1));
  assert.deepEqual(liveCompareOf(301, many), { behindBy: 301 });
  // unreadable count: unknown, not zero
  assert.deepEqual(liveCompareOf(Number.NaN, []), { behindBy: null });
  assert.deepEqual(liveCompareOf(null, []), { behindBy: null });
});

// ── main health and live, from recorded payloads (Lane P1, pod session 03e785a1, 2 Dec 2026) ──────────────────────
// Trimmed from GitHub's GraphQL history of Synap-core/app-bases and Synap-core/relay-app main, read 2 Dec 2026 15:10
// UTC with the producer's HISTORY_QUERY fields. `synap/devbox` is ONE status per commit that every devbox job on that
// sha overwrites: "baseline-light: …" is main's baseline, "lane-a1-ab: …" a lane's app-file.
const DEVBOX_DESC = "synap/devbox";
const checkRun = (name, conclusion, completedAt) => ({
  __typename: "CheckRun",
  name,
  status: "COMPLETED",
  conclusion,
  completedAt,
});
const devboxStatus = (state, description, createdAt) => ({
  __typename: "StatusContext",
  context: DEVBOX_DESC,
  state,
  description,
  createdAt,
});
const ghNode = (oid, committedDate, contexts, prNumber) => ({
  oid,
  committedDate,
  associatedPullRequests: { nodes: prNumber ? [{ number: prNumber }] : [] },
  statusCheckRollup: contexts.length
    ? {
        // GitHub's own rollup state counts the devbox's status
        state: contexts.some(
          (c) => c.conclusion === "FAILURE" || c.state === "FAILURE"
        )
          ? "FAILURE"
          : "SUCCESS",
        contexts: { nodes: contexts },
      }
    : null,
});
const PUB = "Publish to the CP registry + npm";
const AB = {
  // head on 2 Dec: publish green, the baseline red (app-tsc-*)
  "346fbb513": ghNode(
    "346fbb5131055b4b611cf88dcfdc0d910c00e480",
    "2026-12-01T16:33:13Z",
    [
      checkRun(PUB, "SUCCESS", "2026-12-01T16:43:03Z"),
      devboxStatus(
        "FAILURE",
        "baseline-light: red · app-tsc browser-tsc relay-tsc",
        "2026-12-02T14:38:15Z"
      ),
    ]
  ),
  e1abf738d: ghNode(
    "e1abf738d0000000000000000000000000000000",
    "2026-12-01T16:33:05Z",
    []
  ),
  "523d4e4c8": ghNode(
    "523d4e4c80000000000000000000000000000000",
    "2026-12-01T00:44:10Z",
    [
      checkRun(PUB, "FAILURE", "2026-12-01T00:51:26Z"),
      devboxStatus(
        "FAILURE",
        "baseline-light: red · app-tsc browser-tsc relay-tsc",
        "2026-12-01T16:11:01Z"
      ),
    ],
    203
  ),
  "5802b4596": ghNode(
    "5802b45969b61eccf2cc182b4fb818e895fc5b82",
    "2026-11-30T22:30:28Z",
    [
      checkRun(PUB, "SUCCESS", "2026-11-30T22:42:52Z"),
      devboxStatus(
        "FAILURE",
        "baseline-light: red · app-tsc browser-tsc relay-tsc",
        "2026-12-01T01:36:04Z"
      ),
    ]
  ),
  // a lane's app-file is the only status on this main commit
  a4998095c: ghNode(
    "a4998095c0000000000000000000000000000000",
    "2026-11-30T22:06:03Z",
    [
      devboxStatus(
        "FAILURE",
        "lane-a1-ab: red · app-file",
        "2026-11-30T22:08:38Z"
      ),
    ]
  ),
  "69c8cf126": ghNode(
    "69c8cf1260000000000000000000000000000000",
    "2026-11-30T16:39:07Z",
    [
      checkRun(PUB, "SUCCESS", "2026-11-30T16:56:51Z"),
      devboxStatus(
        "FAILURE",
        "lane-a1-ab-main: red · app-file",
        "2026-11-30T22:19:17Z"
      ),
    ]
  ),
  "8fee76d46": ghNode(
    "8fee76d46427c9b43bfe5275e3d9801508802398",
    "2026-11-30T14:18:20Z",
    [
      checkRun(PUB, "SUCCESS", "2026-11-30T16:23:39Z"),
      devboxStatus(
        "FAILURE",
        "baseline-light: red · app-tsc browser-tsc relay-tsc",
        "2026-11-30T17:10:30Z"
      ),
    ]
  ),
};
const abNodes = (...keys) => keys.map((k) => mainNodeFromGithub(AB[k]));

test("main's GitHub read leaves out the devbox's status: a lane's job is never main's health", () => {
  // a lane's red is the only check of a4998095c: no GitHub check is left
  const lane = mainNodeFromGithub(AB.a4998095c);
  assert.deepEqual([lane.state, lane.failing], [null, []]);
  // 69c8cf126: the publish passed; the lane's red app-file does not make the commit red
  const pub = mainNodeFromGithub(AB["69c8cf126"]);
  assert.deepEqual([pub.state, pub.failing], ["SUCCESS", []]);
  // the head of 2 Dec: GitHub's checks (the publish) are green
  const head = mainHealthFromGithub(
    abNodes("346fbb513", "e1abf738d", "523d4e4c8", "5802b4596")
  );
  assert.deepEqual(
    [head.main.health, head.main.source, head.mainFailing],
    ["ok", "github-checks", []]
  );
  // relay-app be8dd2448 on 2 Dec: a lane's green is its only status; it does not make main "ok"
  const relay = mainHealthFromGithub([
    mainNodeFromGithub(
      ghNode(
        "be8dd244820799c6809d607ba9c37cb17ccf0052",
        "2026-11-30T20:04:22Z",
        [
          devboxStatus(
            "SUCCESS",
            "cron-tz-relay: green · relay-tsc relay-file",
            "2026-11-30T20:25:52Z"
          ),
        ]
      )
    ),
  ]);
  assert.deepEqual(
    [relay.main.health, relay.main.source],
    ["unmeasured", "none"]
  );
});

test("redSince is when the red verdict landed, never a commit date; unknown past what was read", () => {
  // 1 Dec 01:00: the publish of #203 (523d4e4c8, committed 00:44:10) failed at 00:51:26
  const red = mainHealthFromGithub(
    abNodes("523d4e4c8", "5802b4596", "a4998095c")
  );
  assert.equal(red.main.health, "red");
  assert.deepEqual(red.main.redSince, {
    sha: "523d4e4c80000000000000000000000000000000",
    prNumber: 203,
    at: "2026-12-01T00:51:26Z",
  });
  assert.deepEqual(red.mainFailing, [PUB]);
  // the run's EARLIEST red verdict: an older commit's check can finish after a newer one's
  const n = (oid, state, redAt) => ({
    oid,
    state,
    failing: ["x"],
    ...(redAt ? { redAt } : {}),
  });
  const run2 = mainHealthFromGithub([
    n("c3", "FAILURE", "2026-12-01T10:00:00Z"),
    n("c2", "FAILURE", "2026-12-01T11:00:00Z"),
    n("c1", "SUCCESS"),
  ]);
  assert.deepEqual(run2.main.redSince, {
    sha: "c2",
    at: "2026-12-01T10:00:00Z",
  });
  // no green in what was read: the red began before it, the start is unknown
  const noGreen = mainHealthFromGithub([
    n("c3", "FAILURE", "2026-12-01T10:00:00Z"),
    n("c2", "FAILURE", "2026-12-01T09:00:00Z"),
  ]);
  assert.equal(noGreen.main.health, "red");
  assert.equal(noGreen.main.redSince, null);
  // no failing check says when: the sha is kept, `at` is absent (never the commit date)
  const noTime = mainHealthFromGithub([
    {
      oid: "c2",
      state: "FAILURE",
      failing: ["x"],
      committedDate: "2026-12-01T08:00:00Z",
    },
    n("c1", "SUCCESS"),
  ]);
  assert.deepEqual(noTime.main.redSince, { sha: "c2" });
});

// devbox-status.py --json `recent`, trimmed: app-bases (synap-app) baselines of 1-2 Dec, all red on 346fbb513
const abBase = (name, done, gates) => ({
  name,
  status: gates.some((g) => g.status === "red") ? "red" : "green",
  done,
  repos: {
    "synap-app": {
      sha: "346fbb513",
      subject: "revert: the #203 whiteboard cell",
    },
  },
  gates,
});
const AB_RECENT = [
  abBase("baseline-light", "2026-12-02T14:38:15Z", [
    gate("app-tsc-web", "red"),
    gate("browser-tsc", "red"),
    gate("app-arch", "green"),
  ]),
  abBase("baseline-346fbb5-b586ebc-be8dd24-ff4524f", "2026-12-01T22:05:17Z", [
    gate("app-tsc-web", "red"),
    gate("app-arch", "green"),
  ]),
  // a lane's app-file on the same main sha: never a baseline
  {
    name: "lane-a1-ab-main",
    status: "green",
    done: "2026-12-02T15:00:00Z",
    repos: { "synap-app": { sha: "346fbb513" } },
    gates: [gate("app-tsc-web", "green")],
  },
];

test("mainHealthFromBaselines: since = the earliest red baseline of the run; unknown when no green before it", () => {
  const ab = mainHealthFromBaselines(AB_RECENT, "synap-app");
  assert.deepEqual(
    [ab.main.health, ab.main.source, ab.main.reason],
    ["red", "devbox-baseline", "app-tsc-web red on the devbox baseline"]
  );
  // every baseline read is red on this sha: when it turned red is older than the window, so unknown
  assert.equal(ab.main.redSince, null);
  // two baselines red on bbb (19:30, then a light one at 19:10): main turned red at the first, 19:10
  const b = (name, done, sha, gates) => ({
    ...base(
      name,
      done,
      sha,
      `Merge pull request #${sha === "bbb" ? 52 : 51} from x`,
      gates
    ),
  });
  const r = mainHealthFromBaselines(
    [
      b("baseline-2", "2026-10-27T19:30:00Z", "bbb", [
        gate("browser-tsc", "red"),
      ]),
      b("baseline-l-2", "2026-10-27T19:10:00Z", "bbb", [
        gate("browser-tsc", "red"),
      ]),
      // a gate that did not run says nothing: the walk goes on past it
      b("baseline-1b", "2026-10-27T18:30:00Z", "aab", [
        gate("browser-tsc", "infra"),
      ]),
      b("baseline-1", "2026-10-27T18:00:00Z", "aaa", [
        gate("browser-tsc", "green"),
      ]),
    ],
    "browser"
  );
  assert.deepEqual(r.main.redSince, {
    sha: "bbb",
    prNumber: 52,
    at: "2026-10-27T19:10:00Z",
  });
});

test("combineMainHealth: a private repo's main is red when its GitHub checks OR its devbox baseline is red", () => {
  // app-bases on 2 Dec, through the real seams: the publish green on GitHub, the baseline red on the devbox
  const github = mainHealthFromGithub(
    abNodes("346fbb513", "e1abf738d", "523d4e4c8", "5802b4596")
  ).main;
  const devbox = mainHealthFromBaselines(AB_RECENT, "synap-app").main;
  const ab = combineMainHealth(github, devbox);
  assert.deepEqual(
    [ab.sha, ab.health, ab.source, ab.redSince],
    ["346fbb5131055b4b611cf88dcfdc0d910c00e480", "red", "devbox-baseline", null]
  );
  assert.match(ab.reason, /app-tsc-web red on the devbox baseline/);
  // relay-app: a lane's green was the only GitHub status, the baseline has relay-tsc red
  const relayGithub = mainHealthFromGithub([
    mainNodeFromGithub(
      ghNode(
        "be8dd244820799c6809d607ba9c37cb17ccf0052",
        "2026-11-30T20:04:22Z",
        [
          devboxStatus(
            "SUCCESS",
            "cron-tz-relay: green · relay-tsc",
            "2026-11-30T20:25:52Z"
          ),
        ]
      )
    ),
  ]).main;
  const relayDevbox = {
    sha: "be8dd244",
    health: "red",
    source: "devbox-baseline",
    redSince: null,
    reason: "relay-tsc red on the devbox baseline",
  };
  assert.equal(combineMainHealth(relayGithub, relayDevbox).health, "red");
  // both red: the one that started first; an unknown start makes the whole start unknown
  const gh1 = {
    sha: "h",
    health: "red",
    source: "github-checks",
    redSince: { sha: "g", at: "2026-12-01T00:51:26Z" },
    reason: `failing: ${PUB}`,
  };
  const dv1 = {
    sha: "m",
    health: "red",
    source: "devbox-baseline",
    redSince: { sha: "d", at: "2026-11-30T17:10:30Z" },
    reason: "app-tsc red on the devbox baseline",
  };
  const both = combineMainHealth(gh1, dv1);
  assert.deepEqual(
    [both.source, both.redSince, both.sha],
    ["devbox-baseline", dv1.redSince, "h"]
  );
  assert.equal(
    both.reason,
    `failing: ${PUB}; app-tsc red on the devbox baseline`
  );
  assert.equal(
    combineMainHealth(gh1, { ...dv1, redSince: null }).redSince,
    null
  );
  // the devbox did not run (infra) under a green GitHub: not "ok"
  const okGh = {
    sha: "h",
    health: "ok",
    source: "github-checks",
    redSince: null,
    reason: null,
  };
  assert.equal(
    combineMainHealth(okGh, {
      ...dv1,
      health: "infra",
      redSince: null,
      reason: "app-tsc did not run (infra)",
    }).health,
    "infra"
  );
  assert.equal(
    combineMainHealth(okGh, {
      ...dv1,
      health: "ok",
      redSince: null,
      reason: null,
    }).health,
    "ok"
  );
  assert.equal(combineMainHealth(okGh, null), okGh);
});

// GET repos/Synap-core/app-bases/actions/workflows/publish-official-templates.yml/runs?branch=main&status=success, trimmed
const PUBLISH_RUNS = {
  workflow_runs: [
    {
      head_sha: "346fbb5131055b4b611cf88dcfdc0d910c00e480",
      head_branch: "main",
      event: "push",
      conclusion: "success",
    },
    {
      head_sha: "5802b45969b61eccf2cc182b4fb818e895fc5b82",
      head_branch: "main",
      event: "schedule",
      conclusion: "success",
    },
  ],
};

test("app-bases live is the newest green catalog publish on main, never the ghcr image", async () => {
  const asked = [];
  const live = await readLive("Synap-core/app-bases", {
    ghJson: async (args) => {
      asked.push(args.join(" "));
      return PUBLISH_RUNS;
    },
    compareWithMain: async (_repo, sha) => ({
      behindBy: sha.startsWith("346fbb") ? 0 : 99,
      notLive: [],
    }),
  });
  assert.deepEqual(live, {
    kind: "npm",
    sha: "346fbb5131055b4b611cf88dcfdc0d910c00e480",
    label: "catalog publish",
    behindBy: 0,
    notLive: [],
  });
  assert.equal(asked.length, 1);
  assert.match(
    asked[0],
    /actions\/workflows\/publish-official-templates\.yml\/runs\?branch=main&status=success/
  );
  assert.doesNotMatch(asked[0], /packages\/container/);
  // a run of another branch, a pull request's run, a failed run: each alone is never live; nothing left = unknown
  for (const only of [
    { head_branch: "feat/x", event: "push", conclusion: "success" },
    { head_branch: "main", event: "pull_request", conclusion: "success" },
    { head_branch: "main", event: "push", conclusion: "failure" },
  ]) {
    const none = await liveFromPublishRuns(
      "Synap-core/app-bases",
      { workflow_runs: [{ head_sha: "a".repeat(40), ...only }] },
      async () => assert.fail("no compare without a sha")
    );
    assert.deepEqual(
      none,
      { kind: "npm", sha: null, label: "catalog publish", behindBy: null },
      JSON.stringify(only)
    );
  }
});

test("mainOfRepo: the devbox speaks for a private repo's main; a public repo keeps its GitHub CI", () => {
  // the GitHub read of app-bases on 2 Dec (publish green) and its devbox baseline (app-tsc-web red)
  const github = mainHealthFromGithub(
    abNodes("346fbb513", "e1abf738d", "523d4e4c8", "5802b4596")
  ).main;
  const devboxMain = mainHealthFromBaselines(AB_RECENT, "synap-app").main;
  const at = (isPrivate, extra = {}) =>
    mainOfRepo(github, {
      dir: "synap-app",
      isPrivate,
      devboxMain,
      devboxError: null,
      ...extra,
    });
  // private: the red baseline makes main red, whatever GitHub's publish says
  assert.deepEqual(
    [at(true).health, at(true).source],
    ["red", "devbox-baseline"]
  );
  // public: main is its GitHub CI; a devbox baseline does not change it
  assert.equal(at(false), github);
  // private, the devbox unreadable or holding no main record: unmeasured, never the publish's "ok"
  const unread = at(true, { devboxMain: null, devboxError: "timeout" });
  assert.deepEqual(
    [unread.health, unread.reason],
    ["unmeasured", "devbox status unreadable: timeout"]
  );
  assert.equal(at(true, { devboxMain: null }).health, "unmeasured");
  // no devbox directory for the repo (control-plane): GitHub alone
  assert.equal(
    mainOfRepo(github, {
      dir: undefined,
      isPrivate: true,
      devboxMain,
      devboxError: null,
    }),
    github
  );
  // no GitHub check at all (a lane's status was the only one): the devbox alone, public or private
  const none = mainHealthFromGithub([mainNodeFromGithub(AB.a4998095c)]).main;
  assert.equal(
    mainOfRepo(none, {
      dir: "synap-app",
      isPrivate: false,
      devboxMain,
      devboxError: null,
    }),
    devboxMain
  );
  const noneUnread = mainOfRepo(none, {
    dir: "synap-app",
    isPrivate: false,
    devboxMain: null,
    devboxError: "timeout",
  });
  assert.deepEqual(
    [noneUnread.health, noneUnread.source, noneUnread.reason],
    ["unmeasured", "none", "devbox status unreadable: timeout"]
  );
});
