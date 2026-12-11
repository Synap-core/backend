/**
 * An entity's header holds Share where Export was (founder, 11 Dec 2026):
 * when the entity has a body document, ONE Share whose link is the entity's
 * own page (also when it is drawn in the beside panel, whose address is
 * another page's) and whose Download section copies that body; no body, no
 * Share (the header gains no control). Driven through the REAL `EntityView`
 * with a frame that keeps the header it is handed; the entity's read is
 * faked, the header's own derivations are not.
 */
import { describe, expect, it, vi } from "vitest";
import { isValidElement, type ReactElement, type ReactNode } from "react";

const ID = "11111111-1111-4111-8111-111111111111";
const h = vi.hoisted(() => ({ documentId: null as string | null }));

vi.mock("./entity-body", async (importOriginal) => {
  const real = await importOriginal<typeof import("./entity-body")>();
  return {
    ...real,
    useEntityRead: () => ({
      query: { isLoading: false, error: null, refetch() {} },
      data: {
        entity: {
          id: "11111111-1111-4111-8111-111111111111",
          title: "Ship the onboarding",
          profileSlug: "task",
          workspaceId: null,
          documentId: h.documentId,
          properties: {},
        },
        profile: { slug: "task", displayName: "Task" },
        effectiveProperties: [],
      },
      next: null,
    }),
    entityHeaderStatus: () => null,
  };
});

vi.mock("../../_lib/object/proposed/proposed-changes", () => ({
  useProposedChanges: () => ({ open: null }),
  ProposedChangesDoor: ({ children }: { children?: ReactNode }) => children,
}));

import { EntityView } from "./entity-view";
import { ShareMenu } from "../../_lib/object/share/share-menu";
import type { ObjectPageProps } from "../../_lib/object/object-page";
import { objectPage } from "../../_lib/object/content/markdown-model";

function headerOf(): ObjectPageProps["header"] {
  const kept: { header?: ObjectPageProps["header"] } = {};
  EntityView({
    id: ID,
    frame: {
      loading: () => null,
      failure: () => null,
      object: (props) => {
        kept.header = props.header;
        return null;
      },
    },
  });
  return kept.header!;
}

describe("an entity's header: Share where Export was", () => {
  it("a body document: ONE Share, its link the entity's own page, its copy of that body", () => {
    h.documentId = "doc1";
    const actions = headerOf().secondaryActions;
    expect(isValidElement(actions)).toBe(true);
    const el = actions as ReactElement<{ documentId: string; path: string }>;
    expect(el.type).toBe(ShareMenu);
    expect(el.props).toEqual({
      documentId: "doc1",
      path: objectPage("entity", ID),
    });
    expect(el.props.path).toContain(`/open/entity/${ID}`);
  });

  it("no body document: no Share (and no Export): the header gains no control", () => {
    h.documentId = null;
    expect(headerOf().secondaryActions).toBeUndefined();
  });
});
