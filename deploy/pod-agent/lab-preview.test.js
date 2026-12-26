"use strict";

// `lab-preview` runs a pod-admin build on the UI lab.
// The order's image ends up as a docker argument and an .env value, so the
// payload is strict; a pod that is not a UI lab refuses before anything runs.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { commandErrorStatus } = require("./trust");
const {
  assertLabPod,
  isLabPodEnv,
  labPreviewArgs,
  validateLabPreviewPayload,
} = require("./lab-preview");

const DIGEST = "a".repeat(64);
const ok = (image) => ({ service: "pod-admin", image });

test("accepts a tag and a digest of the pod-admin-preview package, the released pod-admin package, and reset", () => {
  assert.deepEqual(
    validateLabPreviewPayload(
      ok("ghcr.io/synap-core/pod-admin-preview:pr-12-abc1234")
    ),
    { image: "ghcr.io/synap-core/pod-admin-preview:pr-12-abc1234" }
  );
  assert.deepEqual(
    validateLabPreviewPayload(
      ok(`ghcr.io/synap-core/pod-admin-preview@sha256:${DIGEST}`)
    ),
    { image: `ghcr.io/synap-core/pod-admin-preview@sha256:${DIGEST}` }
  );
  assert.deepEqual(
    validateLabPreviewPayload(ok("ghcr.io/synap-core/pod-admin:pr-12-abc1234")),
    {
      image: "ghcr.io/synap-core/pod-admin:pr-12-abc1234",
    }
  );
  assert.deepEqual(
    validateLabPreviewPayload(
      ok(`ghcr.io/synap-core/pod-admin@sha256:${DIGEST}`)
    ).image.length > 0,
    true
  );
  assert.deepEqual(
    validateLabPreviewPayload({ service: "pod-admin", reset: true }),
    { reset: true }
  );
  assert.deepEqual(labPreviewArgs({ service: "pod-admin", reset: true }), [
    "reset",
  ]);
  assert.deepEqual(labPreviewArgs(ok("ghcr.io/synap-core/pod-admin:x1")), [
    "preview",
    "ghcr.io/synap-core/pod-admin:x1",
  ]);
});

test("refuses every other image, service and shape with a 400", () => {
  const refused = [
    ok("ghcr.io/synap-core/backend:pr-1-abc"),
    ok("ghcr.io/synap-core/pod-admin"),
    ok("ghcr.io/synap-core/pod-admin:"),
    ok("ghcr.io/synap-core/pod-admin:latest x"),
    ok("ghcr.io/synap-core/pod-admin:tag\nSYNAP_LAB_POD=1"),
    ok("ghcr.io/synap-core/pod-admin:tag;rm -rf /"),
    ok("ghcr.io/synap-core/pod-admin:$(id)"),
    ok("evil.io/synap-core/pod-admin:tag"),
    ok("ghcr.io/synap-core/pod-admin-evil:tag"),
    ok("ghcr.io/synap-core/pod-admin-preview"),
    ok("ghcr.io/synap-core/pod-admin-preview-evil:tag"),
    ok("ghcr.io/synap-core/pod-admin-preview:t;id"),
    ok("ghcr.io/synap-core/pod-admin@sha256:abc"),
    ok(`ghcr.io/synap-core/pod-admin:t@sha256:${DIGEST}`),
    ok(`GHCR.io/synap-core/pod-admin:t`),
    ok(42),
    { service: "pod-admin" },
    {
      service: "pod-admin",
      image: "ghcr.io/synap-core/pod-admin:t",
      reset: true,
    },
    { service: "pod-admin", reset: "yes" },
    { service: "backend", image: "ghcr.io/synap-core/pod-admin:t" },
    { image: "ghcr.io/synap-core/pod-admin:t" },
    null,
  ];
  for (const payload of refused) {
    assert.throws(
      () => validateLabPreviewPayload(payload),
      (e) => commandErrorStatus(e) === 400,
      JSON.stringify(payload)
    );
  }
});

test("a slot and a trusted digest are validated and become flags", () => {
  const image = `ghcr.io/synap-core/pod-admin-preview@sha256:${DIGEST}`;
  const trustedDigest = `sha256:${DIGEST}`;
  assert.deepEqual(labPreviewArgs({ ...ok(image), slot: 2, trustedDigest }), [
    "preview",
    "--slot",
    "2",
    "--trusted-digest",
    trustedDigest,
    image,
  ]);
  assert.deepEqual(
    labPreviewArgs({ service: "pod-admin", reset: true, slot: 3 }),
    ["reset", "--slot", "3"]
  );
  const refused = [
    { ...ok(image), slot: 0 },
    { ...ok(image), slot: 4 },
    { ...ok(image), slot: "1" },
    { ...ok(image), slot: 1.5 },
    { ...ok(image), trustedDigest: "sha256:abc" },
    { ...ok(image), trustedDigest: `sha256:${"b".repeat(64)}` },
    { ...ok(image), trustedDigest: 1 },
    { service: "pod-admin", reset: true, trustedDigest },
  ];
  for (const payload of refused) {
    assert.throws(
      () => validateLabPreviewPayload(payload),
      (e) => commandErrorStatus(e) === 400,
      JSON.stringify(payload)
    );
  }
});

function deployDir(env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lab-preview-"));
  if (env !== null) fs.writeFileSync(path.join(dir, ".env"), env);
  return dir;
}

test("only SYNAP_LAB_POD=1 makes a lab pod; a missing .env, 0, true or a prefix is not one", () => {
  assert.equal(isLabPodEnv(deployDir("A=1\nSYNAP_LAB_POD=1\n")), true);
  assert.equal(isLabPodEnv(deployDir('SYNAP_LAB_POD="1"\n')), true);
  assert.equal(
    isLabPodEnv(deployDir("SYNAP_LAB_POD=1\nSYNAP_LAB_POD=0\n")),
    false,
    "the last assignment wins"
  );
  for (const env of [
    null,
    "",
    "SYNAP_LAB_POD=0\n",
    "SYNAP_LAB_POD=true\n",
    "SYNAP_LAB_POD=10\n",
    "# SYNAP_LAB_POD=1\n",
    "XSYNAP_LAB_POD=1\n",
  ]) {
    assert.equal(isLabPodEnv(deployDir(env)), false, JSON.stringify(env));
  }
});

test("a pod that is not the UI lab refuses with 403 NOT_A_LAB_POD", () => {
  assert.throws(
    () => assertLabPod(deployDir("DOMAIN=x\n")),
    (e) => e.code === "NOT_A_LAB_POD" && commandErrorStatus(e) === 403
  );
  assert.doesNotThrow(() => assertLabPod(deployDir("SYNAP_LAB_POD=1\n")));
});

test("server.js wires the command to lab-preview.sh behind both gates", () => {
  const src = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  assert.match(src, /"lab-preview": \{\s*script: "lab-preview\.sh"/);
  assert.match(
    src,
    /commandName === "lab-preview"[\s\S]{0,120}validateLabPreviewPayload\(payload\);\s*assertLabPod\(DEPLOY_DIR\)/
  );
});
