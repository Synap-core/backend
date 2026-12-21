#!/usr/bin/env python3
"""Build a pod release manifest (release.json) — update-door plan P1.

The manifest is THE input of `synap update --release <id>`: an immutable
description of one release. It is published as a GitHub Release asset
(.github/workflows/docker-publish.yml, job publish-release):

  releases/download/<id>/release.json            the release itself
  releases/download/<id>/synap-deploy-<id>.tar.gz  its deploy bundle
  releases/download/channel-<fast|stable>/release.json   the channel pointer

Format (schema 1) — validated by the ENGINE's own rules
(`synap` _ue_manifest_errors, run in CI via deploy/release/validate-manifest.sh):

  {
    "schema": 1,
    "id": "main-<sha7>" | "vX.Y.Z",          # = the GitHub release tag = what CP sends
    "channel": "fast" | "stable",
    "gitSha": "<40 hex>",                     # images report it as /status/release buildStamp
    "createdAt": "<iso8601>",
    "images": { "SYNAP_IMAGE_<X>": "<repo>[:tag]@sha256:<64 hex>", ... },
                                              # one entry per SYNAP_IMAGE_* the compose file
                                              # consumes — DERIVED from deploy/docker-compose.yml
    "imageSizes": { "<ref>": <registry bytes>, ... },   # optional (--with-sizes): compressed layer bytes of the
                                              # largest platform, so `synap update` knows the disk it needs
    "migrations": { "last": "<file>.sql", "count": <n> },
    "composeSha": "sha256:<64 hex>",          # deploy/docker-compose.yml of this release
    "envSchemaVersion": "sha256:<64 hex>",    # sorted keys of deploy/.env.example
    "minFrom": null | "<migration file>",     # a pod below this level must step through …
    "minFromRelease": null | "<release id>",  # … this release first (both DERIVED: --min-from auto)
    "bundle": { "asset": "synap-deploy-<id>.tar.gz", "sha256": "<64 hex>" } | null
  }

First-party digests come from the build jobs (--image KEY=ref@sha256:...).
Third-party images are resolved from the compose default tag to a digest at
release time unless given with --image — by deploy/release/resolve-images.sh,
the ONE resolver `synap update --from-source` uses too.

Usage:
  make-manifest.py --id main-abc1234 --channel fast --git-sha <sha> \
      --image SYNAP_IMAGE_BACKEND=ghcr.io/synap-core/backend@sha256:... \
      [--image KEY=REF ...] [--bundle path/to/synap-deploy-<id>.tar.gz] \
      [--min-from auto | --min-from <file>.sql --min-from-release <id>] [--repo-root .] > release.json

minFrom (default `auto`): derived by scripts/release-min-from.mjs from the
`-- synap:contract-of` markers of this tree — the newest migration of the
newest release that first shipped a marked EXPAND step. A pod below it rolls
back onto a contracted schema if this release's update fails (rollback swaps
images only), so the engine refuses it and names minFromRelease to take first.
An explicit floor must name its release too.
"""
import argparse
import datetime
import hashlib
import json
import os
import re
import subprocess
import sys

MIGRATION = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*\.sql$")
DIGEST = re.compile(r"^[a-z0-9][a-z0-9._/:-]*@sha256:[0-9a-f]{64}$")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def resolve_images(compose_path, given):
    """{SYNAP_IMAGE_X: pinned ref, or None for a first-party key not given} — deploy/release/resolve-images.sh."""
    run = subprocess.run(
        ["bash", os.path.join(os.path.dirname(os.path.abspath(__file__)), "resolve-images.sh"), compose_path]
        + [f"{k}={v}" for k, v in sorted(given.items())],
        capture_output=True, text=True,
    )
    if run.returncode != 0:
        sys.exit(run.stderr.strip() or f"resolve-images.sh exited {run.returncode}")
    out = {}
    for line in run.stdout.splitlines():
        key, _, ref = line.partition("=")
        out[key] = ref or None
    return out


def _raw(ref):
    run = subprocess.run(["docker", "buildx", "imagetools", "inspect", "--raw", ref], capture_output=True, text=True)
    return json.loads(run.stdout) if run.returncode == 0 and run.stdout.strip() else None


