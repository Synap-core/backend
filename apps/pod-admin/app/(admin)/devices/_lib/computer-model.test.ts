import { describe, expect, it } from "vitest";
import { AGENT_CONNECT_COMMAND } from "@synap-core/types/agents";
import { NEVER_SEEN_LABEL } from "@synap-core/types/computers";
import { catalogProblems, createT } from "@synap-core/types/i18n";
import { en, fr } from "./copy";
import { AGENT_ADD_REFUSALS } from "@synap-core/types/host-jobs";
import * as computersTypes from "@synap-core/types/computers";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as model from "./computer-model";
import {
  ADD_POLL_MS,
  ADD_POLL_WINDOW_MS,
  CLI_DIST_TAG,
  RECONNECT_COMMAND,
  SETUP_COMMAND,
  activityLine,
  addMenuItems,
  addRefusalWords,
  addWaitingLine,
  addableTemplates,
  agentAddState,
  computersRefetchMs,
  agentsPhrase,
  belongsToChangeNeedsConfirm,
  belongsToChoices,
  belongsToMark,
  leaveAgentsConfirm,
  seedsRevokedLine,
  computerCounts,
  computerFilterOf,
  computerNextMove,
  setupCommandFor,
  startAgentsCard,
  computerMatches,
  computerSummary,
  expiredLine,
  expiredReconnectLine,
  keyLifetimeLine,
  keyStatus,
  keysOnComputer,
  ownerWords,
  platformLabel,
  revokeImpact,
  revokeLine,
  rosterLine,
  scriptsOwnerWords,
  takesChoice,
  takesChoices,
  takesInput,
  takesLine,
  takesSavedLine,
  validKeyTtl,
  type ComputerKeyLike,
  type ComputerKeyState,
  type ComputerLike,
} from "./computer-model";

const NOW = Date.parse("2026-10-13T12:00:00Z");
const DAY = 86_400_000;

const key = (
  state: ComputerKeyState,
  expiresAt: Date | null = null,
  id = `k-${state}`
): ComputerKeyLike => ({ id, state, expiresAt });

function computer(over: Partial<ComputerLike> = {}): ComputerLike {
  return {
    id: "c1",
    name: "devbox",
    hostname: "devbox.local",
    platform: "linux",
    createdAt: new Date(NOW - 30 * DAY),
    lastSeenAt: new Date(NOW - 60_000),
    key: key("active", new Date(NOW + 60 * DAY)),
    keyTtlDays: null,
    effectiveKeyTtlDays: 90,
    minKeyTtlDays: 7,
    maxKeyTtlDays: 365,
    accessName: "AI — read & propose",
    agents: [],
    ...over,
  };
}

const agent = (id: string, k: ComputerKeyLike | null) => ({
  id,
  agentType: "claude-code",
  name: id,
  displayName: `${id} on devbox`,
  lastSeenAt: null,
  key: k,
});

describe("keyStatus", () => {
  it("reads each state as the console's pill", () => {
    expect(keyStatus(key("active"), NOW)).toEqual({
      kind: "healthy",
      label: "Works",
      quiet: true,
      time: null,
    });
    expect(keyStatus(key("expiring", new Date(NOW + 2.5 * DAY)), NOW)).toEqual({
      kind: "stale",
      label: "Expires in 3 days",
    });
    expect(keyStatus(key("expiring", new Date(NOW + 1000)), NOW).label).toBe(
      "Expires in 1 day"
    );
    expect(keyStatus(key("expired"), NOW)).toEqual({
      kind: "down",
      label: "Expired",
    });
    expect(keyStatus(key("revoked"), NOW)).toEqual({
      kind: "unknown",
      label: "Revoked",
    });
    expect(keyStatus(null, NOW).label).toBe("No key");
  });

  it("withDetail: an active key adds the shared rule's detail; other states do not", () => {
    const wide = { withDetail: true };
    expect(
      keyStatus(key("active", new Date(NOW + 11.5 * DAY)), NOW, wide)
    ).toEqual({
      kind: "healthy",
      label: "Works",
      quiet: true,
      time: "12 days left",
    });
    expect(keyStatus(key("active"), NOW, wide).time).toBe("No expiry");
    expect(keyStatus(key("expired"), NOW, wide).label).toBe("Expired");
  });
});

