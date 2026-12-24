/**
 * The rules of the file attached to the pod's one input and of dictating
 * into it (`attach-model.ts`, `voice-model.ts`): what may ride, what each
 * door's refusal says, when the microphone is drawn, and what a route that
 * carried a file answers.
 *
 * Not covered: picking a file, recording and the two doors themselves (no
 * browser and no pod here): dogfood.
 */
import { describe, expect, it } from "vitest";

import {
  ATTACH_MAX_BYTES,
  ATTACH_MAX_WORDS,
  attachmentMime,
  attachmentProblem,
  base64OfDataUrl,
  sessionFileLanding,
  uploadRefusal,
  uploadSessionFile,
} from "./attach-model";
import { en } from "./copy";
import { intentRows, keepOutcome, sessionFileOutcome } from "./routes-model";
import {
  micShown,
  recordingFileName,
  recordingProblem,
  recordingRefusal,
  transcribeRefusal,
  transcriptOf,
  VOICE_MAX_BYTES,
  voiceDoorStatus,
  withDictation,
} from "./voice-model";

/** Every sentence a person can be told names no other app to go to. */
const ELSEWHERE = /synap app|desktop|browser app|relay|on your phone/i;

describe("a file picked for the input", () => {
  it("rides when it has bytes and is within the limit", () => {
    expect(attachmentProblem({ name: "a.pdf", size: 1 })).toBeNull();
    expect(
      attachmentProblem({ name: "a.pdf", size: ATTACH_MAX_BYTES })
    ).toBeNull();
  });

  it("a file over the limit is refused with the limit in words", () => {
    const why = attachmentProblem({
      name: "film.mov",
      size: ATTACH_MAX_BYTES + 1,
    });
    expect(why).toEqual({
      key: "attach.tooLarge",
      vars: { name: "film.mov", limit: ATTACH_MAX_WORDS },
    });
    // The sentence itself says the limit: its placeholder is in the copy.
    expect(en["attach.tooLarge"]).toContain("{limit}");
    expect(ATTACH_MAX_WORDS).toBe(`${ATTACH_MAX_BYTES / 1024 / 1024} MB`);
  });

  it("the limit fits the note door's base64 cap (7,000,000 characters)", () => {
    expect(Math.ceil(ATTACH_MAX_BYTES / 3) * 4).toBeLessThanOrEqual(7_000_000);
  });

  it("an empty file is refused", () => {
    expect(attachmentProblem({ name: "x", size: 0 })?.key).toBe("attach.empty");
  });

  it("an unknown type is sent as plain bytes; a data URL gives its base64", () => {
    expect(attachmentMime({ type: "" })).toBe("application/octet-stream");
    expect(attachmentMime({ type: "image/png" })).toBe("image/png");
    expect(base64OfDataUrl("data:image/png;base64,QUJD")).toBe("QUJD");
    expect(base64OfDataUrl("not a data url")).toBe("");
  });
});

describe("the upload door's refusals", () => {
  it("each status has its own words, and a too-large one says the limit", () => {
    expect(uploadRefusal(401).key).toBe("attach.refused.signIn");
    expect(uploadRefusal(403).key).toBe("attach.refused.space");
    expect(uploadRefusal(413)).toEqual({
      key: "attach.refused.size",
      vars: { limit: ATTACH_MAX_WORDS },
    });
    expect(uploadRefusal(415).key).toBe("attach.refused.type");
    expect(uploadRefusal(500).key).toBe("attach.refused.other");
    expect(uploadRefusal(0).key).toBe("attach.refused.other");
  });

  it("no sentence about a file or a recording sends the person to another app", () => {
    const said = Object.entries(en).filter(
      ([key]) =>
        key.startsWith("attach.") ||
        key.startsWith("voice.") ||
        key.startsWith("route.keepFile.") ||
        key.startsWith("route.session.file")
    );
    expect(said.length).toBeGreaterThan(20);
    for (const [key, words] of said) {
      expect(ELSEWHERE.test(words), key).toBe(false);
    }
  });
});

