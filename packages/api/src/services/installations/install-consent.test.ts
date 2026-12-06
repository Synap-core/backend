/**
 * `installConsentFor`: what pod admin's consent step lists, read from the
 * computer blocks (decision 8023c577). Run on the screen recorder's fixture
 * (the contract's first user) and on mutations of it, each asked with what
 * it must show or refuse.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { definitionDigestOf, installConsentFor } from "./install-consent.js";

const here = dirname(fileURLToPath(import.meta.url));
const RECORDER = JSON.parse(
  readFileSync(
    resolve(
      here,
      "../../../../types/src/capability-manifest/__fixtures__/screen-recorder.computer.json"
    ),
    "utf8"
  )
) as Record<string, any>;
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

describe("installConsentFor — the screen recorder", () => {
  const consent = installConsentFor("screen-recorder", RECORDER);

  it("reads the blocks with no problem", () => {
    expect(consent.problem).toBeNull();
  });

  it("lists what it downloads on macOS, where from, and that it is pinned", () => {
    expect(consent.systems).toEqual([
      {
        os: "darwin",
        steps: [
          {
            kind: "download",
            what: "archive",
            from: "example.com/SynapRecorder.zip",
            sizeMb: null,
            pinned: true,
          },
        ],
      },
    ]);
  });

  it("names the folder setting it may read and write", () => {
    expect(consent.folders).toEqual([
      { path: "{setting:storage}", settingKey: "storage", access: "rw" },
    ]);
    expect(consent.devices).toEqual(["screen"]);
  });

  it("names the login item by its DERIVED name, on the systems it declares", () => {
    expect(consent.loginItem).toEqual({
      name: "live.synap.tool.screen-recorder",
      systems: ["darwin"],
      restart: "on-failure",
    });
  });

  it("lists the post-install steps per system, with the help link", () => {
    expect(consent.postInstall).toEqual([
      {
        os: "darwin",
        steps: RECORDER.postInstall.darwin.steps,
        url: "https://synap.live/help/screen-recording",
      },
    ]);
  });
});

describe("installConsentFor — other shapes", () => {
  it("a package step says its manager and name; an uninstall step says it removes", () => {
    const m = clone(RECORDER);
    m.install.darwin.steps = [
      { kind: "brew", package: "ffmpeg" },
      { kind: "brew", package: "old-ffmpeg", action: "uninstall" },
    ];
    const c = installConsentFor("screen-recorder", m);
    expect(c.systems[0]!.steps).toEqual([
      { kind: "package", manager: "brew", name: "ffmpeg", removes: false },
      { kind: "package", manager: "brew", name: "old-ffmpeg", removes: true },
    ]);
  });

  it("a fixed folder has no setting key; a read-only one says r", () => {
    const m = clone(RECORDER);
    m.permissions.filesystem = [{ path: "{home}/Movies", access: "r" }];
    const c = installConsentFor("screen-recorder", m);
    expect(c.folders).toEqual([
      { path: "{home}/Movies", settingKey: null, access: "r" },
    ]);
  });

  it("no login item block: none, never a guessed one", () => {
    const m = clone(RECORDER);
    delete m.loginItem;
    expect(installConsentFor("screen-recorder", m).loginItem).toBeNull();
  });

  // Rules out: a broken block read as "nothing to consent to".
  it("a block that fails the contract is a problem, with nothing listed", () => {
    const m = clone(RECORDER);
    m.loginItem.darwin.name = "com.apple.evil";
    const c = installConsentFor("screen-recorder", m);
    expect(c.problem).toMatch(/login item/i);
    expect(c.systems).toEqual([]);
    expect(c.loginItem).toBeNull();
  });

  it("no blocks at all: nothing, and no problem", () => {
    expect(installConsentFor("x", null)).toMatchObject({
      problem: null,
      systems: [],
      loginItem: null,
    });
  });
});

describe("definitionDigestOf — which definition a card was read from", () => {
  it("the same blocks in another key order read the same; a change reads otherwise", () => {
    const reordered = Object.fromEntries(Object.entries(RECORDER).reverse());
    expect(definitionDigestOf(reordered)).toBe(definitionDigestOf(RECORDER));
    const m = clone(RECORDER);
    m.loginItem.darwin.restart = "always";
    expect(definitionDigestOf(m)).not.toBe(definitionDigestOf(RECORDER));
    expect(definitionDigestOf(RECORDER)).toMatch(/^[0-9a-f]{64}$/);
  });
});
