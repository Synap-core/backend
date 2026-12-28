/**
 * U3 setting + U4 outcome — the pure pieces and the one file read.
 * What each block would catch is named on it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildPodUpdatesStatus,
  DEFAULT_POD_UPDATE_SETTINGS,
  HOST_AUTO_UPDATE_ENUMS,
  parseHostAutoUpdate,
  parseUpdateSettingsPatch,
  projectUpdateOutcome,
  readHostAutoUpdate,
  readLastUpdate,
  reconcileHostUpdateSetting,
  renderHostUpdateSetting,
  resolvePodUpdateSettings,
  writeHostUpdateSetting,
  type HostSettingFs,
} from "./index.js";

const ENGINE_RECORD = {
  ts: "2026-10-04T12:00:00Z",
  kind: "pod.update",
  status: "rolled_back",
  from: "v1.4.0",
  to: "v1.5.0",
  reason: "backend migration failed",
  dbRestored: true,
  backup: "/opt/synap/backups/pre-update-20261004.dump",
  pod: "perso.synap.live",
};

describe("U3 default — auto-update is ON (founder decision)", () => {
  // Catches: a default flipped to off/manual, or `undefined` read as false.
  it("a pod that never chose resolves to auto:true, stable, not explicit", () => {
    expect(resolvePodUpdateSettings(undefined)).toEqual({
      auto: true,
      channel: "stable",
      explicit: false,
    });
    expect(DEFAULT_POD_UPDATE_SETTINGS.auto).toBe(true);
  });

  it("a stored owner choice wins, and is marked explicit", () => {
    expect(resolvePodUpdateSettings({ auto: false, channel: "fast" })).toEqual({
      auto: false,
      channel: "fast",
      explicit: true,
    });
  });

  // Catches: a lab reported (to pod admin and the CP) as stable.
  it("a lab that never chose resolves to fast, not explicit", () => {
    expect(resolvePodUpdateSettings(undefined, { lab: true })).toEqual({
      auto: true,
      channel: "fast",
      explicit: false,
    });
  });

  // Catches: the lab default overriding what the owner chose.
  it("a lab whose owner chose stable stays stable", () => {
    expect(
      resolvePodUpdateSettings({ channel: "stable" }, { lab: true })
    ).toEqual({ auto: true, channel: "stable", explicit: true });
  });

  // Catches: fast becoming the default of a client pod.
  it("a non-lab that never chose stays stable", () => {
    expect(resolvePodUpdateSettings(undefined, { lab: false }).channel).toBe(
      "stable"
    );
  });

  // Catches: a string "false" from a hand-edited row silently becoming truthy.
  it("malformed stored fields fall back per field", () => {
    expect(
      resolvePodUpdateSettings({ auto: "false", channel: "beta" })
    ).toEqual({
      auto: true,
      channel: "stable",
      explicit: false,
    });
  });
});

describe("settings PUT body", () => {
  it("accepts a partial patch", () => {
    expect(parseUpdateSettingsPatch({ auto: false })).toEqual({ auto: false });
    expect(parseUpdateSettingsPatch({ channel: "fast" })).toEqual({
      channel: "fast",
    });
  });
  it("refuses empty, unknown keys and wrong types", () => {
    expect(parseUpdateSettingsPatch({})).toBeNull();
    expect(parseUpdateSettingsPatch({ auto: "yes" })).toBeNull();
    expect(parseUpdateSettingsPatch({ auto: true, pinned: "v1" })).toBeNull();
    expect(parseUpdateSettingsPatch(null)).toBeNull();
  });
});

describe("U4 outcome projection — metadata only", () => {
  // Catches: the host backup PATH or anything unlisted leaking to the public status.
  it("keeps exactly the metadata fields", () => {
    const o = projectUpdateOutcome(ENGINE_RECORD)!;
    expect(Object.keys(o).sort()).toEqual(
      ["at", "dbRestored", "from", "reason", "status", "to", "updateId"].sort()
    );
    expect(JSON.stringify(o)).not.toContain("/opt/synap/backups");
    expect(o.status).toBe("rolled_back");
    expect(o.dbRestored).toBe(true);
  });

  // Catches: an id that changes between reads (⇒ the CP emails every poll).
  it("derives a STABLE update id from the record when it carries none", () => {
    const a = projectUpdateOutcome(ENGINE_RECORD)!.updateId;
    const b = projectUpdateOutcome({ ...ENGINE_RECORD })!.updateId;
    const other = projectUpdateOutcome({
      ...ENGINE_RECORD,
      ts: "2026-10-05T00:00:00Z",
    })!.updateId;
    expect(a).toBe(b);
    expect(a).not.toBe(other);
    expect(
      projectUpdateOutcome({ ...ENGINE_RECORD, id: "upd-1" })!.updateId
    ).toBe("upd-1");
  });
});

describe("readLastUpdate — absent and failed are different facts", () => {
  it("ENOENT ⇒ absent", async () => {
    const r = await readLastUpdate("/x", async () => {
      throw Object.assign(new Error("nope"), { code: "ENOENT" });
    });
    expect(r).toEqual({ read: "absent" });
  });
  // Catches: `catch { return absent }` — a broken mount reading as "never updated".
  it("EACCES ⇒ failed, not absent", async () => {
    const r = await readLastUpdate("/x", async () => {
      throw Object.assign(new Error("denied"), { code: "EACCES" });
    });
    expect(r.read).toBe("failed");
  });
  it("garbage ⇒ failed", async () => {
    expect((await readLastUpdate("/x", async () => "{not json")).read).toBe(
      "failed"
    );
    expect((await readLastUpdate("/x", async () => "{}")).read).toBe("failed");
  });
  it("a record ⇒ ok with the projected outcome", async () => {
    const r = await readLastUpdate("/x", async () =>
      JSON.stringify(ENGINE_RECORD)
    );
    expect(r.read).toBe("ok");
  });
});

describe("buildPodUpdatesStatus — the section the CP reads", () => {
  // Catches: a failed settings read folded into the default (auto:true) —
  // the CP would then push to a pod whose owner turned updates off.
  it("a failed settings read is null + failed, never the default", async () => {
    const s = await buildPodUpdatesStatus({
      readSettingsRaw: async () => {
        throw new Error("db down");
      },
      readLastUpdate: async () => ({ read: "absent" }),
      readHostAutoUpdate: async () => ({ read: "absent" }),
    });
    expect(s.settings).toBeNull();
    expect(s.settingsRead).toBe("failed");
  });

  // Catches: a caller (the status the CP reads, the reconcile) losing the lab
  // default. The marker is read at call time, through the real status.
  it("a lab with no setting reports fast (SYNAP_LAB_POD=1)", async () => {
    const before = process.env.SYNAP_LAB_POD;
    process.env.SYNAP_LAB_POD = "1";
    try {
      const s = await buildPodUpdatesStatus({
        readSettingsRaw: async () => undefined,
        readLastUpdate: async () => ({ read: "absent" }),
        readHostAutoUpdate: async () => ({ read: "absent" }),
      });
      expect(s.settings).toEqual({
        auto: true,
        channel: "fast",
        explicit: false,
      });
    } finally {
      if (before === undefined) delete process.env.SYNAP_LAB_POD;
      else process.env.SYNAP_LAB_POD = before;
    }
  });

  // Catches: pod admin showing "Set for you because this is a lab" to a person
  // who chose a channel, or a lab pod not telling pod admin it is a lab.
  it("says whether this is a lab and whether the channel was chosen", async () => {
    const before = process.env.SYNAP_LAB_POD;
    const status = (raw: unknown) =>
      buildPodUpdatesStatus({
        readSettingsRaw: async () => raw,
        readLastUpdate: async () => ({ read: "absent" }),
        readHostAutoUpdate: async () => ({ read: "absent" }),
      });
    try {
      process.env.SYNAP_LAB_POD = "1";
      const dflt = await status(undefined);
      expect([dflt.lab, dflt.channelSource]).toEqual([true, "default"]);
      // Only `auto` was chosen: the channel is still the default.
      const autoOnly = await status({ auto: false });
      expect(autoOnly.channelSource).toBe("default");
      const chosen = await status({ channel: "stable" });
      expect([chosen.lab, chosen.channelSource]).toEqual([true, "chosen"]);
      delete process.env.SYNAP_LAB_POD;
      const plain = await status({ channel: "fast" });
      expect([plain.lab, plain.channelSource]).toEqual([false, "chosen"]);
    } finally {
      if (before === undefined) delete process.env.SYNAP_LAB_POD;
      else process.env.SYNAP_LAB_POD = before;
    }
  });

  it("a healthy pod reports its setting and outcome", async () => {
    const s = await buildPodUpdatesStatus({
      readSettingsRaw: async () => ({
        auto: false,
        channel: "stable",
        updatedAt: "x",
      }),
      readLastUpdate: async () => ({
        read: "ok",
        outcome: projectUpdateOutcome(ENGINE_RECORD)!,
      }),
      readHostAutoUpdate: async () => ({ read: "absent" }),
    });
    expect(s.settings).toEqual({
      auto: false,
      channel: "stable",
      explicit: true,
    });
    expect(s.settingsRead).toBe("ok");
    expect(s.lastUpdate.read).toBe("ok");
  });
});

// ── The setting on the host (founder, 11 Dec 2026, options A+C) ─────────────

/** An in-memory folder: what the writer leaves on "disk", and every call. */
function memFs(initial: Record<string, string> = {}) {
  const files = new Map(Object.entries(initial));
  const calls: string[] = [];
  const fs: HostSettingFs & { failWrite?: boolean; failRead?: string } = {
    read: async (p) => {
      calls.push(`read ${p}`);
      if (fs.failRead)
        throw Object.assign(new Error("x"), { code: fs.failRead });
      const v = files.get(p);
      if (v === undefined)
        throw Object.assign(new Error("nope"), { code: "ENOENT" });
      return v;
    },
    write: async (p, text) => {
      calls.push(`write ${p}`);
      if (fs.failWrite) throw Object.assign(new Error("ro"), { code: "EROFS" });
      files.set(p, text);
    },
    rename: async (from, to) => {
      calls.push(`rename ${from} ${to}`);
      files.set(to, files.get(from)!);
      files.delete(from);
    },
    unlink: async (p) => {
      calls.push(`unlink ${p}`);
      files.delete(p);
    },
  };
  return { fs, files, calls };
}
const DIR = "/x/state/update-setting";
const FILE = `${DIR}/updates.json`;
const NOW = new Date("2026-12-11T10:00:00.000Z");

