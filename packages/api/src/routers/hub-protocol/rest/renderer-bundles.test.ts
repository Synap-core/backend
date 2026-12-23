/**
 * POST /renderer-bundles/lab-preview: the door refuses unless the pod is a lab
 * (403, nothing installed), needs hub-protocol.write and a pod admin, and on a
 * lab hands the body to the one install with `labPreview` and a version that
 * is never an official one. The caller is judged before the body is read: a
 * refused call pulls nothing from a body of undeclared length.
 */
import { OpenAPIHono } from "@hono/zod-openapi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { installMock, assertPodAdminMock } = vi.hoisted(() => ({
  installMock: vi.fn(),
  assertPodAdminMock: vi.fn(),
}));

vi.mock("../../../services/renderers/install-renderer-bundle.js", () => ({
  installRendererBundle: installMock,
  rendererBundleContentHash: () => "abcdef0123456789",
}));
vi.mock("../../../trpc.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../trpc.js")>()),
  assertPodAdmin: assertPodAdminMock,
}));
vi.mock("./_shared.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./_shared.js")>()),
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

const { registerRendererBundlesRoutes } = await import("./renderer-bundles.js");
import type { HubHono, HubVariables } from "./_shared.js";

function buildApp(scopes: string[] = ["hub-protocol.write"]): HubHono {
  const app: HubHono = new OpenAPIHono<{ Variables: HubVariables }>();
  app.use("*", async (c, next) => {
    c.set("scopes" as never, scopes as never);
    c.set("userId" as never, "user-1" as never);
    await next();
  });
  registerRendererBundlesRoutes(app);
  return app;
}

const post = (app: HubHono, body: unknown = { _meta: { slug: "x" } }) =>
  app.request("/renderer-bundles/lab-preview", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const BLOCK = 1024 * 1024;

/** An 8 MB body with no declared length that counts what the door reads. */
function postStreamed(app: HubHono) {
  let read = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (read >= 8 * BLOCK) return controller.close();
        read += BLOCK;
        controller.enqueue(new Uint8Array(BLOCK).fill(0x20));
      },
    },
    // Nothing is buffered ahead: `read` moves only when the door reads.
    { highWaterMark: 0 }
  );
  const init: RequestInit & { duplex: "half" } = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  };
  const res = app.request("/renderer-bundles/lab-preview", init);
  return { res, read: () => read };
}

beforeEach(() => {
  vi.clearAllMocks();
  assertPodAdminMock.mockResolvedValue(undefined);
  installMock.mockResolvedValue({
    slug: "synap-renderers",
    version: "lab-preview-abcdef012345",
    contentHash: "abcdef0123456789",
    previousVersion: null,
    setSha256: "s",
    cells: [{ typeKey: "cell:synap-renderers:board", changeType: "created" }],
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("POST /renderer-bundles/lab-preview", () => {
  it("refuses 403 with a clear message on a pod that is not a lab, installing nothing", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "");
    const res = await post(buildApp());
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(
      /not a lab pod/i
    );
    expect(installMock).not.toHaveBeenCalled();
    expect(assertPodAdminMock).not.toHaveBeenCalled();
  });

  it("on a lab, installs as a preview: source lab-preview, a lab-preview version, labPreview on", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    vi.stubEnv("PUBLIC_URL", "https://lab.pod.synap.live");
    vi.stubEnv("POD_ADMIN_URL", "https://admin.lab.pod.synap.live");
    const res = await post(buildApp());
    expect(res.status).toBe(200);
    expect(installMock).toHaveBeenCalledWith(
      { _meta: { slug: "x" } },
      expect.objectContaining({
        userId: "user-1",
        source: "lab-preview",
        version: "lab-preview-abcdef012345",
        contentHash: "abcdef0123456789",
        labPreview: true,
      })
    );
    expect(await res.json()).toMatchObject({
      ok: true,
      source: "lab-preview",
      version: "lab-preview-abcdef012345",
      adminUrl: "https://admin.lab.pod.synap.live/building-blocks/renderers",
    });
  });

  it("needs hub-protocol.write and a pod admin", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    expect((await post(buildApp(["hub-protocol.read"]))).status).toBe(403);
    assertPodAdminMock.mockRejectedValue(
      Object.assign(new Error("Pod admin access required"), {
        code: "FORBIDDEN",
      })
    );
    expect((await post(buildApp())).status).toBe(403);
    expect(installMock).not.toHaveBeenCalled();
  });

  it("a body that is not a JSON object is 400", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    expect((await post(buildApp(), "not json")).status).toBe(400);
    expect((await post(buildApp(), [1])).status).toBe(400);
    expect(installMock).not.toHaveBeenCalled();
  });

  it.each([
    { who: "a pod that is not a lab", lab: "", scope: "write", admin: true },
    { who: "a read-only key", lab: "1", scope: "read", admin: true },
    { who: "a caller who is no admin", lab: "1", scope: "write", admin: false },
  ])("refuses $who before it reads the body", async ({ lab, scope, admin }) => {
    vi.stubEnv("SYNAP_LAB_POD", lab);
    if (!admin) {
      assertPodAdminMock.mockRejectedValue(
        Object.assign(new Error("Pod admin access required"), {
          code: "FORBIDDEN",
        })
      );
    }
    const call = postStreamed(buildApp([`hub-protocol.${scope}`]));
    expect((await call.res).status).toBe(403);
    expect(call.read()).toBe(0);
  });

  it("reads the whole body of a caller it accepts", async () => {
    vi.stubEnv("SYNAP_LAB_POD", "1");
    const call = postStreamed(buildApp());
    // Blank bytes are not JSON: the door read them all, then said so.
    expect((await call.res).status).toBe(400);
    expect(call.read()).toBe(8 * BLOCK);
  });
});