describe("a session's file", () => {
  it("lands in the session's own space and room", () => {
    expect(sessionFileLanding({ workspaceId: "w1", channelId: "c1" })).toEqual({
      ok: true,
      workspaceId: "w1",
      channelId: "c1",
    });
  });

  it("a session in no space has nowhere to keep it: no space is guessed", () => {
    expect(sessionFileLanding({ workspaceId: null, channelId: "c1" })).toEqual({
      ok: false,
    });
    expect(sessionFileLanding({})).toEqual({ ok: false });
  });

  it("is sent to the upload door with the space and the room", async () => {
    const calls: Array<{ url: string; body: FormData; credentials?: string }> =
      [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({
        url,
        body: init.body as FormData,
        credentials: init.credentials,
      });
      return new Response(JSON.stringify({ entityId: "file-1" }), {
        status: 200,
      });
    }) as unknown as typeof fetch;
    const sent = await uploadSessionFile({
      podUrl: "https://pod.example/",
      file: new Blob(["abc"], { type: "text/plain" }),
      fileName: "a.txt",
      workspaceId: "w1",
      channelId: "c1",
      fetchImpl,
    });
    expect(sent).toEqual({ ok: true, fileId: "file-1" });
    expect(calls[0]?.url).toBe("https://pod.example/api/files/upload");
    expect(calls[0]?.credentials).toBe("include");
    expect(calls[0]?.body.get("workspaceId")).toBe("w1");
    expect(calls[0]?.body.get("channelId")).toBe("c1");
    expect((calls[0]?.body.get("file") as File).name).toBe("a.txt");
  });

  it("a refusal, a network failure and an unreadable reply are failed uploads", async () => {
    const answer = (res: Response | Error) =>
      (async () => {
        if (res instanceof Error) throw res;
        return res;
      }) as unknown as typeof fetch;
    const send = (fetchImpl: typeof fetch) =>
      uploadSessionFile({
        podUrl: "https://pod.example",
        file: new Blob(["abc"]),
        fileName: "a.txt",
        workspaceId: "w1",
        channelId: null,
        fetchImpl,
      });
    expect(await send(answer(new Response("{}", { status: 413 })))).toEqual({
      ok: false,
      status: 413,
    });
    expect(await send(answer(new Error("offline")))).toEqual({
      ok: false,
      status: 0,
    });
    expect(await send(answer(new Response("<html>", { status: 200 })))).toEqual(
      { ok: false, status: 0 }
    );
  });

  it("a session whose file went is landed on; one whose file did not is said, with its door", () => {
    expect(sessionFileOutcome("s1", { ok: true, fileId: "f" })).toEqual({
      kind: "go",
      to: { object: "session", id: "s1" },
    });
    expect(sessionFileOutcome("s1", { ok: false, status: 413 })).toEqual({
      kind: "said",
      tone: "fail",
      kept: true,
      message: { key: "route.session.fileFailed" },
      detailWords: uploadRefusal(413),
      door: {
        key: "route.door.session",
        to: { object: "session", id: "s1" },
      },
    });
    expect(sessionFileOutcome("s1", "no-space")).toMatchObject({
      kind: "said",
      tone: "fail",
      kept: true,
      message: { key: "route.session.fileNoSpace" },
      door: { to: { object: "session", id: "s1" } },
    });
  });
});

