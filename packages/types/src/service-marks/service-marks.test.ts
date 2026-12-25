import { describe, it, expect } from "vitest";
import {
  SERVICE_MARKS,
  resolveServiceFamily,
  GENERIC_SERVICE_PATH,
  normalizeServiceId,
  isCodeHostProvider,
  safeCodeHostReturnTo,
  resolveAgentName,
  resolveServiceMark,
  resolveServiceName,
  resolveServiceWebUrl,
  namesConnectionBroker,
  serviceOwnsUrl,
  sourceDisplayName,
  resolveServiceIdForHookName,
  stripConnectionBroker,
  type ServiceMarkDef,
} from "./index.js";

const ENTRIES = Object.entries(SERVICE_MARKS) as Array<
  [string, ServiceMarkDef]
>;

// A single SVG path: starts with a moveto, contains only path-data characters.
const SVG_PATH = /^[Mm][MmZzLlHhVvCcSsQqTtAa0-9.,\s-]+$/;
const HEX = /^#[0-9A-F]{6}$/;

describe("service-marks registry", () => {
  it("is non-vacuous", () => {
    expect(ENTRIES.length).toBeGreaterThanOrEqual(10);
  });

  it.each(ENTRIES)(
    "%s has a name, a drawable mark and a colour",
    (_id, def) => {
      expect(def.name.trim()).not.toBe("");
      if (def.path !== null) expect(def.path).toMatch(SVG_PATH);
      // A colour is either the brand hex, or the declared ink (brand is black/white
      // or not a brand) — never neither.
      if (def.inkMark)
        expect(def.hex === undefined || HEX.test(def.hex)).toBe(true);
      else expect(def.hex).toMatch(HEX);
    }
  );

  it("every vendored mark is a brand mark (a withheld path never pretends to be one)", () => {
    const withMarks = ENTRIES.filter(([, d]) => d.path !== null);
    expect(withMarks.length).toBeGreaterThanOrEqual(10);
    for (const [, d] of withMarks)
      expect(d.path).not.toBe(GENERIC_SERVICE_PATH);
  });

  it("aliases are unique and never shadow a canonical id", () => {
    const ids = new Set(ENTRIES.map(([id]) => id));
    const seen = new Set<string>();
    for (const [, d] of ENTRIES) {
      for (const a of d.aliases ?? []) {
        expect(ids.has(a)).toBe(false);
        expect(seen.has(a)).toBe(false);
        seen.add(a);
      }
    }
  });
});

describe("resolveServiceMark", () => {
  it("resolves ids and aliases, case-insensitively", () => {
    expect(normalizeServiceId(" Telegram ")).toBe("telegram");
    expect(normalizeServiceId("google-mail")).toBe("gmail");
    expect(normalizeServiceId("twitter")).toBe("x");
    expect(resolveServiceMark("google-mail").name).toBe("Gmail");
  });

  it("colour variant paints the brand hex; mono paints the surrounding ink", () => {
    expect(resolveServiceMark("telegram", "color").fill).toBe("#26A5E4");
    expect(resolveServiceMark("telegram", "mono").fill).toBe("currentColor");
    expect(resolveServiceMark("telegram").path).toBe(
      SERVICE_MARKS.telegram.path
    );
  });

  it("an ink-mark brand stays in ink even in colour (a #000 mark would vanish on dark)", () => {
    expect(resolveServiceMark("github", "color").fill).toBe("currentColor");
  });

  it("an owner-withheld brand draws the neutral glyph tinted with its colour", () => {
    const slack = resolveServiceMark("slack", "color");
    expect(slack.known).toBe(true);
    expect(slack.name).toBe("Slack");
    expect(slack.path).toBe(GENERIC_SERVICE_PATH);
    expect(slack.fillRule).toBe("evenodd");
    expect(slack.fill).toBe("#4A154B");
  });

  it("an unknown id is humanized, never leaked raw, never a crash", () => {
    const m = resolveServiceMark("acme_crm");
    expect(m.known).toBe(false);
    expect(m.name).toBe("Acme CRM");
    expect(m.path).toBe(GENERIC_SERVICE_PATH);
    expect(m.fill).toBe("currentColor");
    expect(resolveServiceMark(null).name).toBe("");
    expect(resolveServiceName("sms")).toBe("SMS");
  });
});

