/**
 * Rows are the inputs where a looser rule would DISAGREE: a pod-minted MCP
 * transport id (hosted chat app — must NOT become a door), a key-scoped client
 * (no conversation), a harness prefix with a non-UUID id (a hostile value must
 * never reach a copyable shell command), and upper-case UUIDs (normalized).
 */
import { describe, expect, it } from "vitest";
import {
  conversationOfClientKey,
  resolveAgentConversation,
  resolveAgentLaunch,
} from "./conversation.js";
import type { HarnessTemplate } from "./harnesses.js";

const ID = "8c34a72b-b1c1-4c37-9c1f-02920b69ccb2";

describe("resolveAgentConversation", () => {
  it("a Claude Code conversation is a door: resume command + cwd", () => {
    expect(
      resolveAgentConversation({
        clientKey: `key:abc|conv:claude-code:${ID}`,
        conversationCwd: "/Users/a/code/synap",
      })
    ).toEqual({
      harness: "claude-code",
      conversationId: ID,
      cwd: "/Users/a/code/synap",
      resumeCommand: `claude --resume ${ID}`,
      reopen: { program: "claude", args: ["--resume", ID] },
    });
  });

  it("a pod-minted MCP transport id (hosted chat app) is not a door", () => {
    expect(
      resolveAgentConversation({ clientKey: `key:abc|conv:${ID}` })
    ).toBeNull();
  });

  it("a key-scoped client has no conversation", () => {
    expect(resolveAgentConversation({ clientKey: "key:abc" })).toBeNull();
    expect(conversationOfClientKey("key:abc")).toBeNull();
  });

  it("a non-UUID id never reaches the shell command", () => {
    expect(
      resolveAgentConversation({
        clientKey: "key:abc|conv:claude-code:x;rm -rf ~",
      })
    ).toBeNull();
  });

  it("upper-case ids normalize; a missing cwd is null, never empty", () => {
    const r = resolveAgentConversation({
      clientKey: `key:abc|conv:claude-code:${ID.toUpperCase()}`,
      conversationCwd: "",
    });
    expect(r?.conversationId).toBe(ID);
    expect(r?.cwd).toBeNull();
  });

  it("no metadata, no door", () => {
    expect(resolveAgentConversation(null)).toBeNull();
    expect(resolveAgentConversation({ clientKey: 42 })).toBeNull();
  });
});

/**
 * The OPEN door (review M5): the command is rendered from the registry's
 * template and a validated model only. Rows where a looser rule would
 * disagree: a hostile model (must never reach the shell), a model with glob
 * characters (quoted, or zsh expands it), a harness with no template (no
 * door, not a guess), and a model a harness cannot take (no door, never a
 * command that starts another model).
 */
describe("resolveAgentLaunch", () => {
  it("Claude Code and Codex open with their program", () => {
    expect(resolveAgentLaunch({ agentType: "claude-code" })).toEqual({
      harness: "claude-code",
      command: "claude",
    });
    expect(resolveAgentLaunch({ agentType: "codex" })?.command).toBe("codex");
  });

  it("a default model becomes the harness's model flag", () => {
    expect(
      resolveAgentLaunch({ agentType: "claude-code", model: "claude-opus-5-5" })
        ?.command
    ).toBe("claude --model claude-opus-5-5");
    expect(
      resolveAgentLaunch({ agentType: "codex", model: "gpt-5" })?.command
    ).toBe("codex --model gpt-5");
  });

  it("a model with glob characters is one quoted word", () => {
    expect(
      resolveAgentLaunch({
        agentType: "claude-code",
        model: "claude-opus-4-6[1m]",
      })?.command
    ).toBe("claude --model 'claude-opus-4-6[1m]'");
  });

  it("a hostile model gives no door, never a command", () => {
    for (const model of [
      "opus; rm -rf ~",
      "$(curl evil)",
      "`id`",
      "a b",
      "https://gateway.example/v1",
    ]) {
      expect(
        resolveAgentLaunch({ agentType: "claude-code", model })
      ).toBeNull();
    }
  });

  it("a harness with no launch template is no door", () => {
    for (const agentType of ["cursor", "claude-desktop", "machine", "", null]) {
      expect(resolveAgentLaunch({ agentType })).toBeNull();
    }
  });

  it("an empty or absent model opens the harness's own default", () => {
    expect(
      resolveAgentLaunch({ agentType: "claude-code", model: "" })?.command
    ).toBe("claude");
    expect(
      resolveAgentLaunch({ agentType: "claude-code", model: null })?.command
    ).toBe("claude");
  });
});