describe("a note kept with a file", () => {
  const created = [{ entityId: "n1" }];
  const noteDoor = {
    key: "route.door.note",
    to: { object: "entity", id: "n1" },
  };

  it("says the file is with it only when the door stored it", () => {
    expect(
      keepOutcome(
        { status: "applied", created, sourceFile: { status: "stored" } },
        true
      )
    ).toEqual({
      kind: "said",
      tone: "ok",
      message: { key: "route.keepFile.done" },
      door: noteDoor,
    });
  });

  it("a file that waits for approval is said as waiting, with the request's door", () => {
    expect(
      keepOutcome(
        {
          status: "applied",
          created,
          sourceFile: { status: "proposed", proposalId: "p1" },
        },
        true
      )
    ).toEqual({
      kind: "said",
      tone: "wait",
      message: { key: "route.keepFile.proposed" },
      door: {
        key: "route.door.request",
        to: { object: "proposal", id: "p1" },
      },
    });
  });

  it("a refused, failed or unreported file is never said as kept with the note", () => {
    expect(
      keepOutcome(
        {
          status: "applied",
          created,
          sourceFile: { status: "denied", reason: "Not allowed here." },
        },
        true
      )
    ).toEqual({
      kind: "said",
      tone: "fail",
      kept: true,
      message: { key: "route.keepFile.denied" },
      detail: "Not allowed here.",
      door: noteDoor,
    });
    for (const sourceFile of [{ status: "failed" }, undefined]) {
      expect(
        keepOutcome({ status: "applied", created, sourceFile }, true)
      ).toMatchObject({
        tone: "fail",
        kept: true,
        message: { key: "route.keepFile.failed" },
      });
    }
  });

  it("a note that waits for approval says its file waits with it", () => {
    expect(
      keepOutcome({ status: "proposed", created: [], proposalId: "p" }, true)
    ).toMatchObject({
      tone: "wait",
      message: { key: "route.keep.proposedFile" },
    });
  });

  it("without a file the answer is the plain one, whatever the door adds", () => {
    expect(
      keepOutcome({
        status: "applied",
        created,
        sourceFile: { status: "failed" },
      })
    ).toMatchObject({ tone: "ok", message: { key: "route.keep.done" } });
  });
});

describe("the list with a file attached", () => {
  it("offers no find row and no process, whatever the pod found: only the routes that carry it", () => {
    const rows = intentRows({
      typed: "crm",
      find: ["a", "b"],
      findKey: (r: string) => r,
      // A process the words match strongly: it has no door for a file.
      process: {
        id: "p1",
        name: "Build a list",
        reason: "",
        scope: "session",
        runsWithoutSubject: true,
        workspaceId: null,
        params: [],
        signals: [],
      },
      attached: true,
      sessionHoldsFile: true,
    });
    expect(rows.map((r) => r.kind)).toEqual(["session", "note"]);
  });
});

describe("whether the microphone is drawn", () => {
  it("only when the door says it is configured and the browser records", () => {
    expect(micShown({ state: "answered", available: true }, true)).toBe(true);
  });

  it("an unconfigured door draws none (200 `available: false`, or the 503 a refusal carries)", () => {
    expect(micShown({ state: "answered", available: false }, true)).toBe(false);
    expect(
      micShown(
        voiceDoorStatus(false, { code: "transcription_not_configured" }),
        true
      )
    ).toBe(false);
  });

  it("a status still loading or one that failed draws none", () => {
    expect(micShown({ state: "loading" }, true)).toBe(false);
    expect(micShown({ state: "failed" }, true)).toBe(false);
  });

  it("a browser that cannot record draws none", () => {
    expect(micShown({ state: "answered", available: true }, false)).toBe(false);
  });

  it("reads the status door's reply; a reply with no verdict is a failed read", () => {
    expect(
      voiceDoorStatus(true, { available: true, model: "m", provider: "p" })
    ).toEqual({ state: "answered", available: true });
    expect(
      voiceDoorStatus(true, { available: false, reason: "is_route_missing" })
    ).toEqual({ state: "answered", available: false });
    expect(
      voiceDoorStatus(true, { available: false, reason: "cloud_off" })
    ).toEqual({ state: "answered", available: false, cloudOff: true });
    expect(voiceDoorStatus(true, {})).toEqual({ state: "failed" });
    expect(voiceDoorStatus(true, null)).toEqual({ state: "failed" });
    expect(voiceDoorStatus(false, { available: true })).toEqual({
      state: "failed",
    });
  });

  it("carries the pod's engines and the one in use; engines it could not read stay unknown", () => {
    const groq = {
      id: "provider:groq",
      kind: "provider",
      label: "Groq",
      where: "cloud",
      privacy: {
        leavesPod: true,
        reachesThirdParty: true,
        allowedByPolicy: true,
      },
      state: "ready",
    };
    expect(
      voiceDoorStatus(true, {
        available: true,
        engines: [groq, { id: 3 }],
        defaultEngineId: "provider:groq",
      })
    ).toEqual({
      state: "answered",
      available: true,
      engines: [groq],
      defaultEngineId: "provider:groq",
    });
    expect(
      voiceDoorStatus(true, {
        available: true,
        engines: null,
        defaultEngineId: null,
      })
    ).toEqual({ state: "answered", available: true });
  });
});

