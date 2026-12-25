import { describe, expect, it } from "vitest";
import { askFingerprint, AskSchema, type Ask } from "../ask/index.js";
import {
  PUSH_CATEGORIES,
  PUSH_CATEGORY_POLICY,
  PUSH_CATEGORY_LABELS,
  resolvePushCategoryLabel,
  PUSH_QUICK_ANSWER_CATEGORIES,
  PUSH_TYPE_RULES,
  blockingAskTarget,
  classifyPush,
  effectivePushCategories,
  isPushCategoryEnabled,
  normalizePushPrefs,
  pushEnvelope,
  quickAnswerFor,
  quickAnswerPushBody,
  PUSH_DEVICE_COPY,
  PUSH_DEVICE_NOT_SEEN_DAYS,
  comparePushDevices,
  pushDeviceState,
  pushDeviceFacts,
  pushDeviceView,
  type PushDeviceRow,
  PUSH_CAP_EXEMPT_CATEGORIES,
  PUSH_MUTED_SESSIONS_MAX,
  PUSH_MUTE_EXEMPT_CATEGORIES,
  PUSH_NEEDS_YOU_CATEGORIES,
  isSessionPushMuted,
  pushCapExemptTypes,
  AGENT_PUSH_DAILY_LIMIT_MAX,
  PUSH_ANDROID_CHANNELS,
  PUSH_BREAKS_FOCUS_CATEGORIES,
  normalizeAgentPushDailyLimit,
  pushInterruptionLevel,
} from "./index.js";

const slot = { sessionId: "s-1", label: "Tone" };
const ask = (a: unknown): Ask => AskSchema.parse(a);

describe("classifyPush", () => {
  it("a proposal pushes ONLY when it blocks an open session", () => {
    expect(classifyPush("proposal.created")).toBeNull();
    expect(
      classifyPush("proposal.created", { proposalBlocksOpenSession: false })
    ).toBeNull();
    expect(
      classifyPush("proposal.created", { proposalBlocksOpenSession: true })
    ).toBe("decision-blocking");
  });

  it("a blocking ask is its own category", () => {
    expect(classifyPush("session.needs_you")).toBe("blocking-ask");
  });

  it("an unknown type never pushes", () => {
    expect(classifyPush("brand.new_type")).toBeNull();
    // prototype keys are not rules
    expect(classifyPush("toString")).toBeNull();
    expect(classifyPush("__proto__")).toBeNull();
  });

  it("named NO rows stay quiet", () => {
    for (const t of [
      "connector.sync.failed",
      "inbox.mention",
      "chat.room_member_added",
    ]) {
      expect(PUSH_TYPE_RULES).toHaveProperty([t], null);
      expect(classifyPush(t)).toBeNull();
    }
  });

  it("every rule names a real category (or the proposal rule, or null)", () => {
    for (const rule of Object.values(PUSH_TYPE_RULES)) {
      if (rule === null || rule === "blocking-proposal") continue;
      expect(PUSH_CATEGORIES).toContain(rule);
    }
  });
});

describe("preferences", () => {
  it("unset reads as the default, never as off", () => {
    expect(isPushCategoryEnabled(null, "blocking-ask")).toBe(true);
    expect(isPushCategoryEnabled({}, "system")).toBe(false);
    expect(
      isPushCategoryEnabled({ categories: { system: true } }, "system")
    ).toBe(true);
    expect(
      isPushCategoryEnabled(
        { categories: { "blocking-ask": false } },
        "blocking-ask"
      )
    ).toBe(false);
  });

  it("normalize drops unknown categories, non-booleans and bad clocks", () => {
    expect(
      normalizePushPrefs({
        categories: { "blocking-ask": false, nope: true, system: "yes" },
        morningBriefAt: "07:30",
      })
    ).toEqual({ categories: { "blocking-ask": false } });
    expect(normalizePushPrefs("garbage")).toEqual({});
    expect(normalizePushPrefs(null)).toEqual({});
  });

  it("effective list covers every category and marks explicit ones", () => {
    const list = effectivePushCategories({ categories: { mention: false } });
    expect(list.map((c) => c.category)).toEqual([...PUSH_CATEGORIES]);
    const mention = list.find((c) => c.category === "mention")!;
    expect(mention).toMatchObject({ enabled: false, explicit: true });
    expect(list.find((c) => c.category === "blocking-ask")).toMatchObject({
      enabled: true,
      explicit: false,
    });
  });
});

