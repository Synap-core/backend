/**
 * TRIPWIRE — an ACTIVE upload type is allowed only while every signed GET is
 * `attachment` (decision D10).
 *
 * Stored blobs are served on the POD origin (`/synap-storage/*`), the origin of
 * the session cookie. An HTML / SVG / XML blob opened there by URL would run
 * its script with the person's pod session — a stored XSS. The pod stores those
 * types as-is ONLY because every signed GET carries
 * `ResponseContentDisposition: attachment; …` (top-level navigation downloads,
 * never renders) and Caddy adds `CSP: sandbox` on `/synap-storage/*`.
 *
 * So: if `isAllowedMimeType` admits any active type, every S3 signer in
 * `@synap/storage` must set that disposition on its signed GET.
 *
 * A SCRIPT or STYLE type (JavaScript, CSS — ticket 15bc541d) is not
 * made safe by `attachment`: `<script src>` / `<link rel=stylesheet>` ignore
 * the disposition, and a blob on the pod origin passes `script-src 'self'`.
 * So if `isAllowedMimeType` admits one, every signer must ALSO serve it as
 * `text/plain` (`ResponseContentType: servedContentTypeOverride(...)`), which
 * with `nosniff` the browser refuses to run or apply.
 *
 * - The ALLOWED active set is derived from the REAL `isAllowedMimeType`.
 * - The SIGNER set is derived: every `packages/storage/src/*.ts` that defines
 *   an S3 `getSignedUrl` (imports `@aws-sdk/client-s3`), plus every file that
 *   imports the S3 presigner and builds a `GetObjectCommand` — a new signer
 *   joins by existing. Each one's `getSignedUrl` method must either pass
 *   `ResponseContentDisposition: attachmentDisposition(...)` itself or hand
 *   the whole signed GET to the ONE shared body, `signGetObjectUrl`
 *   (`signed-get.ts`, finding 51a42f24), whose own body must pass it.
 * - Behaviourally, every S3 signer's signed URL (real presigner, local
 *   signing) carries `response-content-disposition=attachment…` for an HTML
 *   and an SVG object, and `response-content-type=text/plain…` for every
 *   admitted script/style type.
 * - Every signer caller passes the stored type: `getSignedUrl`'s third
 *   argument is REQUIRED by `IFileStorage`, so the typecheck refuses a call
 *   that does not say it.
 *
 * Does NOT cover: the Caddy headers (deploy config: the `/synap-storage/*` CSP,
 * commit 80972aed, and `nosniff` from `security_headers` on every site block,
 * both pinned by `deploy/__tests__/caddy-routes.test.sh`), a signer outside
 * `packages/storage/src`, a signer that names its method something other than
 * `getSignedUrl` (the per-file assertion then fails on the missing method,
 * which is the intended loud failure), or a caller that passes
 * `contentType: null` for an object stored with a script type.
 */

import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { isAllowedMimeType } from "../routers/file-upload.js";

const STORAGE_SRC = resolve(__dirname, "../../../storage/src");

/**
 * THE two lists of runnable types, read from the storage package's SOURCE
 * (`active-types.ts`: the serve path's override and the one door for outside
 * media read the same file), never a copy kept here.
 */
const { DOCUMENT_ACTIVE_MIME_TYPES, SCRIPT_OR_STYLE_MIME_TYPES } =
  (await import(/* @vite-ignore */ join(STORAGE_SRC, "active-types.ts"))) as {
    DOCUMENT_ACTIVE_MIME_TYPES: readonly string[];
    SCRIPT_OR_STYLE_MIME_TYPES: readonly string[];
  };

/**
 * The provider SOURCE, not `@synap/storage`'s built `dist` (a stale dist would
 * pass). Imported by path at runtime: a static cross-package import would sit
 * outside api's `rootDir`.
 */
type Signer = {
  getSignedUrl(
    path: string,
    expiresIn: number,
    object: { contentType: string | null }
  ): Promise<string>;
};
async function providerFromSource(
  file: string,
  exportName: string,
  config: Record<string, unknown>
): Promise<Signer> {
  const mod = (await import(join(STORAGE_SRC, file))) as Record<
    string,
    new (c: Record<string, unknown>) => Signer
  >;
  const p = new mod[exportName]!(config);
  // MinIO: skip the HeadBucket round-trip — signing never talks to the store.
  (p as unknown as { bucketInitialized: boolean }).bucketInitialized = true;
  return p;
}