describe("the list's filters", () => {
  const list = [
    computer({ key: key("active") }),
    computer({ key: key("expiring") }),
    computer({ key: key("expired") }),
    computer({ key: key("expired") }),
    computer({ key: key("revoked") }),
    computer({ key: null }),
  ];

  it("counts each state; a computer with no key counts under All only", () => {
    expect(computerCounts(list)).toEqual({
      all: 6,
      active: 1,
      expiring: 1,
      expired: 2,
      revoked: 1,
    });
    expect(list.filter((c) => computerMatches("all", c))).toHaveLength(6);
    expect(list.filter((c) => computerMatches("expired", c))).toHaveLength(2);
  });

  it("reads ?status=, falling back to All", () => {
    expect(computerFilterOf("expiring")).toBe("expiring");
    expect(computerFilterOf("nonsense")).toBe("all");
    expect(computerFilterOf(null)).toBe("all");
  });

  it("calls out expired keys only (an expiring key renews on its own)", () => {
    expect(expiredLine([computer({ key: key("expiring") })])).toBeNull();
    expect(expiredLine(list)).toBe("2 computers' keys have expired");
    expect(expiredLine([computer({ key: key("expired") })])).toBe(
      "One computer's key has expired"
    );
  });

  it("the callout's body speaks of one computer or of several", () => {
    expect(expiredReconnectLine(1)).toMatch(
      /^Its agents .* on that computer:$/
    );
    expect(expiredReconnectLine(2)).toMatch(
      /^Their agents .* on each of those computers:$/
    );
  });

  it("rolls the roster up in one line", () => {
    expect(
      rosterLine([
        computer({ agents: [agent("a", null), agent("b", null)] }),
        computer(),
      ])
    ).toBe("2 agents on 2 computers");
    expect(rosterLine([computer({ agents: [agent("a", null)] })])).toBe(
      "1 agent on 1 computer"
    );
  });
});

describe("words", () => {
  it("agentsPhrase", () => {
    expect(agentsPhrase(0)).toBe("No agents");
    expect(agentsPhrase(1)).toBe("Runs 1 agent");
    expect(agentsPhrase(3)).toBe("Runs 3 agents");
  });

  it("platformLabel names the OS a person knows", () => {
    expect(platformLabel("darwin")).toBe("macOS");
    expect(platformLabel("linux")).toBe("Linux");
    expect(platformLabel("win32")).toBe("Windows");
    expect(platformLabel("freebsd")).toBe("Freebsd");
    expect(platformLabel(null)).toBeNull();
    expect(platformLabel("  ")).toBeNull();
  });

  it("ownerWords: 'you' on your own page and for your own computer", () => {
    expect(ownerWords(computer(), "me")).toBe("you");
    expect(
      ownerWords(computer({ owner: { id: "me", name: "Antoine" } }), "me")
    ).toBe("you");
    expect(
      ownerWords(computer({ owner: { id: "m2", name: "Marie" } }), "me")
    ).toBe("Marie");
    expect(ownerWords(computer({ owner: null }), "me")).toBeNull();
  });

  it("computerSummary says what runs on it, for whom, and when it was seen", () => {
    const rel = () => "4m ago";
    expect(
      computerSummary(
        computer({
          owner: { id: "m2", name: "Marie" },
          agents: [agent("a", null), agent("b", null)],
        }),
        "me",
        rel
      )
    ).toBe("Runs 2 agents for Marie. Seen 4m ago.");
    expect(computerSummary(computer({ lastSeenAt: null }), "me", rel)).toBe(
      `No agents run on it; it belongs to you. ${NEVER_SEEN_LABEL}.`
    );
  });

  it("scriptsOwnerWords: the scripts are the computer owner's, never the viewer's", () => {
    expect(scriptsOwnerWords(computer(), "me")).toEqual({
      whose: "your",
      approves: "you approve",
    });
    expect(
      scriptsOwnerWords(computer({ owner: { id: "m2", name: "Marie" } }), "me")
    ).toEqual({ whose: "Marie's", approves: "Marie approves" });
    expect(scriptsOwnerWords(computer({ owner: null }), "me")).toEqual({
      whose: "its owner's",
      approves: "its owner approves",
    });
  });

  it("keyLifetimeLine says whose lifetime it is", () => {
    expect(keyLifetimeLine(computer())).toBe("90 days (pod default)");
    expect(
      keyLifetimeLine(computer({ keyTtlDays: 30, effectiveKeyTtlDays: 30 }))
    ).toBe("30 days (this computer)");
    expect(
      keyLifetimeLine(computer({ keyTtlDays: 1, effectiveKeyTtlDays: 1 }))
    ).toBe("1 day (this computer)");
  });

  it("validKeyTtl holds the pod's bounds and whole days", () => {
    const c = computer();
    expect(validKeyTtl(7, c)).toBe(true);
    expect(validKeyTtl(365, c)).toBe(true);
    expect(validKeyTtl(6, c)).toBe(false);
    expect(validKeyTtl(366, c)).toBe(false);
    expect(validKeyTtl(30.5, c)).toBe(false);
  });

  it("the reconnect line is the connect command's own CLI", () => {
    expect(RECONNECT_COMMAND).toBe(
      AGENT_CONNECT_COMMAND.replace(/ init$/, " pods reconnect")
    );
    expect(RECONNECT_COMMAND).toMatch(/ pods reconnect$/);
  });
});