describe("targets", () => {
  it("one slot lands on the ask; none or many land on the session", () => {
    expect(blockingAskTarget("s-1", ["Tone"])).toEqual({
      kind: "owed",
      id: "s-1",
      slot: "Tone",
    });
    expect(blockingAskTarget("s-1", [])).toEqual({
      kind: "session",
      id: "s-1",
    });
    expect(blockingAskTarget("s-1", ["A", "B"])).toEqual({
      kind: "session",
      id: "s-1",
    });
  });
});

describe("quickAnswerFor", () => {
  it("confirm → Yes / No, bound to the ask's fingerprint", () => {
    const a = ask({ mode: "confirm", prompt: "Include < 10 people?" });
    const q = quickAnswerFor(slot, a)!;
    expect(q.category).toBe("ask-confirm");
    expect(q.door).toBe("answer");
    expect(q.askFingerprint).toBe(askFingerprint(a));
    expect(q.actions).toEqual([
      { id: "yes", value: { type: "confirm", confirmed: true } },
      { id: "no", value: { type: "confirm", confirmed: false } },
    ]);
  });

  it("choose with one recommended of ≤ 3 → Use recommended", () => {
    const a = ask({
      mode: "choose",
      options: [
        { label: "Casual", value: "casual", recommended: true },
        { label: "Formal", value: "formal" },
      ],
    });
    const q = quickAnswerFor(slot, a)!;
    expect(q.category).toBe("ask-choose-recommended");
    expect(q.actions[0]!.value).toEqual({
      type: "chip",
      chip: { label: "Casual", value: "casual", recommended: true },
    });
  });

  it("choose WITHOUT a recommendation, with Other…, or with > 3 options opens", () => {
    expect(
      quickAnswerFor(
        slot,
        ask({ mode: "choose", options: [{ label: "A" }, { label: "B" }] })
      )
    ).toBeNull();
    expect(
      quickAnswerFor(
        slot,
        ask({
          mode: "choose",
          allowOther: true,
          options: [{ label: "A", recommended: true }, { label: "B" }],
        })
      )
    ).toBeNull();
    expect(
      quickAnswerFor(
        slot,
        ask({
          mode: "choose",
          options: [
            { label: "A", recommended: true },
            { label: "B" },
            { label: "C" },
            { label: "D" },
          ],
        })
      )
    ).toBeNull();
  });

  it("act → I did it, through the attest door", () => {
    const q = quickAnswerFor(
      slot,
      ask({ mode: "act", steps: ["Rotate key"] })
    )!;
    expect(q).toMatchObject({ category: "ask-act", door: "attest" });
    expect(q.actions).toEqual([{ id: "done" }]);
  });

  it("form, provide and no ask need a screen", () => {
    expect(quickAnswerFor(slot, null)).toBeNull();
    expect(
      quickAnswerFor(
        slot,
        ask({
          mode: "form",
          form: { fields: [{ key: "n", label: "Name", type: "text" }] },
        })
      )
    ).toBeNull();
    expect(
      quickAnswerFor(
        slot,
        ask({ mode: "provide", provide: { kind: "secret", name: "STRIPE" } })
      )
    ).toBeNull();
  });

  it("every action id a quick answer emits is registered in its OS category", () => {
    const asks = [
      ask({ mode: "confirm" }),
      ask({ mode: "choose", options: [{ label: "A", recommended: true }] }),
      ask({ mode: "act" }),
    ];
    for (const a of asks) {
      const q = quickAnswerFor(slot, a)!;
      const registered = PUSH_QUICK_ANSWER_CATEGORIES[q.category].map(
        (x) => x.id
      );
      for (const action of q.actions) expect(registered).toContain(action.id);
    }
  });
});