describe("AI clients a computer hosts", () => {
  // W2 dogfood: "Claude code on devbox" — the id was humanized because the
  // registry had no row for an AI client. Each is named as its maker writes it.
  it.each([
    ["claude-code", "Claude Code"],
    ["claude-desktop", "Claude Desktop"],
    ["codex", "Codex"],
    ["cursor", "Cursor"],
    ["raycast", "Raycast"],
    ["proton", "Proton"],
    ["openwebui", "Open WebUI"],
    ["discord", "Discord"],
    ["antigravity", "Antigravity"],
  ])("%s → %s", (id, name) => {
    expect(normalizeServiceId(id)).toBe(id);
    expect(resolveServiceName(id)).toBe(name);
  });
});

describe("resolveServiceWebUrl", () => {
  it("resolves a canonical id and an alias to the same web home", () => {
    expect(resolveServiceWebUrl("gmail")).toBe("https://mail.google.com");
    const alias = SERVICE_MARKS.gmail.aliases?.[0];
    if (alias)
      expect(resolveServiceWebUrl(alias)).toBe("https://mail.google.com");
  });

  it("never guesses: unknown ids and services without one web home are null", () => {
    expect(resolveServiceWebUrl("not-a-service")).toBeNull();
    expect(resolveServiceWebUrl("")).toBeNull();
    expect(resolveServiceWebUrl("email")).toBeNull();
    expect(resolveServiceWebUrl("openwebui")).toBeNull();
  });

  it.each(ENTRIES.filter(([, def]) => def.webUrl))(
    "%s web URL is https and parses",
    (_id, def) => {
      const url = new URL(def.webUrl as string);
      expect(url.protocol).toBe("https:");
    }
  );

  it("most brands carry one (non-vacuity)", () => {
    expect(
      ENTRIES.filter(([, def]) => def.webUrl).length
    ).toBeGreaterThanOrEqual(15);
  });
});

describe("resolveAgentName: an agent named at its source, never by slug", () => {
  it("an agent registered with its type token as its name reads as its type", () => {
    expect(
      resolveAgentName({ name: "claude-code", agentType: "claude-code" })
    ).toBe("Claude Code");
    // A known service token, whatever type the row carries.
    expect(resolveAgentName({ name: "claude-code", agentType: null })).toBe(
      "Claude Code"
    );
  });

  it("an unnamed agent is named from its type, never the raw token", () => {
    expect(resolveAgentName({ name: null, agentType: "orchestrator" })).toBe(
      "Orchestrator"
    );
    expect(resolveAgentName({ name: "  ", agentType: "claude-code" })).toBe(
      "Claude Code"
    );
  });

  it("a name a person gave is kept as written", () => {
    expect(
      resolveAgentName({ name: "Claude Code", agentType: "claude-code" })
    ).toBe("Claude Code");
    expect(resolveAgentName({ name: "Scout", agentType: "researcher" })).toBe(
      "Scout"
    );
    // Token-shaped but no known service and not its type: a name.
    expect(resolveAgentName({ name: "devbox", agentType: "machine" })).toBe(
      "devbox"
    );
  });

  it("a type already written as a name is kept as written, never re-cased", () => {
    expect(resolveAgentName({ name: null, agentType: "Claude (Web)" })).toBe(
      "Claude (Web)"
    );
    expect(resolveAgentName({ name: null, agentType: "Claude Code" })).toBe(
      "Claude Code"
    );
  });

  it("nothing to name it by is undefined, never an id", () => {
    expect(resolveAgentName({ name: null, agentType: null })).toBeUndefined();
  });
});