describe("activityLine", () => {
  const ev = (data: unknown, eventType = "users.update.completed") => ({
    eventType,
    userId: "u",
    data,
  });
  const humanize = (t: string) => `H(${t})`;

  it("says what was done to the computer", () => {
    expect(
      activityLine(
        ev({ kind: "machine_rename", to: "Build box" }),
        humanize,
        "your"
      )
    ).toBe("Renamed to “Build box”");
    expect(
      activityLine(
        ev({ kind: "machine_key_ttl", keyTtlDays: 30 }),
        humanize,
        "your"
      )
    ).toBe("Key lifetime set to 30 days");
    expect(
      activityLine(
        ev({ kind: "machine_key_ttl", keyTtlDays: null }),
        humanize,
        "your"
      )
    ).toBe("Key lifetime back to the pod default");
    expect(
      activityLine(
        ev({ kind: "machine_revoke", revokedKeys: 1 }),
        humanize,
        "your"
      )
    ).toBe("Revoked — 1 key stopped working");
  });

  it("falls back to the event type, humanized", () => {
    expect(
      activityLine(ev(null, "api_keys.revoke.completed"), humanize, "your")
    ).toBe("H(api_keys revoke)");
  });

  it("says whose scripts it runs: its owner's, in the reader's words", () => {
    expect(
      activityLine(
        ev({ kind: "machine_runs_scripts", enabled: true }),
        humanize,
        "Marie's"
      )
    ).toBe("Set to run Marie's scripts");
    expect(
      activityLine(
        ev({ kind: "machine_runs_scripts", enabled: false }),
        humanize,
        "your"
      )
    ).toBe("Stopped running your scripts");
    expect(
      activityLine(
        ev({ kind: "machine_hosts_services", enabled: true }),
        humanize,
        "your"
      )
    ).toBe("Set to install from the pod");
    expect(
      activityLine(
        ev({ kind: "machine_hosts_services", enabled: false }),
        humanize,
        "your"
      )
    ).toBe("Stopped installing from the pod");
  });
});

describe("keys and the revoke's impact", () => {
  const c = computer({
    key: key("expiring", null, "own"),
    agents: [
      agent("live", key("active", null, "k1")),
      agent("old", key("revoked", null, "k2")),
      agent("keyless", null),
    ],
  });

  it("lists the computer's key first, then each agent that holds one", () => {
    expect(
      keysOnComputer(c).map((k) => [k.holderName, k.own, k.key.id])
    ).toEqual([
      ["devbox", true, "own"],
      ["live", false, "k1"],
      ["old", false, "k2"],
    ]);
  });

  it("counts only the live keys and the agents it disconnects", () => {
    expect(revokeImpact(c)).toEqual({ liveKeys: 2, agents: 1 });
    expect(revokeLine(c)).toBe("Revokes 2 keys and disconnects 1 agent.");
    expect(revokeLine(computer({ agents: [] }))).toBe("Revokes 1 key.");
    expect(revokeLine(computer({ key: key("revoked"), agents: [] }))).toBe(
      "Nothing on it can reach the pod now."
    );
  });
});

describe("belongsToMark — whose computer it is", () => {
  it("is the vocabulary's word for the stored value", () => {
    expect(belongsToMark({ belongsTo: "person" })).toBe("Personal");
    expect(belongsToMark({ belongsTo: "agent" })).toBe("An agent's");
    expect(belongsToMark({ belongsTo: "shared" })).toBe("Shared");
  });

  it("is no mark when the pod did not say", () => {
    expect(belongsToMark({ belongsTo: null })).toBeNull();
    expect(belongsToMark({})).toBeNull();
  });
});

