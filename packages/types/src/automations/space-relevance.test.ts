/**
 * `reactionUsedIn`: THE rule of whether a space's views list an automation.
 * Each row rules out one wrong rule: "every pod-level automation is used
 * everywhere" (the map before), "a kind usable here is a kind declared
 * here", "a flow's steps say what it watches", "any filter operator names a
 * kind".
 */
import { describe, expect, it } from "vitest";
import {
  reactionScopeIds,
  reactionUsedIn,
  reactionWatchedKinds,
  type ReactionDecl,
  type SpaceFacts,
} from "./index.js";

const BORDEAUX = "11111111-1111-4111-8111-111111111111";
const ELSEWHERE = "22222222-2222-4222-8222-222222222222";
const PROJECT_HERE = "33333333-3333-4333-8333-333333333333";
const PROJECT_THERE = "44444444-4444-4444-8444-444444444444";
const ENTITY_HERE = "55555555-5555-4555-8555-555555555555";
const CHANNEL_HERE = "66666666-6666-4666-8666-666666666666";

const facts: SpaceFacts = {
  workspaceId: BORDEAUX,
  declaredKinds: new Set(["soiree", "venue"]),
  homedProjectIds: new Set([PROJECT_HERE]),
  homedEntityIds: new Set([ENTITY_HERE]),
  homedChannelIds: new Set([CHANNEL_HERE]),
};

const podLevel = (o: Partial<ReactionDecl>): ReactionDecl => ({
  workspaceId: null,
  status: "active",
  triggerType: "event",
  ...o,
});

describe("reactionUsedIn", () => {
  it("a space's OWN automation is always used; another space's never", () => {
    expect(
      reactionUsedIn({ workspaceId: BORDEAUX, triggerType: "cron" }, facts)
    ).toBe("home");
    expect(
      reactionUsedIn(
        { workspaceId: BORDEAUX, triggerType: "manual", status: "archived" },
        facts
      )
    ).toBe("home");
    expect(
      reactionUsedIn(
        {
          workspaceId: ELSEWHERE,
          triggerConfig: { filters: { profileSlug: "soiree" } },
        },
        facts
      )
    ).toBeNull();
  });

  it("a pod-level one is used when its trigger watches a DECLARED kind (literal, $eq, $in, capture filter, flow trigger)", () => {
    for (const triggerConfig of [
      { filters: { profileSlug: "soiree" } },
      { filters: { profileSlug: { $eq: "venue" } } },
      { filters: { profileSlug: { $in: ["person", "soiree"] } } },
      { profileSlug: "soiree" },
    ])
      expect(reactionUsedIn(podLevel({ triggerConfig }), facts)).toBe("kind");
    expect(
      reactionUsedIn(
        podLevel({
          triggerConfig: {},
          flowTriggerConfig: { filters: { profileSlug: "soiree" } },
        }),
        facts
      )
    ).toBe("kind");
  });

  it("a kind the space does not declare, or an operator that names no fixed kind, is not used", () => {
    for (const triggerConfig of [
      { filters: { profileSlug: "person" } },
      { filters: { profileSlug: { $ne: "soiree" } } },
      { filters: { profileSlug: { $eq: "soiree", $ne: "x" } } },
      { filters: { profileSlug: ["soiree"] } },
      { filters: { title: "soiree" } },
    ])
      expect(reactionUsedIn(podLevel({ triggerConfig }), facts)).toBeNull();
  });

  it("never reads the flow's steps", () => {
    const decl = {
      ...podLevel({ triggerConfig: { eventPattern: "entities.created" } }),
      flowDefinition: {
        nodes: [
          {
            type: "condition",
            data: {
              filters: { profileSlug: "soiree" },
              projectId: PROJECT_HERE,
            },
          },
        ],
      },
    } as ReactionDecl;
    expect(reactionUsedIn(decl, facts)).toBeNull();
  });

  it("a pod-level one scoped to a project, an entity or a channel homed in the space is used; homed elsewhere is not", () => {
    expect(
      reactionUsedIn(
        podLevel({ triggerConfig: { projectId: PROJECT_HERE } }),
        facts
      )
    ).toBe("scope");
    expect(
      reactionUsedIn(
        podLevel({ triggerConfig: { entityId: ENTITY_HERE } }),
        facts
      )
    ).toBe("scope");
    expect(
      reactionUsedIn(
        podLevel({ flowTriggerConfig: { channelId: CHANNEL_HERE } }),
        facts
      )
    ).toBe("scope");
    expect(
      reactionUsedIn(
        podLevel({ triggerConfig: { projectId: PROJECT_THERE } }),
        facts
      )
    ).toBeNull();
  });

  it("cron, manual and webhook rules with no kind, and an archived pod-level rule, belong to the pod view", () => {
    for (const decl of [
      podLevel({
        triggerType: "cron",
        triggerConfig: { expression: "0 9 * * *" },
      }),
      podLevel({ triggerType: "manual" }),
      podLevel({
        triggerType: "webhook",
        triggerConfig: { webhookSource: { name: "stripe" } },
      }),
      podLevel({
        status: "archived",
        triggerConfig: { filters: { profileSlug: "soiree" } },
      }),
    ])
      expect(reactionUsedIn(decl, facts)).toBeNull();
  });

  it("reads the watched kinds and the scope from the trigger only", () => {
    const decl = podLevel({
      triggerConfig: {
        filters: { profileSlug: { $in: ["a", "b", 3] } },
        projectId: PROJECT_HERE,
      },
      flowTriggerConfig: { profileSlug: "c", channelId: CHANNEL_HERE },
    });
    expect(reactionWatchedKinds(decl)).toEqual(["a", "b", "c"]);
    expect(reactionScopeIds(decl)).toEqual({
      projectIds: [PROJECT_HERE],
      entityIds: [],
      channelIds: [CHANNEL_HERE],
    });
  });
});
