/** The requests the short window's tests draw, as `proposals.get` sends them. Names are made up. */

export const APP_ID = "https://app.example.com/synap-client.json";
export const REQUEST_ID = "0b000000-0000-4000-8000-000000000011";
const ADA = "0b000000-0000-4000-8000-000000000012";
const SKILL = "0b000000-0000-4000-8000-000000000013";
const CHANNEL = "0b000000-0000-4000-8000-000000000014";
const SPACE = "99999999-9999-4999-8999-999999999999";

const base = {
  id: REQUEST_ID,
  status: "pending",
  workspaceId: SPACE,
  agentUserId: null,
  governanceReason: null,
  createdAt: new Date(Date.now() - 60_000),
  lifetimeHours: null,
  viewerCanReview: true,
  viewerCanReviewReason: "admin",
  revertable: false,
  revisionHistory: [] as unknown[],
};
const app = { name: "Atelier", clientId: APP_ID };

export const TEXT =
  "Bonjour,\n\nLa facture F-2031 est arrivée à échéance le 20 décembre. Pouvez-vous me dire quand elle sera réglée ?\n\nMerci, bonne journée.";

export function emailRequest(
  over: {
    parameters?: Record<string, unknown>;
    send?: Record<string, unknown>;
    data?: Record<string, unknown>;
  } = {}
) {
  return {
    ...base,
    proposalType: "capability.run",
    targetType: "capability",
    targetId: SKILL,
    data: {
      skillId: SKILL,
      verbId: "gmail_send",
      workspaceId: SPACE,
      summary: "Send message to Ada Lovelace",
      connectionSelector: null,
      reviewedKeys: {},
      parameters: {
        to: "ada@exemple.fr",
        subject: "Facture F-2031",
        body: TEXT,
        ...over.parameters,
      },
      ...over.data,
    },
    request: { data: {} },
    review: { changes: [] },
    confirm: {
      app,
      send: {
        via: "tool" as const,
        fields: { to: "to", subject: "subject", text: "body" },
        account: "grace@exemple.fr",
        recipientName: "Ada Lovelace",
        firstTo: [] as string[],
        ...over.send,
      },
    },
  };
}

export function messageRequest(
  over: {
    data?: Record<string, unknown>;
    send?: Record<string, unknown>;
    outbound?: Record<string, unknown>;
  } = {}
) {
  return {
    ...base,
    proposalType: "messaging.external.send",
    targetType: "messaging",
    targetId: CHANNEL,
    data: {
      threadId: null,
      channelId: CHANNEL,
      entityId: ADA,
      provider: "whatsapp",
      platform: "whatsapp",
      accountId: "acc-1",
      draftedBy: null,
      workspaceId: SPACE,
      summary: "Send a WhatsApp message to Ada Lovelace",
      body: TEXT,
      ...over.data,
    },
    request: { data: {} },
    review: {
      changes: [],
      outbound: {
        serviceId: "whatsapp",
        name: "WhatsApp",
        host: null,
        account: { label: "Grace (+33 6 12)" },
        recipient: {
          name: "Ada Lovelace",
          ref: { kind: "entity" as const, id: ADA },
        },
        ...over.outbound,
      },
    },
    confirm: {
      app,
      send: {
        via: "conversation" as const,
        recipientId: ADA,
        phone: "+33612345678",
        first: false,
        ...over.send,
      },
    },
  };
}

export function deleteRequest(
  over: {
    targetType?: "entity" | "document";
    removal?: Record<string, unknown>;
    days?: number | null;
  } = {}
) {
  const targetType = over.targetType ?? "entity";
  return {
    ...base,
    revertable: true,
    proposalType: "delete",
    targetType,
    targetId: ADA,
    data: { data: { id: ADA }, changeType: "delete", targetType },
    request: { data: { id: ADA }, changeType: "delete", targetType },
    review: {
      changes: [],
      removal: {
        name: "Devis D-118",
        kind: targetType === "document" ? "document" : "note",
        recoverable: true,
        ...(targetType === "entity"
          ? {
              entityId: ADA,
              propertyCount: 6,
              relationCount: 4,
              hasDocument: true,
              roles: [],
            }
          : {}),
        ...over.removal,
      },
    },
    confirm: {
      app,
      restore: { days: over.days === undefined ? null : over.days },
    },
  };
}