describe("belongsToChoices — the three answers, each with what it changes", () => {
  it("offers every value the pod accepts, in its order, with the vocabulary's mark", () => {
    const choices = belongsToChoices();
    expect(choices.map((c) => c.value)).toEqual(["person", "agent", "shared"]);
    expect(choices.map((c) => c.label)).toEqual([
      "Personal",
      "An agent's",
      "Shared",
    ]);
    for (const c of choices) expect(c.line.length).toBeGreaterThan(20);
  });

  // Rules out (review M3): taking approvals back in one tap on a radio.
  it("leaving An agent's is confirmed first; nothing else is", () => {
    expect(belongsToChangeNeedsConfirm("agent", "person")).toBe(true);
    expect(belongsToChangeNeedsConfirm("agent", "shared")).toBe(true);
    expect(belongsToChangeNeedsConfirm("person", "agent")).toBe(false);
    expect(belongsToChangeNeedsConfirm("shared", "person")).toBe(false);
    expect(belongsToChangeNeedsConfirm(null, "person")).toBe(false);
    const confirm = leaveAgentsConfirm("Build box", "person");
    expect(confirm.title).toBe("Make Build box Personal?");
    expect(confirm.consequence).toMatch(/loses every approval/);
    expect(confirm.confirmLabel).toBe("Take back its approvals");
  });

  it("says what leaving an agent's box took back", () => {
    expect(seedsRevokedLine(0)).toBeNull();
    expect(seedsRevokedLine(1)).toBe(
      "1 approval it had inherited from its agent was taken back."
    );
    expect(seedsRevokedLine(3)).toBe(
      "3 approvals it had inherited from its agent were taken back."
    );
  });
});

// Rules out (decision a47cab7b): "every protocol" sent as a list that a new
// protocol would not join, an empty list offered, a one-protocol computer
// read as taking everything, and a label map hand-written beside the
// vocabulary's.
describe("Takes — the work a computer takes", () => {
  it("absent or every protocol reads all; one reads that one; none reads none", () => {
    expect(takesChoice(undefined)).toBe("all");
    expect(takesChoice(null)).toBe("all");
    expect(takesChoice(["work-folder", "code"])).toBe("all");
    expect(takesChoice(["code"])).toBe("code");
    expect(takesChoice([])).toBe("none");
  });

  it("all work is sent as null (the default), one protocol as itself", () => {
    expect(takesInput("all")).toBeNull();
    expect(takesInput("work-folder")).toEqual(["work-folder"]);
  });

  it("offers all work or one protocol, in the vocabulary's words; never none", () => {
    expect(takesChoices()).toEqual([
      { key: "all", label: "All work" },
      { key: "code", label: "Code work" },
      { key: "work-folder", label: "Playbook runs over pod data" },
    ]);
  });

  it("says what it takes, in plain words", () => {
    expect(takesLine({ name: "devbox", takes: null })).toBe(
      "devbox takes every kind of work."
    );
    expect(takesLine({ name: "devbox", takes: ["code"] })).toBe(
      "devbox takes code work only."
    );
    expect(takesLine({ name: "devbox", takes: [] })).toBe(
      "devbox takes no work."
    );
    expect(takesSavedLine("devbox", ["work-folder"])).toBe(
      "devbox now takes playbook runs over pod data only"
    );
    expect(takesSavedLine("devbox", null)).toBe(
      "devbox takes every kind of work again"
    );
  });
});

// Founder decision e324f1be: an agent STARTS; no "waker" in a word a person
// reads. The card's words, its mark, the ONE OS-aware command (the agent
// page reads the same rule), and the page's next move.
describe("Starts its agents — the card", () => {
  const MACHINERY = /\bwaker\b|wake|réveil|protocol/i;

  // Lane U2: three cards (the empty list's command, the service command,
  // the switch) became ONE guided step that ends on the ready mark.
  it("never set up: step one is the command for its OS; the switch is a step not reached", () => {
    const off = startAgentsCard(computer({ platform: "darwin", waker: null }));
    expect(off).toMatchObject({
      mark: "not_set_up",
      markLabel: "Not set up",
      step: "run",
      ran: false,
      allowed: false,
    });
    expect(off.line).toBe("Run this once on devbox:");
    expect(off.setup?.command).toBe(
      "npm install -g @synap-core/cli@latest && synap waker install"
    );
    // Turned on before it was set up: step two is already done.
    const on = startAgentsCard(
      computer({ platform: "darwin", waker: null, wakesAgents: true })
    );
    expect(on).toMatchObject({ step: "run", allowed: true });
  });

  it("set up but not answering: step one is to check it, with the status command", () => {
    const card = startAgentsCard(
      computer({
        wakesAgents: true,
        waker: { online: false, wakesAgents: true },
      })
    );
    expect(card).toMatchObject({
      mark: "not_running",
      step: "check",
      ran: true,
    });
    expect(card.line).toBe(
      "devbox can’t start agents right now. Check it on devbox:"
    );
    expect(card.setup?.command).toBe("synap waker status");
  });

  it("answering: step two until it may start its agents, then the ready mark", () => {
    const ready = startAgentsCard(
      computer({
        wakesAgents: true,
        waker: { online: true, wakesAgents: true },
      })
    );
    expect(ready).toMatchObject({
      mark: "ready",
      markLabel: "Ready",
      setup: null,
      step: null,
    });
    expect(ready.line).toBe(
      "devbox starts its agents when work is handed to them."
    );
    const off = startAgentsCard(
      computer({
        wakesAgents: false,
        waker: { online: true, wakesAgents: false },
      })
    );
    expect(off).toMatchObject({
      mark: "off",
      markLabel: "Off",
      setup: null,
      step: "allow",
      ran: true,
      allowed: false,
    });
  });

  it("answering with a Synap too old for the pod: never the ready mark, the switch on or off; the line points at the update", () => {
    for (const wakesAgents of [true, false]) {
      const card = startAgentsCard(
        computer({
          wakesAgents,
          waker: { online: true, wakesAgents, outdated: true },
        })
      );
      expect(card).toMatchObject({
        mark: "outdated",
        markLabel: "Synap out of date",
        setup: null,
        step: null,
      });
      expect(card.line).toBe(
        "devbox can’t start its agents until Synap on it is updated: see “Synap on this computer” above."
      );
    }
    // Not answering comes first (the wake rule's order): check it.
    expect(
      startAgentsCard(
        computer({
          wakesAgents: true,
          waker: { online: false, wakesAgents: true, outdated: true },
        })
      ).mark
    ).toBe("not_running");
  });

  it("no word a person reads names the machinery", () => {
    for (const c of [
      computer({ waker: null }),
      computer({ waker: null, platform: "win32" }),
      computer({ waker: null, platform: null }),
      computer({ waker: { online: false, wakesAgents: true } }),
      computer({
        waker: { online: true, wakesAgents: true },
        wakesAgents: true,
      }),
    ]) {
      const card = startAgentsCard(c);
      for (const words of [card.line, card.markLabel, card.setup?.note ?? ""])
        expect(words).not.toMatch(MACHINERY);
    }
  });
});