describe("envelope", () => {
  it("a blocking ask is a NORMAL push (Focus may hold it), threaded and carries its OS category", () => {
    const q = quickAnswerFor(slot, ask({ mode: "confirm" }));
    expect(
      pushEnvelope("blocking-ask", { threadId: "s-1", quickAnswer: q })
    ).toEqual({
      interruptionLevel: "active",
      channelId: "needs-you",
      sound: "default",
      threadId: "s-1",
      categoryId: "ask-confirm",
    });
  });

  it("a passive category makes no sound", () => {
    expect(pushEnvelope("system").sound).toBeNull();
    expect(PUSH_CATEGORY_POLICY.system.level).toBe("passive");
  });

  it("the morning brief pushes under its own passive category, on by default", () => {
    expect(classifyPush("ai.proactive.morning_briefing")).toBe("morning-brief");
    expect(pushEnvelope("morning-brief")).toEqual({
      interruptionLevel: "passive",
      channelId: "quiet",
      sound: null,
    });
    expect(isPushCategoryEnabled({}, "morning-brief")).toBe(true);
    // The other proactive types stay in-app only.
    expect(classifyPush("ai.proactive.weekly_digest")).toBeNull();
  });
});

describe("labels", () => {
  it("every category (derived from PUSH_CATEGORIES) has a name and a hint", () => {
    expect(PUSH_CATEGORIES.length).toBeGreaterThanOrEqual(5);
    for (const c of PUSH_CATEGORIES) {
      const label = resolvePushCategoryLabel(c);
      expect(label.name.trim(), c).not.toBe("");
      expect(label.hint.trim(), c).not.toBe("");
      // Never the humanized token — a real name was written.
      expect(label.name.toLowerCase()).not.toBe(c.replace(/-/g, " "));
    }
    expect(Object.keys(PUSH_CATEGORY_LABELS).sort()).toEqual(
      [...PUSH_CATEGORIES].sort()
    );
  });

  it("an unknown category humanizes, never leaks the raw token", () => {
    expect(resolvePushCategoryLabel("landed-digest")).toEqual({
      name: "Landed digest",
      hint: "",
    });
  });
});

describe("quickAnswerPushBody — the push shows what the buttons answer", () => {
  it("confirm shows its PROMPT even when the slot has a why", () => {
    expect(
      quickAnswerPushBody(
        { label: "Scope", why: "the list is long" },
        ask({ mode: "confirm", prompt: "Include companies under 10 people?" })
      )
    ).toBe("Scope: Include companies under 10 people?");
    expect(
      quickAnswerPushBody(
        { label: "Scope", why: "keep small ones?" },
        ask({ mode: "confirm" })
      )
    ).toBe("Scope: keep small ones?");
  });

  it("choose-recommended names the recommended option", () => {
    const body = quickAnswerPushBody(
      { label: "Tone", why: "casual or formal" },
      ask({
        mode: "choose",
        options: [{ label: "Casual", recommended: true }, { label: "Formal" }],
      })
    );
    expect(body).toBe("Tone: casual or formal\nRecommended: Casual");
  });

  it("choose shows its question when it carries one", () => {
    const body = quickAnswerPushBody(
      { label: "Brumelle decision", why: "good fit, far away" },
      ask({
        mode: "choose",
        prompt: "Pursue or drop Brumelle?",
        options: [{ label: "Pursue", recommended: true }, { label: "Drop" }],
      })
    );
    expect(body).toBe("Pursue or drop Brumelle?\nRecommended: Pursue");
  });

  it("act falls back to its first step; no quick answer ⇒ null", () => {
    expect(
      quickAnswerPushBody(
        { label: "Key" },
        ask({ mode: "act", steps: ["Rotate the key"] })
      )
    ).toBe("Key: Rotate the key");
    expect(
      quickAnswerPushBody(
        { label: "Tone" },
        ask({ mode: "choose", options: [{ label: "A" }, { label: "B" }] })
      )
    ).toBeNull();
  });

  it("hints carry no em dash (UI copy)", () => {
    for (const c of PUSH_CATEGORIES) {
      expect(resolvePushCategoryLabel(c).hint).not.toContain("\u2014");
      expect(resolvePushCategoryLabel(c).name).not.toContain("\u2014");
    }
  });
});