describe("the host setting file — the contract the host's root reader validates", () => {
  // Catches: a key added or renamed on one side only (the host's jq check
  // refuses anything else, and the host would then abort every nightly run).
  it("has exactly version, auto, channel, explicit, updatedAt", () => {
    const f = renderHostUpdateSetting(
      { auto: false, channel: "fast", explicit: true },
      NOW
    );
    expect(Object.keys(f).sort()).toEqual(
      ["auto", "channel", "explicit", "updatedAt", "version"].sort()
    );
    expect(f).toEqual({
      version: 1,
      auto: false,
      channel: "fast",
      explicit: true,
      updatedAt: "2026-12-11T10:00:00.000Z",
    });
  });

  // Catches: an untouched pod's default (auto:true) written as an owner's
  // choice — the host would then turn a client pod's timer on.
  it("a pod that never chose is written explicit:false", async () => {
    const { fs, files } = memFs();
    await reconcileHostUpdateSetting({
      readSettingsRaw: async () => undefined,
      dir: DIR,
      fs,
      now: NOW,
    });
    expect(JSON.parse(files.get(FILE)!)).toEqual({
      version: 1,
      auto: true,
      channel: "stable",
      explicit: false,
      updatedAt: NOW.toISOString(),
    });
  });

  // Catches: a write in place (the root reader could see half a file).
  it("is written to a temp file in the same folder, then renamed", async () => {
    const { fs, files, calls } = memFs();
    await writeHostUpdateSetting(
      { auto: true, channel: "stable", explicit: true },
      { dir: DIR, fs, now: NOW }
    );
    expect(calls[0]).toMatch(
      /^write \/x\/state\/update-setting\/\.updates\.json\..+\.tmp$/
    );
    expect(calls[1]).toMatch(
      /^rename .+\.tmp \/x\/state\/update-setting\/updates\.json$/
    );
    expect([...files.keys()]).toEqual([FILE]);
  });

  it("a failed write throws and leaves no temp file", async () => {
    const { fs, files } = memFs();
    fs.failWrite = true;
    await expect(
      writeHostUpdateSetting(
        { auto: true, channel: "stable", explicit: true },
        { dir: DIR, fs }
      )
    ).rejects.toThrow();
    expect(files.size).toBe(0);
  });
});