def registry_bytes(ref):
    """Compressed bytes (layers + config) of the largest linux platform of ref; None when the registry cannot say."""
    top = _raw(ref)
    if top is None:
        return None
    manifests = [top]
    if top.get("manifests"):
        name = ref.split("@")[0]
        if ":" in name.rsplit("/", 1)[-1]:
            name = name.rsplit(":", 1)[0]
        manifests = [
            _raw(f"{name}@{m['digest']}")
            for m in top["manifests"]
            if m.get("platform", {}).get("os") == "linux" and m.get("platform", {}).get("architecture") in ("amd64", "arm64")
        ]
    sizes = [sum(l.get("size", 0) for l in m.get("layers", [])) + m.get("config", {}).get("size", 0) for m in manifests if m]
    return max(sizes) if sizes and max(sizes) > 0 else None


def env_schema_version(example_path):
    keys = set()
    with open(example_path) as f:
        for line in f:
            m = re.match(r"^\s*#?\s*([A-Z][A-Z0-9_]*)=", line)
            if m:
                keys.add(m.group(1))
    return "sha256:" + hashlib.sha256("\n".join(sorted(keys)).encode()).hexdigest()


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--id", required=True)
    ap.add_argument("--channel", required=True, choices=["fast", "stable"])
    ap.add_argument("--git-sha", required=True)
    ap.add_argument("--image", action="append", default=[], help="KEY=REF@sha256:...")
    ap.add_argument("--with-sizes", action="store_true", help="record each image's registry bytes (imageSizes; needs docker buildx + registry access)")
    ap.add_argument("--bundle")
    ap.add_argument("--min-from", default="auto", help="auto (derived; the default) or <file>.sql")
    ap.add_argument("--min-from-release", help="the release a pod below an explicit --min-from takes first")
    ap.add_argument("--repo-root", default=".")
    a = ap.parse_args()

    root = a.repo_root
    compose_path = os.path.join(root, "deploy", "docker-compose.yml")
    given = {}
    for item in a.image:
        key, _, ref = item.partition("=")
        if not ref:
            sys.exit(f"--image {item!r}: expected KEY=REF")
        given[key] = ref

    images = resolve_images(compose_path, given)
    if not images:
        sys.exit("no SYNAP_IMAGE_* variables found in deploy/docker-compose.yml — refusing an empty contract")
    for key, ref in sorted(images.items()):
        if ref is None:
            sys.exit(f"{key} is a first-party image — pass --image {key}=<repo>@sha256:<digest>")
    for key, ref in images.items():
        if not DIGEST.match(ref):
            sys.exit(f"{key}={ref} is not pinned by digest")

    mig_dir = os.path.join(root, "packages", "database", "migrations")
    migrations = sorted(f for f in os.listdir(mig_dir) if f.endswith(".sql"))
    if not migrations:
        sys.exit(f"no migrations in {mig_dir}")

    if a.min_from == "auto":
        if a.min_from_release:
            sys.exit("--min-from-release goes with an explicit --min-from <file>.sql (auto derives both)")
        derive = subprocess.run(
            ["node", os.path.join(root, "scripts", "release-min-from.mjs"), "--repo", root, "--exclude", a.id],
            capture_output=True, text=True,
        )
        if derive.returncode != 0:
            sys.exit(derive.stderr.strip() or f"release-min-from.mjs exited {derive.returncode}")
        floor = json.loads(derive.stdout)
        min_from, min_from_release = floor["minFrom"], floor["minFromRelease"]
    else:
        if not MIGRATION.match(a.min_from):
            sys.exit(f"--min-from {a.min_from!r}: expected auto or a migration file name (<name>.sql)")
        if not a.min_from_release:
            sys.exit("--min-from <file>.sql needs --min-from-release <id>: the release a pod below it must take first")
        min_from, min_from_release = a.min_from, a.min_from_release

    bundle = None
    if a.bundle:
        bundle = {"asset": os.path.basename(a.bundle), "sha256": sha256_file(a.bundle)}

    image_sizes = {}
    if a.with_sizes:
        for ref in sorted(set(images.values())):
            size = registry_bytes(ref)
            if size:
                image_sizes[ref] = size

    manifest = {
        "schema": 1,
        "id": a.id,
        "channel": a.channel,
        "gitSha": a.git_sha,
        "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "images": images,
        **({"imageSizes": image_sizes} if image_sizes else {}),
        "migrations": {"last": migrations[-1], "count": len(migrations)},
        "composeSha": "sha256:" + sha256_file(compose_path),
        "envSchemaVersion": env_schema_version(os.path.join(root, "deploy", ".env.example")),
        "minFrom": min_from,
        "minFromRelease": min_from_release,
        "bundle": bundle,
    }
    json.dump(manifest, sys.stdout, indent=2)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
