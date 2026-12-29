/**
 * A deck saved from its frame (`save_slides`, frame contract 66): it reaches
 * the ONE save door as the person, and only for the document the frame was
 * opened on. What the pod said is what the editor reads: the new revision, or
 * that the slides changed since.
 */
import { describe, expect, it } from "vitest";
import type { CellFrameWriteRequest } from "@synap-core/types/cell-bridge";
import { NOT_THIS_DECK, NOT_THIS_PAGE, writeForFrame } from "./bridge-writes";
import type { BridgeClient } from "./html-bridge-reads";

const DECK = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const payload = {
  documentId: DECK,
  baseRevision: 3,
  deck: { kind: "slides" },
};
const request = {
  op: "save_slides",
  payload,
  viewContext: { typeKey: "cell:synap-renderers:slides" },
  source: "user",
  lens: { workspaceId: null, projectId: null },
} as unknown as CellFrameWriteRequest;

function pod(answer: () => Promise<{ revision: number }>) {
  const asked: unknown[] = [];
  const client = {
    documents: {
      saveSlides: {
        mutate: (input: unknown) => {
          asked.push(input);
          return answer();
        },
      },
    },
  } as unknown as BridgeClient;
  return { client, asked };
}

describe("save_slides", () => {
  it("saves the deck of the frame's own document and answers its revision", async () => {
    const { client, asked } = pod(async () => ({ revision: 4 }));
    expect(await writeForFrame(client, request, { documentId: DECK })).toEqual({
      status: "approved",
      data: { revision: 4 },
    });
    expect(asked).toEqual([payload]);
  });

  it("sends nothing for another document, nor for a frame opened on none", async () => {
    const { client, asked } = pod(async () => ({ revision: 4 }));
    for (const documentId of [OTHER, null, undefined])
      expect(await writeForFrame(client, request, { documentId })).toEqual({
        status: "denied",
        error: NOT_THIS_DECK,
        code: "FORBIDDEN",
      });
    expect(asked).toEqual([]);
  });

  it("says the slides changed since, apart from any other failure", async () => {
    const failing = (code: string) =>
      pod(async () => {
        throw Object.assign(new Error("Changed."), { data: { code } });
      }).client;
    expect(
      await writeForFrame(failing("CONFLICT"), request, { documentId: DECK })
    ).toMatchObject({ status: "denied", data: { result: "conflict" } });
    await expect(
      writeForFrame(failing("INTERNAL_SERVER_ERROR"), request, {
        documentId: DECK,
      })
    ).rejects.toThrow("Changed.");
  });
});

describe("save_page (frame contract 67)", () => {
  const page = { documentId: DECK, baseRevision: 3, page: { kind: "page" } };
  const asPage = {
    ...request,
    op: "save_page",
    payload: page,
  } as unknown as CellFrameWriteRequest;
  const podOf = (answer: () => Promise<{ revision: number }>) => {
    const asked: unknown[] = [];
    const client = {
      documents: {
        savePageLayout: {
          mutate: (input: unknown) => {
            asked.push(input);
            return answer();
          },
        },
      },
    } as unknown as BridgeClient;
    return { client, asked };
  };

  it("reaches the page's own door, for the frame's own document alone", async () => {
    const { client, asked } = podOf(async () => ({ revision: 4 }));
    expect(await writeForFrame(client, asPage, { documentId: OTHER })).toEqual({
      status: "denied",
      error: NOT_THIS_PAGE,
      code: "FORBIDDEN",
    });
    expect(asked).toEqual([]);
    expect(await writeForFrame(client, asPage, { documentId: DECK })).toEqual({
      status: "approved",
      data: { revision: 4 },
    });
    expect(asked).toEqual([page]);
  });

  it("says the page changed since", async () => {
    const { client } = podOf(async () => {
      throw Object.assign(new Error("Changed."), {
        data: { code: "CONFLICT" },
      });
    });
    expect(
      await writeForFrame(client, asPage, { documentId: DECK })
    ).toMatchObject({ status: "denied", data: { result: "conflict" } });
  });
});