/**
 * The facts come from the INSTALLED templates first, the floor second
 * (decision 99fec634). Rows a looser rule would get wrong: a harness the
 * floor cannot reopen but its template can (floor-only reader: no door); a
 * template pattern that admits a hostile id (the command quotes it, never
 * runs it); a third-party template of an official harness (Synap's own is
 * read first, not whichever row comes first); a template that declares a
 * launch and no reopen (no reopen door mixed from the floor's).
 */
describe("installed templates first, the floor second", () => {
  const hermes: HarnessTemplate = {
    slug: "hermes",
    name: "Hermes Agent",
    harness: "hermes",
    launch: { program: "hermes", modelFlag: "-m" },
    reopen: { idPattern: "[a-z0-9]{6}", args: ["chat", "--resume", "{id}"] },
    doors: ["pod"],
  };

  it("a template's reopen is a door the floor does not have", () => {
    const meta = { clientKey: "key:abc|conv:hermes:abc123" };
    expect(resolveAgentConversation(meta)).toBeNull();
    expect(resolveAgentConversation(meta, [hermes])).toEqual({
      harness: "hermes",
      conversationId: "abc123",
      cwd: null,
      resumeCommand: "hermes chat --resume abc123",
      reopen: { program: "hermes", args: ["chat", "--resume", "abc123"] },
    });
    // Matched whole: a longer id is not this harness's.
    expect(
      resolveAgentConversation({ clientKey: "key:abc|conv:hermes:abc1234" }, [
        hermes,
      ])
    ).toBeNull();
  });

  it("the words are served raw, the line quoted: one derivation", () => {
    const loose = { ...hermes, reopen: { idPattern: ".+", args: ["{id}"] } };
    expect(
      resolveAgentConversation(
        { clientKey: "key:abc|conv:hermes:x;rm -rf ~" },
        [loose]
      )?.reopen
    ).toEqual({ program: "hermes", args: ["x;rm -rf ~"] });
  });

  it("a loose template pattern still never reaches the shell unquoted", () => {
    const loose = { ...hermes, reopen: { idPattern: ".+", args: ["{id}"] } };
    expect(
      resolveAgentConversation(
        { clientKey: "key:abc|conv:hermes:x;rm -rf ~" },
        [loose]
      )?.resumeCommand
    ).toBe("hermes 'x;rm -rf ~'");
    expect(
      resolveAgentLaunch({
        agentType: "hermes",
        templates: [{ ...hermes, launch: { program: "a;b" } }],
      })?.command
    ).toBe("'a;b'");
  });

  it("a template's launch and model flag open it", () => {
    expect(
      resolveAgentLaunch({ agentType: "hermes", model: "gpt-5" })
    ).toBeNull();
    expect(
      resolveAgentLaunch({
        agentType: "hermes",
        model: "gpt-5",
        templates: [hermes],
      })
    ).toEqual({ harness: "hermes", command: "hermes -m gpt-5" });
  });

  it("Synap's own template of a harness is read before a third party's", () => {
    const official: HarnessTemplate = {
      slug: "claude-code",
      name: "Claude Code",
      harness: "claude-code",
      launch: null,
    };
    const thirdParty: HarnessTemplate = {
      slug: "acme/claude-code",
      name: "Acme Claude",
      harness: "claude-code",
      launch: { program: "acme-claude" },
    };
    // Official first in the list or last: its (empty) launch falls to the floor.
    for (const templates of [
      [thirdParty, official],
      [official, thirdParty],
    ]) {
      expect(
        resolveAgentLaunch({ agentType: "claude-code", templates })?.command
      ).toBe("claude");
    }
  });

  it("a template's launch without reopen gives no reopen door", () => {
    expect(
      resolveAgentConversation(
        { clientKey: `key:abc|conv:claude-code:${ID}` },
        [
          {
            slug: "claude-code",
            name: "Claude Code",
            harness: "claude-code",
            launch: { program: "claude" },
            reopen: null,
          },
        ]
      )
    ).toBeNull();
  });

  it("an empty template field reads the floor's (installed catalog without launch facts yet)", () => {
    const installed: HarnessTemplate = {
      slug: "claude-code",
      name: "Claude Code",
      harness: "claude-code",
      launch: null,
      reopen: null,
      doors: null,
    };
    expect(
      resolveAgentConversation(
        { clientKey: `key:abc|conv:claude-code:${ID}` },
        [installed]
      )?.resumeCommand
    ).toBe(`claude --resume ${ID}`);
  });
});