describe("sourceDisplayName: a source is named by the service a person knows", () => {
  it("never names the broker when the provider or credential names a service", () => {
    const name = sourceDisplayName({
      provider: "google",
      capabilityName: "Nango — Google Workspace",
    });
    expect(name).toBe("Google");
    expect(namesConnectionBroker(name)).toBe(false);
    expect(
      sourceDisplayName({ credentialRef: "nango://google-calendar" })
    ).toBe("Google Calendar");
  });

  it("the tool's declared service wins over its provider token", () => {
    expect(
      sourceDisplayName({
        provider: "unipile_linkedin",
        service: "linkedin",
        capabilityName: "Unipile — Messaging & LinkedIn",
      })
    ).toBe("LinkedIn");
  });

  it("strips a leading broker from a capability name when no service is known", () => {
    expect(
      sourceDisplayName({
        provider: "unipile_linkedin",
        capabilityName: "Unipile — Messaging & LinkedIn",
      })
    ).toBe("Messaging & LinkedIn");
    expect(sourceDisplayName({ capabilityName: "Nango: Acme CRM" })).toBe(
      "Acme CRM"
    );
  });

  it("names the new source services", () => {
    expect(sourceDisplayName({ provider: "fireflies" })).toBe("Fireflies.ai");
    expect(sourceDisplayName({ provider: "canva" })).toBe("Canva");
    expect(sourceDisplayName({ provider: "mailgun" })).toBe("Mailgun");
    expect(sourceDisplayName({ provider: "cal_com" })).toBe("Cal.com");
  });

  it("is never empty: the caller's fallback, then the provider, then 'Connection'", () => {
    expect(
      sourceDisplayName({ fallback: "A connection whose tool was removed" })
    ).toBe("A connection whose tool was removed");
    expect(sourceDisplayName({ provider: "acme_widgets" })).toBe(
      "Acme widgets"
    );
    expect(sourceDisplayName({ provider: "nango" })).toBe("Connection");
    expect(sourceDisplayName({})).toBe("Connection");
  });
});

describe("serviceOwnsUrl: a provider's fix link is followed only on its own domain", () => {
  it("keeps Google's console link for google, drops a foreign one", () => {
    expect(
      serviceOwnsUrl(
        "google",
        "https://console.developers.google.com/apis/api/people.googleapis.com/overview?project=1"
      )
    ).toBe(true);
    expect(serviceOwnsUrl("google", "https://evil.example/google.com")).toBe(
      false
    );
    expect(serviceOwnsUrl("google", "http://console.cloud.google.com")).toBe(
      false
    );
    expect(serviceOwnsUrl("email", "https://mail.example")).toBe(false);
  });
});

describe("isCodeHostProvider", () => {
  it.each(["github", "GitHub", "github-app", "github-oauth"])("%s is", (id) =>
    expect(isCodeHostProvider(id)).toBe(true)
  );
  it.each(["gitlab", "slack", "", null, undefined])("%s is not", (id) =>
    expect(isCodeHostProvider(id)).toBe(false)
  );
});

describe("safeCodeHostReturnTo", () => {
  it.each([
    "/sources",
    "/sources/code_host%3A1",
    "/marketplace/capability/github?tab=connect",
    "/settings/review#code-host",
  ])("allows %s", (p) => expect(safeCodeHostReturnTo(p)).toBe(p));
  it.each([
    "//evil.example",
    "https://evil.example",
    "/\\evil.example",
    "/sources//evil",
    "/unknown-area",
    "sources",
    "/sources x",
    "/" + "a".repeat(300),
    "",
    undefined,
    42,
  ])("refuses %s", (p) => expect(safeCodeHostReturnTo(p)).toBeNull());
});

describe("service families", () => {
  it("every declared family is a registered id", () => {
    for (const [id, def] of ENTRIES) {
      if (def.family) {
        expect(normalizeServiceId(def.family), id).toBe(def.family);
      }
    }
  });

  it("Google's products share one family; others are their own", () => {
    for (const id of [
      "gmail",
      "google-calendar",
      "google-contacts",
      "google-drive",
      "google",
    ]) {
      expect(resolveServiceFamily(id)).toBe("google");
    }
    expect(resolveServiceFamily("gcal")).toBe("google");
    expect(resolveServiceFamily("github")).toBe("github");
    expect(resolveServiceFamily("nope")).toBeNull();
  });
});

describe("hook names and broker prefixes", () => {
  it("a hook joins a service only by its whole name plus filler words", () => {
    expect(resolveServiceIdForHookName("GitHub")).toBe("github");
    expect(resolveServiceIdForHookName("Github changes")).toBe("github");
    expect(resolveServiceIdForHookName("Linear regression alerts")).toBeNull();
    expect(resolveServiceIdForHookName("Weekly sync hook")).toBeNull();
    expect(resolveServiceIdForHookName("")).toBeNull();
  });
  it("a package name loses a leading broker only", () => {
    expect(stripConnectionBroker("Nango - Google Calendar")).toBe(
      "Google Calendar"
    );
    expect(stripConnectionBroker("Google Calendar sync")).toBe(
      "Google Calendar sync"
    );
    expect(stripConnectionBroker("  ")).toBeNull();
  });
});