describe("recording and writing it down", () => {
  it("a refused microphone permission is said as that", () => {
    expect(recordingProblem({ name: "NotAllowedError" })).toEqual({
      key: "voice.denied",
    });
    expect(recordingProblem({ name: "SecurityError" }).key).toBe(
      "voice.denied"
    );
    expect(en["voice.denied"]).toMatch(/microphone is blocked/i);
  });

  it("no microphone and any other failure have their own words", () => {
    expect(recordingProblem({ name: "NotFoundError" }).key).toBe(
      "voice.noMicrophone"
    );
    expect(recordingProblem(new Error("x")).key).toBe("voice.notStarted");
    expect(recordingProblem(null).key).toBe("voice.notStarted");
  });

  it("an empty recording and one over the door's 25 MB are not sent", () => {
    expect(recordingRefusal({ size: 0 })?.key).toBe("voice.nothingHeard");
    expect(recordingRefusal({ size: VOICE_MAX_BYTES })).toBeNull();
    expect(recordingRefusal({ size: VOICE_MAX_BYTES + 1 })).toEqual({
      key: "voice.tooLong",
      vars: { limit: "25 MB" },
    });
  });

  it("each refusal of the door has its own words", () => {
    expect(transcribeRefusal(413)).toEqual({
      key: "voice.tooLong",
      vars: { limit: "25 MB" },
    });
    expect(transcribeRefusal(429).key).toBe("voice.refused.budget");
    expect(transcribeRefusal(415).key).toBe("voice.refused.type");
    expect(transcribeRefusal(401).key).toBe("voice.refused.signIn");
    expect(transcribeRefusal(502).key).toBe("voice.refused.other");
    expect(transcribeRefusal(0).key).toBe("voice.refused.other");
  });

  it("the door's code says which cause a shared status had", () => {
    const said = (status: number, code: string) =>
      transcribeRefusal(status, { code, error: "x" }).key;
    expect(said(503, "transcription_not_configured")).toBe(
      "voice.refused.notConfigured"
    );
    expect(said(503, "cloud_off")).toBe("voice.refused.cloudOff");
    expect(said(503, "engine_busy")).toBe("voice.refused.engineBusy");
    expect(said(502, "engine_down")).toBe("voice.refused.engineDown");
    // A code with no words of its own keeps its status's.
    expect(said(429, "llm_budget_exceeded")).toBe("voice.refused.budget");
    expect(said(502, "intelligence_unreachable")).toBe("voice.refused.other");
  });

  it("a 503 without a known code never claims dictation is not set up", () => {
    for (const body of [undefined, null, "busy", {}, { code: 3 }])
      expect(transcribeRefusal(503, body).key).toBe("voice.refused.other");
  });

  it("reads the transcript; no words is not a transcript", () => {
    expect(transcriptOf({ text: "  open the crm " })).toBe("open the crm");
    expect(transcriptOf({ text: "   " })).toBeNull();
    expect(transcriptOf({})).toBeNull();
    expect(transcriptOf(null)).toBeNull();
  });

  it("what was said joins the words already typed", () => {
    expect(withDictation("", "open the crm")).toBe("open the crm");
    expect(withDictation("call ", "the client")).toBe("call the client");
  });

  it("names the recording by the type the browser recorded", () => {
    expect(recordingFileName("audio/webm;codecs=opus")).toBe("dictation.webm");
    expect(recordingFileName("audio/mp4")).toBe("dictation.mp4");
    expect(recordingFileName("")).toBe("dictation.webm");
  });
});