describe("setupCommandFor — the ONE command, by OS", () => {
  it("macOS and Linux install a service; Linux says how to keep it after logout", () => {
    expect(setupCommandFor("darwin")).toEqual({
      command: "npm install -g @synap-core/cli@latest && synap waker install",
      note: null,
      noteCommand: null,
    });
    expect(setupCommandFor("linux")).toEqual({
      command: "npm install -g @synap-core/cli@latest && synap waker install",
      note: "It stops when you log out. To keep it running on a server, run this once:",
      noteCommand: "sudo loginctl enable-linger $USER",
    });
  });

  it("any other OS is never handed the service command", () => {
    expect(setupCommandFor("win32")).toEqual({
      command: "npx @synap-core/cli@latest waker",
      note: "On Windows, it can’t start on its own: keep this running (a service manager can start it at boot).",
      noteCommand: null,
    });
    expect(setupCommandFor(null).command).toBe(
      "npx @synap-core/cli@latest waker"
    );
    expect(setupCommandFor(null).note).toBe(
      "Keep this running (a service manager can start it at boot)."
    );
  });
});

describe("computerNextMove — the header's one primary, from its state", () => {
  const A = agent("claude", key("active"));
  it("a key gone: reconnect", () => {
    expect(computerNextMove(computer({ key: key("revoked") }))).toBe(
      "reconnect"
    );
    expect(computerNextMove(computer({ key: key("expired") }))).toBe(
      "reconnect"
    );
  });
  it("agents nothing can start: set it up, or check it when it stopped answering", () => {
    expect(computerNextMove(computer({ agents: [A], waker: null }))).toBe(
      "set_up"
    );
    expect(
      computerNextMove(
        computer({ agents: [A], waker: { online: false, wakesAgents: true } })
      )
    ).toBe("check");
  });
  // Review of #1808: installs waiting on a key without the permission sat
  // silent in the Settings tab.
  it("installs that wait on a key without the permission: repair them", () => {
    expect(
      computerNextMove(computer({ hostsServices: true, hostRunnerKey: false }))
    ).toBe("repair_installs");
    expect(
      computerNextMove(computer({ hostsServices: true, hostRunnerKey: true }))
    ).toBeNull();
    expect(
      computerNextMove(computer({ hostsServices: false, hostRunnerKey: false }))
    ).toBeNull();
  });
  it("nothing owed (no agent, or it answers): no primary, never Rename", () => {
    expect(computerNextMove(computer({ agents: [], waker: null }))).toBeNull();
    expect(
      computerNextMove(
        computer({ agents: [A], waker: { online: true, wakesAgents: true } })
      )
    ).toBeNull();
  });
});