describe("phones", () => {
  const NOW = new Date("2026-10-19T12:00:00Z");
  const daysAgo = (d: number) =>
    new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000).toISOString();
  const row = (over: Partial<PushDeviceRow> = {}): PushDeviceRow => ({
    id: "d1",
    name: "Ada's iPhone",
    platform: "ios",
    appVersion: "1.4.0",
    status: "connected",
    lastSeenAt: daysAgo(1),
    createdAt: daysAgo(200),
    revokedAt: null,
    isThisDevice: false,
    ...over,
  });

  it("reads each status as its state", () => {
    expect(pushDeviceState(row(), NOW)).toBe("on");
    expect(pushDeviceState(row({ status: "disconnected" }), NOW)).toBe("off");
    expect(pushDeviceState(row({ status: "revoked" }), NOW)).toBe("turned-off");
  });

  it("an unknown status reads as off, never as getting pushes", () => {
    expect(pushDeviceState(row({ status: "paused" }), NOW)).toBe("off");
  });

  it("a connected phone unused past the threshold reads not seen", () => {
    expect(
      pushDeviceState(
        row({ lastSeenAt: daysAgo(PUSH_DEVICE_NOT_SEEN_DAYS) }),
        NOW
      )
    ).toBe("on");
    expect(
      pushDeviceState(
        row({ lastSeenAt: daysAgo(PUSH_DEVICE_NOT_SEEN_DAYS + 1) }),
        NOW
      )
    ).toBe("not-seen");
  });

  it("a phone with no last-seen time is never called unused", () => {
    expect(pushDeviceState(row({ lastSeenAt: null }), NOW)).toBe("on");
  });

  it("names a phone after itself, else its platform", () => {
    expect(pushDeviceView(row(), NOW).label).toBe("Ada's iPhone");
    expect(pushDeviceView(row({ name: " " }), NOW).label).toBe("iOS device");
    expect(
      pushDeviceView(row({ name: null, platform: "android" }), NOW)
    ).toMatchObject({ label: "Android device", platform: "Android" });
    expect(pushDeviceView(row({ name: null, platform: null }), NOW).label).toBe(
      "Phone"
    );
  });

  it("offers Stop notifications on everything but a phone already turned off", () => {
    expect(pushDeviceView(row(), NOW).canTurnOff).toBe(true);
    expect(
      pushDeviceView(row({ status: "disconnected" }), NOW).canTurnOff
    ).toBe(true);
    expect(pushDeviceView(row({ status: "revoked" }), NOW).canTurnOff).toBe(
      false
    );
  });

  it("gives each state a tone and plain words", () => {
    expect(pushDeviceView(row(), NOW)).toMatchObject({
      tone: "healthy",
      statusLabel: "On",
    });
    expect(pushDeviceView(row({ lastSeenAt: daysAgo(45) }), NOW)).toMatchObject(
      { tone: "stale", statusLabel: "Not seen lately" }
    );
    expect(pushDeviceView(row({ status: "revoked" }), NOW).explain).toMatch(
      /Only this phone can turn notifications back on/
    );
    expect(PUSH_DEVICE_COPY.turnOffTitle("Ada's iPhone")).toBe(
      "Stop notifications to Ada's iPhone?"
    );
  });

  it("orders this phone first, then by state, then most recently seen", () => {
    const views = [
      row({ id: "off", status: "disconnected", lastSeenAt: daysAgo(2) }),
      row({ id: "old", lastSeenAt: daysAgo(10) }),
      row({ id: "new", lastSeenAt: daysAgo(1) }),
      row({ id: "me", status: "revoked", isThisDevice: true }),
      row({ id: "quiet", lastSeenAt: daysAgo(40) }),
      row({ id: "legacy", lastSeenAt: null, createdAt: daysAgo(5) }),
    ].map((r) => pushDeviceView(r, NOW));
    expect(views.sort(comparePushDevices).map((v) => v.id)).toEqual([
      "me",
      "new",
      "legacy",
      "old",
      "quiet",
      "off",
    ]);
  });
});

