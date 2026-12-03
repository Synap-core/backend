/**
 * Synap AI in pod admin Agents (founder, 3 Dec 2026: "the UI don't show me
 * all those permissions, we need to consolidate this on pod-admin"). RENDERED
 * (react-dom/server; pod-admin's vitest runs in node) over a tRPC stub that
 * records every query's input, so the assertions are about which holder the
 * page READS, not about a shape it declares.
 *
 * Pinned:
 *  - Agents lists the person's Synap AI first, named "Synap AI", once (its
 *    roster row, named by a generated address, is lifted out);
 *  - its page reads and changes ITS KEY's grant (decision 9bd40dfc: a turn
 *    reads under that one grant), never the agent's limits;
 *  - Change opens the key editor on that same key (saved through
 *    `apiKeys.setGrants`, the one writer);
 *  - the editor offers a row for EVERY family of the grant catalog (derived
 *    from `GRANT_SUBJECT_CATALOG`, itself pinned to the access layer's read
 *    subjects by the api tripwire `grant-catalog-coverage`), and the space
 *    limit.
 * NOT covered: a click (no DOM here); the save itself is `KeyPermissionsModal`
 * (`key-edit-model.test.ts` pins what it sends).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

const h = vi.hoisted(() => ({
  id: "11111111-1111-4111-8111-111111111111",
  answers: new Map<string, unknown>(),
  /** Every `useQuery` call: its path and input. */
  reads: [] as Array<{ path: string; input: unknown }>,
  /** The props the key editor was opened with. */
  editor: [] as Array<Record<string, unknown>>,
  /** Open the Synap AI editor on render (no click in node). */
  choosing: false,
}));

vi.mock("../../../../lib/trpc", () => {
  const leaf = (path: string): unknown =>
    new Proxy(() => undefined, {
      get(_t, key: string) {
        if (key === "useQuery") {
          return (input: unknown) => {
            h.reads.push({ path, input });
            const data = h.answers.get(path);
            return {
              data,
              isLoading: false,
              isSuccess: data !== undefined,
              isError: false,
              error: null,
              refetch: () => undefined,
            };
          };
        }
        if (key === "useMutation") {
          return () => ({ mutate: vi.fn(), isPending: false });
        }
        if (key === "useUtils") return () => leaf("utils");
        return leaf(path ? `${path}.${key}` : key);
      },
    });
  return { trpc: leaf("") };
});

vi.mock("next/navigation", () => ({
  useParams: () => ({ id: h.id }),
  useRouter: () => ({ replace() {}, push() {} }),
  usePathname: () => "/agents",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../lib/exit-link", () => ({
  ExitLink: ({ label }: { label: string }) => <span>{label}</span>,
}));
vi.mock("../../../_lib/object/use-reauth", () => ({
  useReauthOnUnauthorized: () => undefined,
}));
// The editor is a modal (it draws nothing in node): record what it was given.
vi.mock("../../keys/_lib/key-permissions-modal", () => ({
  KeyPermissionsModal: (props: Record<string, unknown>) => {
    h.editor.push(props);
    return <div data-testid="key-editor">{String(props.keyId)}</div>;
  },
}));
// `SynapAiAccess` opens its editor from a click; in node, open it on render.
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const useState = ((init: unknown) =>
    init === false && h.choosing
      ? [true, () => undefined]
      : actual.useState(init)) as typeof actual.useState;
  return { ...actual, default: { ...actual, useState }, useState };
});

import AgentsPage from "../page";
import AgentPage from "../[id]/page";
import { SynapAiAccess } from "../../../_lib/access/synap-ai-access";
import { KeySections } from "../../keys/_lib/key-sections";
import {
  EVERY_KIND_ROW_LABEL,
  GRANT_SUBJECT_CATALOG,
  grantActionLabel,
  grantSubjectLabel,
  isKindQualifiedGrantSubject,
} from "@synap-core/types/grants";

const ME = "44444444-4444-4444-8444-444444444444";
const KEY = "e34d39dc-a912-4fec-86aa-d3b7affd1f7c";
const OTHER = "55555555-5555-4555-8555-555555555555";
const ADDRESS = "agent-orchestrator-11111111@synap.agent";