describe("reconcileHostUpdateSetting — the self-heal of a missed write", () => {
  const stored = { auto: false, channel: "fast", updatedAt: "y" };

  // Catches: a reconcile that rewrites every 10 min (churn on the host) …
  it("writes nothing when the file already says what the DB says", async () => {
    const { fs, calls } = memFs({
      [FILE]: JSON.stringify({
        version: 1,
        auto: false,
        channel: "fast",
        explicit: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const r = await reconcileHostUpdateSetting({
      readSettingsRaw: async () => stored,
      dir: DIR,
      fs,
    });
    expect(r).toBe("unchanged");
    expect(calls.filter((c) => !c.startsWith("read"))).toEqual([]);
  });

  // … and one that never repairs a file that drifted.
  it("rewrites a file that differs from the DB", async () => {
    const { fs, files } = memFs({
      [FILE]: JSON.stringify({
        version: 1,
        auto: true,
        channel: "fast",
        explicit: true,
        updatedAt: "2026-01-01T00:00:00.000Z",
      }),
    });
    const r = await reconcileHostUpdateSetting({
      readSettingsRaw: async () => stored,
      dir: DIR,
      fs,
      now: NOW,
    });
    expect(r).toBe("written");
    expect(JSON.parse(files.get(FILE)!)).toMatchObject({
      auto: false,
      channel: "fast",
      explicit: true,
    });
  });

  it("writes a missing or unreadable file", async () => {
    for (const failRead of [undefined, "EACCES"]) {
      const { fs, calls } = memFs();
      fs.failRead = failRead;
      expect(
        await reconcileHostUpdateSetting({
          readSettingsRaw: async () => stored,
          dir: DIR,
          fs,
        })
      ).toBe("written");
      expect(calls.some((c) => c.startsWith("rename"))).toBe(true);
    }
  });

  // Catches: a failed DB read written to the host as the default.
  it("a failed DB read throws and writes nothing", async () => {
    const { fs, calls } = memFs();
    await expect(
      reconcileHostUpdateSetting({
        readSettingsRaw: async () => {
          throw new Error("db down");
        },
        dir: DIR,
        fs,
      })
    ).rejects.toThrow("db down");
    expect(calls).toEqual([]);
  });
});

const HOST_STATUS = {
  version: 1,
  checkedAt: "2026-12-11T10:02:00Z",
  timer: "disabled",
  effective: {
    auto: true,
    channel: "fast",
    window: "03:00-05:00",
    pinned: false,
  },
  source: {
    auto: "pod",
    channel: "pod",
    window: "default",
    pinned: "default",
  },
  operator: "absent",
  pod: { read: "ok", auto: true, channel: "fast", explicit: true },
};

describe("readHostAutoUpdate — absent and unreadable are different facts", () => {
  it("ENOENT ⇒ absent (no heal tick wrote it yet)", async () => {
    expect(
      await readHostAutoUpdate("/x", async () => {
        throw Object.assign(new Error("nope"), { code: "ENOENT" });
      })
    ).toEqual({ read: "absent" });
  });
  // Catches: `catch { return absent }` — a broken mount reading as "nothing to show".
  it("EACCES ⇒ unreadable, never absent", async () => {
    expect(
      await readHostAutoUpdate("/x", async () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      })
    ).toEqual({ read: "unreadable", detail: "EACCES" });
  });
  it("not JSON, or not a version-1 status ⇒ unreadable", async () => {
    expect((await readHostAutoUpdate("/x", async () => "{")).read).toBe(
      "unreadable"
    );
    expect(
      (
        await readHostAutoUpdate("/x", async () =>
          JSON.stringify({ ...HOST_STATUS, timer: "rebooting" })
        )
      ).read
    ).toBe("unreadable");
    expect(
      (
        await readHostAutoUpdate("/x", async () =>
          JSON.stringify({ ...HOST_STATUS, version: 2 })
        )
      ).read
    ).toBe("unreadable");
  });
  it("a status ⇒ ok, with where each value came from", async () => {
    const r = await readHostAutoUpdate("/x", async () =>
      JSON.stringify(HOST_STATUS)
    );
    expect(r).toEqual({ read: "ok", ...HOST_STATUS, version: undefined });
  });
  it("buildPodUpdatesStatus carries it as `host`; a throwing read is unreadable", async () => {
    const ok = await buildPodUpdatesStatus({
      readSettingsRaw: async () => undefined,
      readLastUpdate: async () => ({ read: "absent" }),
      readHostAutoUpdate: () =>
        readHostAutoUpdate("/x", async () => JSON.stringify(HOST_STATUS)),
    });
    expect(ok.host.read).toBe("ok");
    const failed = await buildPodUpdatesStatus({
      readSettingsRaw: async () => undefined,
      readLastUpdate: async () => ({ read: "absent" }),
      readHostAutoUpdate: async () => {
        throw new Error("boom");
      },
    });
    expect(failed.host).toEqual({ read: "unreadable", detail: "read failed" });
  });
});

describe("state/auto-update.json — the shell writer and this reader agree", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const root = join(here, "..", "..", "..", "..");
  const synap = readFileSync(join(root, "synap"), "utf-8");
  /** The body of one shell function of `synap`, up to its closing brace. */
  const fnBody = (name: string): string => {
    const start = synap.indexOf(`\n${name}() {`);
    expect(start, `${name} not found in synap`).toBeGreaterThan(-1);
    const end = synap.indexOf("\n}\n", start);
    return synap.slice(start, end);
  };
  const sorted = (xs: Iterable<string>) => [...new Set(xs)].sort();
  const all = (body: string, re: RegExp) =>
    [...body.matchAll(re)].map((m) => m[1] as string);

  // Catches: either side adding (or dropping) a value the other does not
  // know. A shell value the reader lacks makes the whole status "unreadable";
  // a reader value the shell never writes is a dead branch on the page.
  it("each enum equals the values the shell can write", () => {
    const timerBody = fnBody("_ue_update_timer_state");
    const passThrough = /^\s*([a-z|-]+)\) echo "\$st"/m.exec(timerBody);
    expect(passThrough).not.toBeNull();
    expect(
      sorted([
        ...all(timerBody, /echo ([a-z-]+)/g),
        ...(passThrough?.[1] ?? "").split("|"),
      ])
    ).toEqual(sorted(HOST_AUTO_UPDATE_ENUMS.timer));

    const resolver = fnBody("_ue_policy_effective");
    expect(
      sorted(all(resolver, /UEP_(?:AUTO|CHANNEL|WINDOW|PINNED)_SRC=([a-z]+)/g))
    ).toEqual(sorted(HOST_AUTO_UPDATE_ENUMS.decidedBy));

    const reads = fnBody("_ue_pod_setting_read") + resolver;
    expect(sorted(all(reads, /UEP_(?:POD|OPERATOR)=([a-z]+)/g))).toEqual(
      sorted(HOST_AUTO_UPDATE_ENUMS.fileRead)
    );

    const writer = fnBody("_ue_auto_update_status_write");
    const ch =
      /case "\$UEP_CHANNEL" in ([a-z|]+)\) ch="\$UEP_CHANNEL" ;; \*\) ch=([a-z]+) ;;/.exec(
        writer
      );
    expect(ch).not.toBeNull();
    expect(sorted([...(ch?.[1] ?? "").split("|"), ch?.[2] ?? ""])).toEqual(
      sorted(HOST_AUTO_UPDATE_ENUMS.effectiveChannel)
    );
  });

  // The same fixture is pinned on the shell side: deploy/__tests__/
  // prune-heal.test.sh compares what heal writes (checkedAt aside) with it.
  // Catches: a writer shape this parser refuses (the page would read
  // "unreadable" on every host).
  it("every status the shell writes (fixture) parses, value for value", () => {
    const fixture = JSON.parse(
      readFileSync(
        join(
          root,
          "deploy",
          "__tests__",
          "fixtures",
          "auto-update-status.json"
        ),
        "utf-8"
      )
    ) as Record<string, Record<string, unknown>>;
    const entries = Object.entries(fixture);
    // The fixture spans every pod read and every source of auto.
    expect(
      sorted(entries.map(([, s]) => (s.pod as { read: string }).read))
    ).toEqual(sorted(HOST_AUTO_UPDATE_ENUMS.fileRead));
    expect(
      sorted(entries.map(([, s]) => (s.source as { auto: string }).auto))
    ).toEqual(["default", "operator", "pod"]);
    for (const [name, status] of entries) {
      const checkedAt = "2026-12-14T10:00:00Z";
      const { version, ...rest } = status;
      expect(version, name).toBe(1);
      expect(parseHostAutoUpdate({ ...status, checkedAt }), name).toEqual({
        ...rest,
        checkedAt,
      });
    }
  });
});