describe("pushDeviceFacts", () => {
  const NOW = new Date("2026-10-19T12:00:00Z");
  const daysAgo = (d: number) =>
    new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000).toISOString();
  const row = (over: Partial<PushDeviceRow> = {}): PushDeviceRow => ({
    id: "d1",
    name: "Ada's iPhone",
    platform: "ios",
    appVersion: "1.4.0",
    status: "connected",
    lastSeenAt: daysAgo(1),
    createdAt: daysAgo(200),
    revokedAt: null,
    isThisDevice: false,
    ...over,
  });
  const ago = (d: Date) =>
    `${Math.round((NOW.getTime() - d.getTime()) / 86_400_000)}d ago`;

  it("says this phone, platform, app version and when it was last used", () => {
    expect(
      pushDeviceFacts(
        pushDeviceView(
          row({ isThisDevice: true, lastSeenAt: daysAgo(2) }),
          NOW
        ),
        ago
      )
    ).toBe("This phone · iOS · app 1.4.0 · seen 2d ago");
  });

  it("says when it was added when the app does not report each launch", () => {
    expect(
      pushDeviceFacts(
        pushDeviceView(
          row({ lastSeenAt: null, appVersion: null, createdAt: daysAgo(5) }),
          NOW
        ),
        ago
      )
    ).toBe("iOS · added 5d ago");
  });
});

