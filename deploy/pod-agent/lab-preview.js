"use strict";

/**
 * `lab-preview`: run a pod-admin build on the UI lab before it is released.
 * The agent validates the order and hands it to deploy/lab-preview.sh (the
 * script `synap lab preview` runs); the pod must be a UI lab (SYNAP_LAB_POD=1).
 *
 *   {service: "pod-admin", image: "ghcr.io/synap-core/pod-admin-preview:<tag>"}  or @sha256:<64 hex>
 *   {service: "pod-admin", reset: true}
 *
 * `lab-preview-slot` takes the same payload plus `slot` (1, 2 or 3): one of the
 * lab's preview consoles instead of its own. It is its own command so an agent
 * from before slots refuses it (UNKNOWN_COMMAND) instead of dropping `slot`
 * and swapping the lab's own console. With an image, `trustedDigest`
 * (sha256:<64 hex>) says CI smoke-tested it, so the pod checks the digest and
 * skips its own smoke.
 */

const fs = require("fs");
const path = require("path");

const LAB_IMAGE_PATTERN =
  /^ghcr\.io\/synap-core\/pod-admin(?:-preview)?(?::[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}|@sha256:[0-9a-f]{64})$/;

function labError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

const LAB_PREVIEW_SLOTS = 3;
const LAB_PREVIEW_SLOT_COMMAND = "lab-preview-slot";
/** The commands this module validates: the lab's own console, and a slot. */
const LAB_PREVIEW_COMMANDS = new Set(["lab-preview", LAB_PREVIEW_SLOT_COMMAND]);
const DIGEST_PATTERN = /^sha256:[0-9a-f]{64}$/;

/**
 * Throws INVALID_COMMAND_PAYLOAD; returns {reset:true} or {image}, plus slot /
 * trustedDigest when given. `lab-preview-slot` needs a slot; `lab-preview`
 * takes none.
 */
function validateLabPreviewPayload(payload, commandName = "lab-preview") {
  const bad = (message) => labError("INVALID_COMMAND_PAYLOAD", message);
  if (!payload || typeof payload !== "object")
    throw bad("lab-preview needs a payload");
  if (payload.service !== "pod-admin") {
    throw bad('lab-preview service must be "pod-admin"');
  }
  const hasImage = payload.image !== undefined;
  const hasReset = payload.reset !== undefined;
  if (hasImage === hasReset)
    throw bad("lab-preview takes an image or reset, not both or neither");
  const { slot, trustedDigest } = payload;
  if (
    slot !== undefined &&
    !(Number.isInteger(slot) && slot >= 1 && slot <= LAB_PREVIEW_SLOTS)
  ) {
    throw bad(`lab-preview slot must be 1 to ${LAB_PREVIEW_SLOTS}`);
  }
  const wantsSlot = commandName === LAB_PREVIEW_SLOT_COMMAND;
  if (wantsSlot !== (slot !== undefined)) {
    throw bad(
      wantsSlot
        ? "lab-preview-slot needs a slot"
        : "lab-preview takes no slot: send lab-preview-slot"
    );
  }
  const slotted = slot === undefined ? {} : { slot };
  if (hasReset) {
    if (payload.reset !== true) throw bad("lab-preview reset must be true");
    if (trustedDigest !== undefined) {
      throw bad("lab-preview reset takes no trustedDigest");
    }
    return { reset: true, ...slotted };
  }
  if (
    typeof payload.image !== "string" ||
    !LAB_IMAGE_PATTERN.test(payload.image)
  ) {
    throw bad(
      "lab-preview image must be ghcr.io/synap-core/pod-admin-preview:<tag> or @sha256:<64 hex>"
    );
  }
  if (trustedDigest === undefined) return { image: payload.image, ...slotted };
  if (
    typeof trustedDigest !== "string" ||
    !DIGEST_PATTERN.test(trustedDigest) ||
    (payload.image.includes("@") &&
      !payload.image.endsWith(`@${trustedDigest}`))
  ) {
    throw bad("lab-preview trustedDigest must be the image's sha256:<64 hex>");
  }
  return { image: payload.image, ...slotted, trustedDigest };
}

/** True only for SYNAP_LAB_POD=1 in the deploy dir's .env (last assignment wins). */
function isLabPodEnv(deployDir, readFile = fs.readFileSync) {
  let text;
  try {
    text = readFile(path.join(deployDir, ".env"), "utf8");
  } catch {
    return false;
  }
  let value = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const match = /^\s*SYNAP_LAB_POD=(.*)$/.exec(raw);
    if (match) value = match[1].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return value === "1";
}

function assertLabPod(deployDir, readFile) {
  if (!isLabPodEnv(deployDir, readFile)) {
    throw labError(
      "NOT_A_LAB_POD",
      "lab-preview is refused: this pod is not a UI lab (SYNAP_LAB_POD=1 is not set)"
    );
  }
}

/** The argv deploy/lab-preview.sh takes for a validated payload. */
function labPreviewArgs(payload, commandName = "lab-preview") {
  const v = validateLabPreviewPayload(payload, commandName);
  const flags = v.slot ? ["--slot", String(v.slot)] : [];
  if (v.reset) return ["reset", ...flags];
  if (v.trustedDigest) flags.push("--trusted-digest", v.trustedDigest);
  return ["preview", ...flags, v.image];
}

module.exports = {
  LAB_IMAGE_PATTERN,
  LAB_PREVIEW_COMMANDS,
  LAB_PREVIEW_SLOT_COMMAND,
  assertLabPod,
  isLabPodEnv,
  labPreviewArgs,
  validateLabPreviewPayload,
};