/** The ONE signed-GET body every S3 signer may hand its signed GET to. */
const SHARED_SIGNER_FILE = "signed-get.ts";
const SHARED_SIGNER_CALL = /\bsignGetObjectUrl\(/;

function storageSources(): Array<{ file: string; src: string }> {
  return readdirSync(STORAGE_SRC)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f) => ({ file: f, src: readFileSync(join(STORAGE_SRC, f), "utf8") }));
}

/**
 * Every file that signs a GET: it defines an S3 `getSignedUrl`, or it could
 * build one itself (presigner + `GetObjectCommand`). The shared body is
 * checked on its own ({@link sharedSignerBody}).
 */
function signerFiles(): Array<{ file: string; src: string }> {
  return storageSources().filter(
    ({ file, src }) =>
      file !== SHARED_SIGNER_FILE &&
      ((src.includes("@aws-sdk/client-s3") &&
        src.includes("async getSignedUrl(")) ||
        (src.includes("@aws-sdk/s3-request-presigner") &&
          src.includes("GetObjectCommand")))
  );
}

/** The body of `export async function signGetObjectUrl(...) { ... }`. */
function sharedSignerBody(): string | null {
  const src = readFileSync(join(STORAGE_SRC, SHARED_SIGNER_FILE), "utf8");
  const m =
    /\nexport async function signGetObjectUrl\([\s\S]*?\{\n([\s\S]*?)\n\}\n/.exec(
      src
    );
  return m ? m[1]! : null;
}

/**
 * A signer's `getSignedUrl` sets `field` itself, or hands the signed GET to
 * the shared body, which sets it.
 */
function expectSignedGetSets(field: RegExp, why: (file: string) => string) {
  const shared = sharedSignerBody();
  for (const { file, src } of signerFiles()) {
    const body = signedGetBody(src);
    expect(body, `${file}: getSignedUrl method not found`).not.toBeNull();
    if (SHARED_SIGNER_CALL.test(body!)) {
      expect(
        shared,
        `${file} delegates to signGetObjectUrl, which was not found in ${SHARED_SIGNER_FILE}`
      ).not.toBeNull();
      expect(shared, why(`${SHARED_SIGNER_FILE} (via ${file})`)).toMatch(field);
    } else {
      expect(body, why(file)).toMatch(field);
    }
  }
}

/** The body of `async getSignedUrl(...) { ... }` — a class method at 2-space indent. */
function signedGetBody(src: string): string | null {
  const m = /\n {2}async getSignedUrl\([\s\S]*?\{\n([\s\S]*?)\n {2}\}\n/.exec(
    src
  );
  return m ? m[1]! : null;
}

const allowedActive = DOCUMENT_ACTIVE_MIME_TYPES.filter(isAllowedMimeType);
const allowedScript = SCRIPT_OR_STYLE_MIME_TYPES.filter(isAllowedMimeType);

/** The storage package's own override, from SOURCE (like the providers). */
async function overrideFromSource(): Promise<
  (contentType: string | null) => string | undefined
> {
  const mod = (await import(join(STORAGE_SRC, "utils.ts"))) as {
    servedContentTypeOverride: (c: string | null) => string | undefined;
  };
  return mod.servedContentTypeOverride;
}

describe("active upload types require attachment-disposition signed GETs", () => {
  it("the shared lists hold every type this guard and the serve path pinned (literal floor)", () => {
    // Literal on purpose: the lists are shared (the serve path, this guard
    // and the one door read them), so a type dropped from them must still
    // fail here, not pass by agreement. The floor is the union of what was
    // pinned before the lists were shared: this guard's own two literal
    // lists and the serve path's `SCRIPT_OR_STYLE_MIME_TYPES` set
    // (packages/storage/src/utils.ts). The lists may grow; never shrink.
    // UNRUN on the authoring machine. Revert reasoning: drop any one entry
    // (e.g. `application/x-javascript`) from active-types.ts and this goes
    // red naming it.
    expect(DOCUMENT_ACTIVE_MIME_TYPES).toEqual(
      expect.arrayContaining([
        "text/html",
        "image/svg+xml",
        "application/xhtml+xml",
        "text/xml",
        "application/xml",
      ])
    );
    expect(SCRIPT_OR_STYLE_MIME_TYPES).toEqual(
      expect.arrayContaining([
        "application/ecmascript",
        "application/javascript",
        "application/x-ecmascript",
        "application/x-javascript",
        "text/ecmascript",
        "text/javascript",
        "text/javascript1.0",
        "text/javascript1.1",
        "text/javascript1.2",
        "text/javascript1.3",
        "text/javascript1.4",
        "text/javascript1.5",
        "text/jscript",
        "text/livescript",
        "text/x-ecmascript",
        "text/x-javascript",
        "text/css",
      ])
    );
  });

  it("the scan sees the real classifier and the real signers (non-vacuity)", () => {
    // The classifier is live: an inert type passes, an executable does not.
    expect(isAllowedMimeType("application/pdf")).toBe(true);
    expect(isAllowedMimeType("application/x-msdownload")).toBe(false);
    const files = signerFiles().map((s) => s.file);
    expect(files).toEqual(
      expect.arrayContaining(["minio-provider.ts", "r2-provider.ts", "r2.ts"])
    );
    // The shared signed-GET body is found by its extractor.
    expect(sharedSignerBody()).toMatch(/getSignedUrl\(/);
    // The method extractor can still see a literal sample.
    expect(
      signedGetBody(
        "\n  async getSignedUrl(path: string): Promise<string> {\n    return x;\n  }\n"
      )
    ).toBe("    return x;");
  });

  it("every S3 signer's getSignedUrl sets ResponseContentDisposition: attachment", () => {
    if (allowedActive.length === 0) return; // nothing active is stored
    expectSignedGetSets(
      /ResponseContentDisposition:\s*attachmentDisposition\(/,
      (file) =>
        `${file} signs GETs without an attachment disposition while ${allowedActive.join(", ")} can be uploaded`
    );
  });

  const creds = { accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };
  it.each([
    [
      "minio-provider.ts",
      "MinIOStorageProvider",
      {
        ...creds,
        endpoint: "http://minio:9000",
        publicUrl: "https://pod.example.com",
      },
    ],
    ["r2-provider.ts", "R2StorageProvider", { ...creds, accountId: "a" }],
    ["r2.ts", "R2Storage", { ...creds, accountId: "a" }],
  ])(
    "%s: a signed GET of an HTML or SVG object is attachment",
    async (file, name, config) => {
      if (allowedActive.length === 0) return;
      const signer = await providerFromSource(file, name, config);
      for (const [key, contentType, name_] of [
        ["u/x/deck.html", "text/html", "deck\\.html"],
        ["u/x/logo.svg", "image/svg+xml", "logo\\.svg"],
      ] as const) {
        const url = new URL(
          await signer.getSignedUrl(key, 3600, { contentType })
        );
        expect(
          url.searchParams.get("response-content-disposition"),
          contentType
        ).toMatch(new RegExp(`^attachment; filename\\*=UTF-8''${name_}$`));
        // served as stored: an active type is never rewritten to look inert
        expect(url.searchParams.get("response-content-type")).toBeNull();
      }
    }
  );
});

describe("script and style upload types require a text/plain signed GET", () => {
  it("the pod stores source code (ticket 15bc541d): JavaScript and CSS are admitted (non-vacuity)", () => {
    expect(allowedScript).toEqual(
      expect.arrayContaining([
        "text/javascript",
        "application/javascript",
        "text/css",
      ])
    );
  });

  it("the storage override serves every admitted script/style type as text/plain", async () => {
    const override = await overrideFromSource();
    for (const type of allowedScript) {
      expect(override(type), type).toBe("text/plain; charset=utf-8");
    }
    // An inert type keeps its stored type.
    expect(override("image/png")).toBeUndefined();
  });

  it("every S3 signer's getSignedUrl sets ResponseContentType from the override", () => {
    if (allowedScript.length === 0) return; // no script or style is stored
    expectSignedGetSets(
      /ResponseContentType:\s*servedContentTypeOverride\(/,
      (file) =>
        `${file} signs GETs that serve ${allowedScript.join(", ")} as stored (a same-origin script)`
    );
  });

  const creds = { accessKeyId: "k", secretAccessKey: "s", bucketName: "b" };
  it.each([
    [
      "minio-provider.ts",
      "MinIOStorageProvider",
      {
        ...creds,
        endpoint: "http://minio:9000",
        publicUrl: "https://pod.example.com",
      },
    ],
    ["r2-provider.ts", "R2StorageProvider", { ...creds, accountId: "a" }],
    ["r2.ts", "R2Storage", { ...creds, accountId: "a" }],
  ])(
    "%s: a signed GET of a stored script or style is text/plain and attachment",
    async (file, name, config) => {
      const signer = await providerFromSource(file, name, config);
      for (const type of allowedScript) {
        const url = new URL(
          await signer.getSignedUrl("u/x/app.js", 60, { contentType: type })
        );
        expect(url.searchParams.get("response-content-type"), type).toBe(
          "text/plain; charset=utf-8"
        );
        expect(url.searchParams.get("response-content-disposition")).toMatch(
          /^attachment; /
        );
      }
    }
  );
});