function answer() {
  h.reads.length = 0;
  h.editor.length = 0;
  h.choosing = false;
  h.answers.clear();
  h.answers.set("users.me", { id: ME });
  h.answers.set("workspaces.listPodMembers", [
    { id: ME, name: "Ada Lovelace", email: "ada@example.com" },
  ]);
  h.answers.set("synapAi.status", {
    connected: true,
    paused: false,
    keyId: KEY,
    agentUserId: h.id,
    grants: [{ permissions: ["entity.*.read"], workspaceIds: null }],
  });
  h.answers.set("agentUsers.list", [
    {
      id: h.id,
      name: null,
      email: ADDRESS,
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "system",
      direction: "house",
      isPersonalAgent: true,
      createdByUserId: ME,
      hostComputer: null,
      // As `agentUsers.list` sends it: never paused, its owner may pause it.
      pausedAt: null,
      viewerCanDisconnect: true,
    },
    {
      id: OTHER,
      name: "Build worker",
      lastSeenAt: null,
      host: null,
      activeKeys: 1,
      pendingKeys: 0,
      revokedKeys: 0,
      origin: "cli",
      createdByUserId: ME,
      hostComputer: null,
    },
  ]);
}

const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");

const holdersRead = () =>
  h.reads
    .filter((r) => r.path === "access.forHolder")
    .map((r) => r.input as { kind: string; id: string });

describe("Agents: the person's Synap AI comes first, as Synap AI", () => {
  it("names it Synap AI once, never by its generated address, above the others", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentsPage />));
    expect(page).toContain("Your Synap AI");
    expect(page.match(/Synap AI\b/g)?.length).toBeGreaterThanOrEqual(2);
    expect(page).not.toContain(ADDRESS);
    expect(page.indexOf("Your Synap AI")).toBeLessThan(
      page.indexOf("Build worker")
    );
  });

  it("its row reads its KEY's access (the one grant a turn reads under)", () => {
    answer();
    renderToStaticMarkup(<AgentsPage />);
    expect(holdersRead()).toContainEqual({ kind: "key", id: KEY });
  });
});

describe("/agents/[id] for Synap AI: what it may do is its key's grant", () => {
  it("is titled Synap AI, and reads its key, never the agent's limits", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).toContain("Synap AI");
    expect(page).not.toContain(ADDRESS);
    expect(holdersRead()).toContainEqual({ kind: "key", id: KEY });
    expect(holdersRead()).not.toContainEqual({ kind: "agent", id: h.id });
  });

  it("offers no duty, computer move or disconnect: pause is how it stops", () => {
    answer();
    const page = text(renderToStaticMarkup(<AgentPage />));
    expect(page).not.toMatch(/\bDisconnect\b|\bDuty\b|Move to a computer/);
    expect(page).toMatch(/\bPause\b/);
  });

  it("any other agent keeps its own access section (agent holder)", () => {
    answer();
    h.id = OTHER;
    try {
      renderToStaticMarkup(<AgentPage />);
      expect(holdersRead()).toContainEqual({ kind: "agent", id: OTHER });
      expect(holdersRead()).not.toContainEqual({ kind: "key", id: KEY });
    } finally {
      h.id = "11111111-1111-4111-8111-111111111111";
    }
  });

  it("Change opens the key editor on THAT key (saved through apiKeys.setGrants)", () => {
    answer();
    h.choosing = true;
    const html = renderToStaticMarkup(<SynapAiAccess keyId={KEY} />);
    expect(html).toContain('data-testid="key-editor"');
    expect(h.editor).toHaveLength(1);
    expect(h.editor[0]).toMatchObject({
      keyId: KEY,
      keyName: "Synap AI",
      confinedSpaceId: null,
    });
  });
});

describe("the editor offers every family, and the space limit", () => {
  const draft = { name: "", uses: [], grant: { permissions: [] } };
  const html = renderToStaticMarkup(
    <KeySections
      sections={["access", "where"]}
      draft={draft}
      onChange={() => undefined}
      kinds={[]}
      spaces={[{ id: "ws-1", name: "Builder" }]}
      projects={[]}
    />
  );

  it("draws a Read box for every catalog family (non-vacuity: the catalog is the access layer's)", () => {
    const families = GRANT_SUBJECT_CATALOG.filter((s) =>
      s.actions.includes("read")
    );
    expect(families.length).toBeGreaterThanOrEqual(30);
    const missing = families
      .map((s) =>
        isKindQualifiedGrantSubject(s.subject)
          ? EVERY_KIND_ROW_LABEL
          : grantSubjectLabel(s.subject)
      )
      .filter(
        (label) =>
          !html.includes(`aria-label="${grantActionLabel("read")} ${label}"`)
      );
    expect(missing).toEqual([]);
  });

  it("includes the families a Synap AI turn was refused (track: Goals)", () => {
    const refused = [
      "project",
      "session",
      "track",
      "proposal",
      "document",
      "relation",
      "preference",
    ];
    for (const subject of refused)
      expect(html, subject).toContain(
        `aria-label="Read ${grantSubjectLabel(subject)}"`
      );
    expect(grantSubjectLabel("track")).toBe("Goals");
    expect(html).toContain(`aria-label="Create Goals"`);
  });

  it("offers the space limit beside them", () => {
    const page = text(html);
    expect(page).toContain("Spaces");
    expect(page).toContain("Builder");
  });
});