// The computer page's words, en + fr (founder decision e324f1be; audit
// MUST 4): every key translated with the same arguments, and the French
// says "accepte" for the work a computer takes.
describe("the computer page's catalogs", () => {
  it("translates every English key, with the same arguments", () => {
    expect(catalogProblems({ en, fr })).toEqual([]);
  });
  it("speaks French for its owner's scripts and tools", () => {
    const t = createT("fr", { en, fr });
    expect(
      t("installs.off", { computer: "devbox", who: "named", owner: "Marie" })
    ).toBe(
      "Laissez devbox installer, mettre à jour et retirer les outils que Marie approuve pour lui."
    );
    expect(t("takes.failed")).toBe("Impossible de changer ce qu’il accepte");
  });
  it("names no machinery in any language", () => {
    for (const catalog of [en, fr])
      for (const [key, words] of Object.entries(catalog))
        if (key.startsWith("start.") || key.startsWith("obj."))
          expect(words).not.toMatch(/waker|wake|réveil|protocol/i);
  });
});

// Review of #1833 (MUST 1): every CLI command pod admin hands over names ONE
// dist-tag (`next` while `latest` 1.13.0 had no `synap waker`; `latest` since
// 1.13.3). Rules out a command built without the tag, and a hand-written
// `npx @synap-core/cli …` anywhere else in pod admin that bypasses it.
describe("CLI_DIST_TAG — every CLI command pod admin hands over names it", () => {
  const tagged = new RegExp(`@synap-core/cli@${CLI_DIST_TAG}(\\s|$)`);

  it("each command this model owns installs or runs the CLI at the tag", () => {
    const owned = Object.entries(model).filter(
      ([name, value]) =>
        name.endsWith("_COMMAND") &&
        typeof value === "string" &&
        value.includes("@synap-core/cli") &&
        !(name in computersTypes)
    );
    // Non-vacuity: the scan sees the commands it guards.
    expect(owned.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "SETUP_COMMAND",
        "WAKER_INSTALL_COMMAND",
        "WAKER_RUN_COMMAND",
      ])
    );
    for (const [, value] of owned) expect(value).toMatch(tagged);
    for (const os of ["darwin", "linux", "win32", null]) {
      const { command } = setupCommandFor(os);
      if (command.includes("@synap-core/cli")) expect(command).toMatch(tagged);
    }
    expect(SETUP_COMMAND).toBe(
      `npm install -g @synap-core/cli@${CLI_DIST_TAG} && synap init`
    );
  });

  it("no pod admin source names the CLI package by hand", () => {
    const root = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../.."
    );
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith("."))
          continue;
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name))
          files.push(path);
      }
    };
    walk(join(root, "app"));
    walk(join(root, "lib"));
    // Non-vacuity: the walk reaches pod admin, and this model.
    expect(files.length).toBeGreaterThan(200);
    const self = files.find((f) =>
      f.endsWith("devices/_lib/computer-model.ts")
    );
    expect(self && readFileSync(self, "utf8")).toContain("CLI_DIST_TAG");
    const byHand = files.filter((f) =>
      /@synap-core\/cli(?![\w/-])/.test(readFileSync(f, "utf8"))
    );
    expect(byHand.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});

