"use strict";

/**
 * `lab-preview`: run a pod-admin build on the UI lab before it is released.
 * The agent validates the order and hands it to deploy/lab-preview.sh (the
 * script `synap lab preview` runs); the pod must be a UI lab (SYNAP_LAB_POD=1).
 *
 *   {service: "pod-admin", image: "ghcr.io/synap-core/pod-admin-preview:<tag>"}  or @sha256:<64 hex>
 *   {service: "pod-admin", reset: true}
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

/** Throws INVALID_COMMAND_PAYLOAD; returns {reset:true} or {image}. */
function validateLabPreviewPayload(payload) {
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
  if (hasReset) {
    if (payload.reset !== true) throw bad("lab-preview reset must be true");
    return { reset: true };
  }
  if (
    typeof payload.image !== "string" ||
    !LAB_IMAGE_PATTERN.test(payload.image)
  ) {
    throw bad(
      "lab-preview image must be ghcr.io/synap-core/pod-admin-preview:<tag> or @sha256:<64 hex>"
    );
  }
  return { image: payload.image };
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
function labPreviewArgs(payload) {
  const v = validateLabPreviewPayload(payload);
  return v.reset ? ["reset"] : ["preview", v.image];
}

module.exports = {
  LAB_IMAGE_PATTERN,
  assertLabPod,
  isLabPodEnv,
  labPreviewArgs,
  validateLabPreviewPayload,
};