describe("the delivered digest and the session mute (plan d679e92c C9)", () => {
  it("the digest is its own passive category, outside the daily cap", () => {
    expect(classifyPush("ai.proactive.delivered_digest")).toBe(
      "delivered-digest"
    );
    expect(pushEnvelope("delivered-digest")).toEqual({
      interruptionLevel: "passive",
      channelId: "quiet",
      sound: null,
    });
    expect(isPushCategoryEnabled({}, "delivered-digest")).toBe(true);
    expect(PUSH_CAP_EXEMPT_CATEGORIES).toContain("delivered-digest");
    expect(pushCapExemptTypes()).toContain("ai.proactive.delivered_digest");
    // The morning brief still counts.
    expect(pushCapExemptTypes()).not.toContain("ai.proactive.morning_briefing");
  });

  it("muted sessions are kept as lowercase uuids, once each, the newest kept past the cap", () => {
    const A = "22222222-2222-4222-8222-222222222222";
    const B = "33333333-3333-4333-8333-333333333333";
    expect(
      normalizePushPrefs({
        mutedSessions: [A.toUpperCase(), A, "s-1", 7, null, B],
      })
    ).toEqual({ mutedSessions: [A, B] });
    expect(normalizePushPrefs({ mutedSessions: "nope" })).toEqual({});
    expect(normalizePushPrefs({ mutedSessions: [] })).toEqual({});
    const many = Array.from(
      { length: PUSH_MUTED_SESSIONS_MAX + 5 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`
    );
    const kept = normalizePushPrefs({ mutedSessions: many }).mutedSessions!;
    expect(kept).toHaveLength(PUSH_MUTED_SESSIONS_MAX);
    expect(kept.at(-1)).toBe(many.at(-1));
    expect(kept[0]).toBe(many[5]);
  });

  it("the mute exempts exactly what needs the person, derived from the rules, plus sent-by-you", () => {
    // Every type that classifies as "an agent is blocked on you" is exempt...
    for (const [type, rule] of Object.entries(PUSH_TYPE_RULES)) {
      const category = classifyPush(type, { proposalBlocksOpenSession: true });
      if (
        rule === "blocking-ask" ||
        rule === "decision-blocking" ||
        rule === "blocking-proposal"
      ) {
        expect(PUSH_MUTE_EXEMPT_CATEGORIES).toContain(category);
      }
    }
    expect([...PUSH_MUTE_EXEMPT_CATEGORIES].sort()).toEqual(
      [...PUSH_NEEDS_YOU_CATEGORIES, "sent-by-you"].sort()
    );
    // ...and progress, digests and breakage stay muted.
    for (const c of [
      "late-or-stuck",
      "morning-brief",
      "delivered-digest",
      "mention",
      "work-broke",
      "system",
    ] as const) {
      expect(PUSH_MUTE_EXEMPT_CATEGORIES).not.toContain(c);
    }
  });

  it("isSessionPushMuted reads the list, case-insensitively; nothing muted is never muted", () => {
    const A = "22222222-2222-4222-8222-222222222222";
    expect(isSessionPushMuted({ mutedSessions: [A] }, A.toUpperCase())).toBe(
      true
    );
    expect(isSessionPushMuted({ mutedSessions: [A] }, null)).toBe(false);
    expect(isSessionPushMuted({}, A)).toBe(false);
    expect(isSessionPushMuted(null, A)).toBe(false);
  });
});

describe("push levels (founder decision 9bc9f75c, 2026-11-04)", () => {
  it("only something broke, or an ask due within the hour, breaks through Focus", () => {
    const breaking = PUSH_CATEGORIES.filter(
      (c) => pushInterruptionLevel(c) === "time-sensitive"
    );
    expect(breaking).toEqual(["work-broke"]);
    expect(PUSH_BREAKS_FOCUS_CATEGORIES).toEqual(["work-broke"]);
    expect(pushInterruptionLevel("blocking-ask")).toBe("active");
    expect(pushInterruptionLevel("decision-blocking")).toBe("active");
    expect(pushInterruptionLevel("blocking-ask", { dueSoon: true })).toBe(
      "time-sensitive"
    );
    expect(pushInterruptionLevel("decision-blocking", { dueSoon: true })).toBe(
      "time-sensitive"
    );
    // A deadline does not make news loud: dueSoon counts only for what waits
    // on the person.
    expect(pushInterruptionLevel("mention", { dueSoon: true })).toBe("active");
    expect(pushInterruptionLevel("morning-brief", { dueSoon: true })).toBe(
      "passive"
    );
  });

  it("the envelope carries the level and its Android channel, one channel per level", () => {
    expect(pushEnvelope("work-broke")).toMatchObject({
      interruptionLevel: "time-sensitive",
      channelId: "breaks-focus",
      sound: "default",
    });
    expect(pushEnvelope("blocking-ask", { dueSoon: true })).toMatchObject({
      interruptionLevel: "time-sensitive",
      channelId: "breaks-focus",
    });
    for (const c of PUSH_CATEGORIES) {
      const e = pushEnvelope(c);
      expect(e.channelId).toBe(PUSH_ANDROID_CHANNELS[e.interruptionLevel]);
    }
    expect(new Set(Object.values(PUSH_ANDROID_CHANNELS)).size).toBe(3);
  });

  it("an agent has no push limit unless its person set one", () => {
    expect(normalizeAgentPushDailyLimit(undefined)).toBeNull();
    expect(normalizeAgentPushDailyLimit(null)).toBeNull();
    expect(normalizeAgentPushDailyLimit(0)).toBe(0);
    expect(normalizeAgentPushDailyLimit(2)).toBe(2);
    expect(normalizeAgentPushDailyLimit(-1)).toBeNull();
    expect(normalizeAgentPushDailyLimit(1.5)).toBeNull();
    expect(normalizeAgentPushDailyLimit("2")).toBeNull();
    expect(
      normalizeAgentPushDailyLimit(AGENT_PUSH_DAILY_LIMIT_MAX + 1)
    ).toBeNull();
  });
});