// Lane U2: ADD AGENT HAD NO UI (machines.addAgent had no caller).
describe("Add agent — what it offers, where an add stands, its refusals", () => {
  const added = (status: string, k: ComputerKeyLike | null = null) => ({
    ...agent("claude", k),
    lastAdd: {
      status,
      queuedAt: new Date(NOW),
      templateSlug: "claude-code",
    },
  });

  it("adding while its job is open; failed only when it ended with no key", () => {
    for (const status of ["queued", "leased", "running"])
      expect(agentAddState(added(status))).toBe("adding");
    expect(agentAddState(added("failed"))).toBe("failed");
    expect(agentAddState(added("stopped"))).toBe("failed");
    // An add that failed after the agent had a working key: nothing to say.
    expect(agentAddState(added("failed", key("active")))).toBeNull();
    expect(agentAddState(added("done", key("active")))).toBeNull();
    expect(agentAddState(agent("old", key("active")))).toBeNull();
  });

  it("the computers read polls only while an add clicked a few minutes ago waits", () => {
    const rows = (status: string) => [computer({ agents: [added(status)] })];
    expect(computersRefetchMs(rows("queued"), NOW)).toBe(ADD_POLL_MS);
    expect(computersRefetchMs(rows("running"), NOW + 60_000)).toBe(ADD_POLL_MS);
    // Review of #1833: never an endless timer on a computer that never answers.
    expect(computersRefetchMs(rows("queued"), NOW + ADD_POLL_WINDOW_MS)).toBe(
      false
    );
    expect(computersRefetchMs(rows("failed"), NOW)).toBe(false);
    expect(computersRefetchMs([computer({})], NOW)).toBe(false);
    expect(computersRefetchMs(undefined, NOW)).toBe(false);
  });

  it("the waiting row says when its computer is not answering", () => {
    expect(
      addWaitingLine(computer({ waker: { online: true, wakesAgents: true } }))
    ).toBe("Waiting for devbox…");
    expect(addWaitingLine(computer({ waker: null }))).toBe(
      "Waiting for devbox: it isn’t answering, so nothing picks it up yet."
    );
  });

  // Review of #1833: the menu offers only what can apply; the pod's
  // refusals it can foresee become the step that comes first.
  describe("addMenuItems", () => {
    const TEMPLATES = [
      { slug: "claude-code", name: "Claude Code", harness: "claude-code" },
      { slug: "codex", name: "Codex", harness: "codex" },
    ];
    const installing = { hostsServices: true, hostRunnerKey: true };
    const items = (over: Partial<Parameters<typeof addMenuItems>[0]> = {}) =>
      addMenuItems({
        computer: computer(installing),
        templates: TEMPLATES,
        failed: false,
        roster: [],
        ...over,
      });

    it("the templates whose program has no agent on it", () => {
      expect(items().map((i) => [i.kind, i.label])).toEqual([
        ["add", "Claude Code"],
        ["add", "Codex"],
      ]);
      expect(
        items({
          computer: computer({ ...installing, agents: [agent("c", null)] }),
        }).map((i) => i.key)
      ).toEqual(["codex"]);
    });

    it("a computer that does not install from the pod: turn that on first, nothing else", () => {
      for (const over of [
        { hostsServices: false },
        { hostsServices: true, hostRunnerKey: false },
        {},
      ])
        expect(items({ computer: computer(over) })).toEqual([
          {
            key: "__installs",
            kind: "installs",
            label: "Turn on “Installs from the pod” first",
            description: "devbox picks up a new agent through it.",
          },
        ]);
    });

    it("the person's agent of that program on no computer: move it here, never a second", () => {
      const moved = items({
        roster: [
          {
            agentUserId: "loose",
            name: "Codex",
            agentType: "codex",
            duty: null,
            computer: null,
          },
          // On a computer, or with a duty: not the one the pod refuses.
          {
            agentUserId: "busy",
            name: "Claude",
            agentType: "claude-code",
            duty: null,
            computer: { agentUserId: "pc-2", name: "other" },
          },
        ],
      });
      expect(moved.find((i) => i.key === "codex")).toMatchObject({
        kind: "move",
        label: "Move Codex here",
        agentId: "loose",
      });
      expect(moved.find((i) => i.key === "claude-code")?.kind).toBe("add");
    });

    it("nothing left: get more; a failed read: try again, never an empty menu", () => {
      expect(
        items({
          computer: computer({
            ...installing,
            agents: [
              agent("c", null),
              { ...agent("x", null), agentType: "codex" },
            ],
          }),
        })
      ).toEqual([
        {
          key: "__more",
          kind: "more",
          label: "Get more agents",
          description: "Every agent the pod has is already on devbox.",
        },
      ]);
      expect(items({ failed: true, templates: undefined })).toEqual([
        {
          key: "__retry",
          kind: "retry",
          label: "Try again",
          description: "Couldn’t load the agents you can add.",
        },
      ]);
    });
  });

  it("offers only the templates whose program has no agent on it yet", () => {
    const templates = [
      { slug: "claude-code", name: "Claude Code", harness: "claude-code" },
      { slug: "codex", name: "Codex", harness: "codex" },
    ];
    expect(
      addableTemplates(templates, computer({ agents: [agent("c", null)] }))
    ).toEqual([templates[1]]);
    expect(addableTemplates(templates, computer({}))).toEqual(templates);
  });

  it("every typed refusal has its words; the fix page where one is made elsewhere", () => {
    for (const reason of AGENT_ADD_REFUSALS) {
      const words = addRefusalWords(reason, {
        computer: "devbox",
        agent: "Codex",
      });
      expect(words?.detail).toBeTruthy();
      expect(words?.detail).not.toMatch(/\{|\bwaker\b|host job|protocol/i);
    }
    expect(
      addRefusalWords("installs_off", { computer: "devbox", agent: "Codex" })
    ).toEqual({
      detail:
        "devbox doesn’t install from the pod yet. Turn on “Installs from the pod” in its settings, then add it again.",
      fix: "installs",
    });
    expect(
      addRefusalWords("on_no_computer", { computer: "devbox", agent: "Codex" })
        ?.fix
    ).toBe("agents");
    expect(
      addRefusalWords("already_here", { computer: "devbox", agent: "Codex" })
    ).toEqual({ detail: "Codex is already on devbox.", fix: null });
  });

  it("no typed reason: null (the caller says it couldn’t, never the pod's sentence)", () => {
    expect(
      addRefusalWords(undefined, { computer: "d", agent: "a" })
    ).toBeNull();
    expect(
      addRefusalWords("NOT_FOUND", { computer: "d", agent: "a" })
    ).toBeNull();
  });
});

// Rules out (plan d8d386c6 §2): a button that cannot reach the computer, a
// second filled button beside the page's next move, and a failure the
// computer reported left unsaid.
describe("cliUpdateCard — its Synap, when it is too old for the pod", () => {
  const online = { online: true, wakesAgents: true };
  const u = (
    state: "needed" | "updating" | "did_not_take",
    lastJob: NonNullable<ComputerLike["cliUpdate"]>["lastJob"] = null,
    current: string | null = "1.12.0"
  ) => ({ state, current, minimum: "1.13.0", lastJob });
  const sendable = { hostsServices: true, hostRunnerKey: true, waker: online };

  it("needed, and the update can be sent: Update now, no command", () => {
    const card = model.cliUpdateCard(
      computer({ ...sendable, cliUpdate: u("needed") }),
      null
    )!;
    expect(card).toMatchObject({ act: "update", command: null, pill: "stale" });
    expect(card.markLabel).toBe("Update needed (has 1.12.0, needs 1.13.0)");
    expect(
      model.cliUpdateCard(
        computer({ ...sendable, cliUpdate: u("needed", null, null) }),
        null
      )!.markLabel
    ).toBe("Update needed (needs 1.13.0)");
  });

  it("needed, installs off or the key refused, or another next move: the command, never a button", () => {
    for (const over of [
      { hostsServices: false },
      { hostRunnerKey: false },
      // A computer whose key expired: reconnecting is the page's next move.
      { key: key("expired", new Date(NOW - DAY)) },
    ]) {
      const card = model.cliUpdateCard(
        computer({ ...sendable, ...over, cliUpdate: u("needed") }),
        null
      )!;
      expect(card.act).toBeNull();
      expect(card.command).toBe(model.CLI_UPDATE_COMMAND);
    }
  });

  it("updating: no act, no command; did not take: the command, Try again, and what the computer said", () => {
    expect(
      model.cliUpdateCard(
        computer({
          ...sendable,
          cliUpdate: u("updating", {
            status: "running",
            queuedAt: new Date(NOW),
            error: null,
          }),
        }),
        null
      )
    ).toMatchObject({ act: null, command: null, detail: null });
    expect(
      model.cliUpdateCard(
        computer({
          ...sendable,
          cliUpdate: u("did_not_take", {
            status: "failed",
            queuedAt: new Date(NOW),
            error: "npm: EACCES",
          }),
        }),
        null
      )
    ).toMatchObject({
      act: "retry",
      command: model.CLI_UPDATE_COMMAND,
      detail: "npm: EACCES",
      pill: "down",
    });
  });

  it("another person's computer (a pod admin's view): the state and the command, never a button", () => {
    for (const state of ["needed", "did_not_take"] as const) {
      const card = model.cliUpdateCard(
        computer({
          ...sendable,
          owner: { id: "m2", name: "Marie" },
          cliUpdate: u(state),
        }),
        "me"
      )!;
      expect(card.act).toBeNull();
      expect(card.command).toBe(model.CLI_UPDATE_COMMAND);
    }
    expect(
      model.cliUpdateCard(
        computer({
          ...sendable,
          owner: { id: "m2", name: "Marie" },
          cliUpdate: u("needed"),
        }),
        "me"
      )!.line
    ).toContain("Only Marie can update it from this page");
    // The same computer seen by Marie: her button.
    expect(
      model.cliUpdateCard(
        computer({
          ...sendable,
          owner: { id: "m2", name: "Marie" },
          cliUpdate: u("needed"),
        }),
        "m2"
      )!.act
    ).toBe("update");
  });

  it("nothing to update, or not answering: no card", () => {
    expect(model.cliUpdateCard(computer({ ...sendable }), null)).toBeNull();
    expect(
      model.cliUpdateCard(
        computer({
          ...sendable,
          waker: { online: false, wakesAgents: true },
          cliUpdate: u("needed"),
        }),
        null
      )
    ).toBeNull();
  });
});

describe("parseTrustedFolders — what the dialog sends", () => {
  it("one per line, blanks dropped, duplicates once; relative or climbing paths named", () => {
    expect(
      model.parseTrustedFolders("~/code\n\n /srv/work \n~/code\nrel/x\n/a/../b")
    ).toEqual({
      folders: ["~/code", "/srv/work"],
      invalid: ["rel/x", "/a/../b"],
      tooMany: false,
    });
  });
  it("past the limit is said", () => {
    const many = Array.from({ length: 25 }, (_, i) => `/f${i}`).join("\n");
    expect(model.parseTrustedFolders(many).tooMany).toBe(true);
  });
});
