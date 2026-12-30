import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripComments } from "../../../scripts/strip-comments.mjs";

/**
 * The console draws content people and agents wrote, with no
 * Content-Security-Policy behind it. Its safety is HOW it draws: one renderer
 * (`app/_lib/object/content/`) that turns markdown into React elements, and
 * no HTML injected anywhere. These scans keep it that way.
 *
 * Code RUNS in exactly two frames, both on the contract
 * `@synap-core/types/cell-bridge`: `content/html-frame.tsx` (a stored HTML
 * page, `sandbox="allow-scripts"` srcdoc, read-only bridge) and
 * `content/module-frame.tsx` (a module cell on the pod's renderer bundle,
 * `CELL_MODULE_FRAME_SANDBOX` srcdoc, reads and governed writes). Their
 * behaviour is pinned by `html-frame.test.tsx`, `module-frame.test.tsx` and
 * `embed-view.test.tsx`; the scans below pin that there is no THIRD frame
 * and no site beyond the listed ones.
 */

const APP_ROOT = join(fileURLToPath(new URL(".", import.meta.url)), "..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "__tripwires__",
  ".turbo",
  "coverage",
]);
const CONTENT_DIR = ["app", "_lib", "object", "content"].join(sep) + sep;

function sourceFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (SKIP_DIRS.has(entry)) continue;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.tsx?$/.test(entry) && !/\.d\.ts$/.test(entry)) out.push(full);
    }
  };
  walk(APP_ROOT);
  return out;
}

const FILES = sourceFiles().map((path) => ({
  path: relative(APP_ROOT, path),
  test: /\.test\.tsx?$/.test(path),
  body: stripComments(readFileSync(path, "utf8"), "ts"),
}));

/**
 * The SECOND-order frame sites, DERIVED (code review U2, side-effects review
 * FX-2, 7 Dec 2026): a listed site may export a component whose own body
 * mounts a frame door (`CellRun` in `cell-view.tsx` mounts `ModuleCell` and
 * the page frame), and a third file can then run a frame through it without
 * ever naming a door. Each wrapper is found by existing (an exported
 * function or const of a listed site whose own text, up to the next export,
 * mounts `<Door`), and every file that mounts `<Wrapper` outside the sites is
 * returned, so the caller pins them. Blind spots, measured by reading: a
 * wrapper re-exported under another name, a wrapper of a wrapper (a third
 * order, such as `CellPreview` mounted by the cell console), and a mount
 * spelled without JSX.
 */
function wrapperMounts(
  sites: readonly string[],
  doors: string
): { wrappers: string[]; mounters: string[] } {
  const mountsDoor = new RegExp(`<(?:${doors})\\b`);
  const wrappers = new Map<string, string>();
  for (const site of sites) {
    const body = FILES.find((f) => f.path === site)?.body ?? "";
    for (const chunk of body.split(/\n(?=export )/)) {
      const name =
        /^export (?:default )?(?:async )?function (\w+)|^export const (\w+)/.exec(
          chunk
        );
      const id = name?.[1] ?? name?.[2];
      if (id && mountsDoor.test(chunk)) wrappers.set(id, site);
    }
  }
  const mounters = new Set<string>();
  for (const [wrapper, home] of wrappers) {
    const mounts = new RegExp(`<${wrapper}\\b`);
    for (const f of FILES) {
      if (f.test || f.path === home || sites.includes(f.path)) continue;
      if (mounts.test(f.body)) mounters.add(f.path);
    }
  }
  return {
    wrappers: [...wrappers.keys()].sort(),
    mounters: [...mounters].sort(),
  };
}

describe("content is drawn, never injected", () => {
  it("scans the app (guards against a broken walker)", () => {
    expect(FILES.length).toBeGreaterThan(40);
    expect(FILES.some((f) => f.path.startsWith(CONTENT_DIR))).toBe(true);
  });

  it("injects HTML nowhere but the root layout's own boot scripts", () => {
    // `app/layout.tsx` writes two scripts the server builds from config
    // (runtime URLs, the sidebar state) — never content.
    const allowed = new Set([join("app", "layout.tsx")]);
    const hits = FILES.filter(
      (f) =>
        !f.test &&
        /dangerouslySetInnerHTML/.test(f.body) &&
        !allowed.has(f.path)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("parses markdown only in the one content renderer", () => {
    const hits = FILES.filter(
      (f) =>
        /["']@synap-core\/markdown-core(?:\/[\w-]+)?["']/.test(f.body) &&
        !f.path.startsWith(CONTENT_DIR)
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("brings in no second markdown or HTML pipeline", () => {
    const hits = FILES.filter((f) =>
      /["'](?:react-markdown|marked|markdown-it|dompurify|isomorphic-dompurify|rehype-raw|rehype[\w-]*|remark[\w-]*|unified)["']/.test(
        f.body
      )
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("reads content only through a door floored to the viewer", () => {
    // Pod admin reads content through the viewer's own doors, never one of these.
    const hits = FILES.filter((f) =>
      /\bdocuments\.(?:getGlobal|getInWorkspace)\b|\bfiles\.getDownloadUrl\b/.test(
        f.body
      )
    );
    expect(hits.map((h) => h.path)).toEqual([]);
  });

  it("loads no image from content (the renderer's one <img> is a diagram's blob)", () => {
    // A ```mermaid fence is drawn by the console's own mermaid, strict, as an
    // SVG Blob in an <img>: an image document runs no script and loads no
    // outside address. That file is the only <img> in the renderer, and its
    // only source is the object URL of that Blob.
    const fence = join("app", "_lib", "object", "content", "mermaid-fence.tsx");
    const model = join("app", "_lib", "object", "content", "mermaid-model.ts");
    const renderer = FILES.filter(
      (f) => f.path.startsWith(CONTENT_DIR) && !f.test
    );
    expect(renderer.length).toBeGreaterThan(2);
    const hits = renderer.filter((f) => /<img\b/.test(f.body));
    expect(hits.map((h) => h.path)).toEqual([fence]);
    const fenceBody = FILES.find((f) => f.path === fence)!.body;
    expect(fenceBody.match(/\bsrc=/g)).toEqual(["src="]);
    expect(fenceBody).toContain("src={state.url}");
    expect(fenceBody.match(/status: "ready", url\b/g)).toEqual([
      'status: "ready", url',
    ]);
    expect(fenceBody).toContain(
      'URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }))'
    );
    const modelBody = FILES.find((f) => f.path === model)!.body;
    expect(modelBody).toContain('securityLevel: "strict"');
    expect(modelBody).toContain("htmlLabels: false");
    expect(modelBody).toContain("flowchart: { htmlLabels: false }");
  });

  it("runs code only in exactly two frames, never same-origin; the connect frame is the one remote page", () => {
    // A third <iframe> (or a srcdoc anywhere else) would be a frame whose
    // sandbox nobody tests. `allow-same-origin` anywhere in app code would
    // hand a page the console's origin. Comments are stripped before the
    // scan, so prose may name it; code may not. It does NOT see a frame
    // built at runtime (`document.createElement("iframe")` is caught below
    // only by name).
    const door = join("app", "_lib", "object", "content", "html-frame.tsx");
    const moduleDoor = join(
      "app",
      "_lib",
      "object",
      "content",
      "module-frame.tsx"
    );
    // The command bar's warm overlay (frame contract 22) hands a srcdoc to the
    // module frame's OWN sandbox element (`ModuleSandbox`): it draws no
    // `<iframe>` of its own, so the module frame's sandbox is the only one
    // it can run in (asserted below).
    const commandBar = join(
      "app",
      "_lib",
      "command-bar",
      "command-bar-frame.tsx"
    );
    // The public copy page (`/d/<token>`) hands a published page's srcdoc to
    // the page frame's OWN sandbox element (`SandboxedFrame`): no `<iframe>`
    // of its own either, and nothing answers its reads (asserted below).
    const publishedPage = join(
      "app",
      "_lib",
      "public-copy",
      "published-page-frame.tsx"
    );
    // The broker's Connect UI (`/sources/add`, a person who came from an app):
    // a REMOTE page at one trusted origin, never stored content. It keeps its
    // own origin (the broker's host, set by the operator), so its sandbox may
    // say `allow-same-origin`, and only that one file may. The address, the
    // origin and the CSP are pinned by `lib/connect-frame.test.ts` and
    // `lib/frame-csp.test.ts`; here: an address, never a srcdoc.
    const connectFrame = join("app", "_lib", "connect", "connect-frame.tsx");
    const code = FILES.filter((f) => !f.test);
    const frames = code.filter((f) =>
      /<iframe\b|\bsrcDoc\b|createElement\(\s*["']iframe["']/i.test(f.body)
    );
    expect(frames.map((f) => f.path).sort()).toEqual(
      [door, moduleDoor, commandBar, publishedPage, connectFrame].sort()
    );
    const connectBody = code.find((f) => f.path === connectFrame)?.body ?? "";
    expect(connectBody).toContain("sandbox={CONNECT_FRAME_SANDBOX}");
    expect(connectBody).toContain("src={src}");
    expect(connectBody).not.toMatch(/srcDoc|dangerouslySetInnerHTML/i);
    const publishedBody =
      code.find((f) => f.path === publishedPage)?.body ?? "";
    expect(publishedBody).toContain("<SandboxedFrame");
    expect(publishedBody).toContain('reads="none"');
    expect(publishedBody).not.toMatch(
      /<iframe\b|createElement\(\s*["']iframe["']|createPageFrameHost|\btrpc\b/i
    );
    const barBody = code.find((f) => f.path === commandBar)?.body ?? "";
    expect(barBody).toContain("<ModuleSandbox");
    expect(barBody).not.toMatch(/<iframe\b|createElement\(\s*["']iframe["']/i);
    // Non-vacuity: each door is seen, and its sandbox is the shared constant.
    expect(code.find((f) => f.path === door)?.body).toContain(
      "sandbox={CELL_FRAME_SANDBOX}"
    );
    // The module frame's sandbox is the leaf's decision (`cellFrameSandbox`):
    // `CELL_MODULE_FRAME_SANDBOX`, or the review sandbox (scripts only) for a
    // cell not approved yet (Display's cell page previewing a version). Which
    // one each gets is pinned by `module-frame.test.tsx` and
    // `module-frame-review.test.tsx`.
    const moduleBody = code.find((f) => f.path === moduleDoor)?.body ?? "";
    expect(moduleBody).toContain('sandbox={cellFrameSandbox("module", ');
    // srcdoc only: the module frame never takes a `src` address.
    expect(moduleBody).not.toMatch(/<iframe\b[^>]*\ssrc=/);
    const sameOrigin = code.filter((f) => /allow-same-origin/.test(f.body));
    expect(sameOrigin.map((f) => f.path)).toEqual([
      join("lib", "connect-frame.ts"),
    ]);
  });

  it("mounts the frame only on a page, in a cell embed and in a proposal's preview", () => {
    // Every file that names one of the frame's exports, outside the frame
    // itself. A third site would run HTML somewhere these tests do not
    // reach. It sees names, not calls: an export re-bound under another name
    // in a listed file is not caught.
    const door = join("app", "_lib", "object", "content", "html-frame.tsx");
    const embedSite = join(
      "app",
      "_lib",
      "object",
      "content",
      "embed-view.tsx"
    );
    const pageSite = join(
      "app",
      "_lib",
      "object",
      "content",
      "content-block.tsx"
    );
    const sites = FILES.filter(
      (f) =>
        !f.test &&
        f.path !== door &&
        /\b(?:HtmlFrame|SandboxedFrame|HtmlPageSection|HtmlPageBody|HtmlPagePreview)\b/.test(
          f.body
        )
    ).map((f) => f.path);
    // The preview (`html-preview.tsx`, no pod bridge) is the third door, used
    // by a proposed object's value readers and a proposed document's body. A
    // document update's page (`DocumentUpdateChanges.tsx`) mounts the page's
    // own frame instead, once, Before / After a toggle on it (asserted below).
    const previewDoor = join(
      "app",
      "_lib",
      "object",
      "content",
      "html-preview.tsx"
    );
    const proposalDir = join("app", "proposal", "[id]");
    const proposalSites = [
      join(proposalDir, "ProposedValue.tsx"),
      join(proposalDir, "ProposedDocumentBody.tsx"),
      join(proposalDir, "DocumentUpdateChanges.tsx"),
    ];
    // A connected object's stored HTML file is drawn by the preview too
    // (no bridge): it is another object's file, not this page's own body.
    const connectedSite = join(
      "app",
      "_lib",
      "object",
      "connected-objects.tsx"
    );
    // A session's hand-back picture and the first page it made are drawn by
    // the preview too (no bridge, decision 79eb0b7b): a thumbnail of an
    // output, the output's own page one door away (asserted below).
    const sessionPreviewSites = [
      join("app", "_lib", "object", "views", "hand-back-card.tsx"),
      join("app", "_lib", "object", "views", "session-made.tsx"),
    ];
    // A cell's own page (`/open/cell/<key>`) runs a page cell as a
    // document's body does: the same bridged frame.
    const cellPage = join("app", "open", "_views", "cell-view.tsx");
    // Display's cell page previews ONE kept version of a page cell in review
    // mode: sample reads unless the person opts in, no link out
    // (`module-frame-review.test.tsx`).
    const versionPreview = join(
      "app",
      "(admin)",
      "display",
      "blocks",
      "cells",
      "_lib",
      "cell-version-preview.tsx"
    );
    // A record's card or detail whose resolved cell is an HTML page (a
    // kind's card written for the widget host, `generated:company-card`)
    // runs it in the same bridged frame, asked as the cell and anchored to
    // the record (`CellByKey`; founder dogfood, 7 Dec 2026:
    // `rendered-object.test.tsx`).
    const renderedSite = join(
      "app",
      "_lib",
      "object",
      "content",
      "rendered-object.tsx"
    );
    // A published copy a stranger opens (`/d/<token>`): the page in its
    // published form, answered from its publish-time snapshot, no bridge
    // (`public-copy-page.dom.test.tsx`).
    const publishedSite = join(
      "app",
      "_lib",
      "public-copy",
      "published-page-frame.tsx"
    );
    // A page made from a document, before it is made: the console's own pure
    // renderer's output, reading nothing: small and inert in the panel, its
    // real size in the full page
    // (`personalize.dom.test.tsx`).
    const madePageSite = join(
      "app",
      "_lib",
      "object",
      "content",
      "made-page.tsx"
    );
    expect(sites.sort()).toEqual(
      [
        madePageSite,
        publishedSite,
        pageSite,
        embedSite,
        previewDoor,
        connectedSite,
        cellPage,
        versionPreview,
        renderedSite,
        ...proposalSites,
        ...sessionPreviewSites,
      ].sort()
    );
    // Second order, derived: files that run the page frame through a
    // listed site's exported wrapper. Display's cell preview and gallery
    // thumbs (`CellRun`, capped per gallery: `cell-thumb.test.tsx`), the
    // pages console (`DocumentContentSection`, as `/open/document` draws a
    // page) and the object and proposal views that draw a document body.
    const html = wrapperMounts(
      sites,
      "HtmlFrame|SandboxedFrame|HtmlPageSection|HtmlPageBody|HtmlPagePreview"
    );
    // Non-vacuity: the scan sees the wrapper the Display console uses.
    expect(html.wrappers).toContain("CellRun");
    // ...and the record's renderer (`CellByKey`), placed directly by the
    // space map and Storage's forecast (each a bundle cell, a module; a page
    // would draw in the page frame there too).
    expect(html.wrappers).toContain("CellByKey");
    expect(html.mounters).toEqual(
      [
        // The preview of the Page panel and of its full page, ONE frame: only
        // one of the two is open (`personalize.dom.test.tsx`).
        join("app", "_lib", "personalize", "page-preview.tsx"),
        // The same page as its PDF will be, a step of its Share: ONE frame,
        // inert, reading nothing.
        join("app", "_lib", "personalize", "pdf-step.tsx"),
        // The templates of a type (at most six), each the document in it:
        // inert, reading nothing, still while settings change.
        join("app", "_lib", "personalize", "template-gallery.tsx"),
        // The public copy page itself, ONE frame per page.
        join("app", "_lib", "public-copy", "public-copy-page.tsx"),
        // A page shared with one person (`/shared/<id>`): the same published
        // frame, nothing answering its reads; ONE frame per page.
        join("app", "_lib", "shared-page", "shared-page.tsx"),
        join("app", "_lib", "space-map", "space-map.tsx"),
        // The work map (a project's goals page; the goal page no longer mounts
        // it, its sessions are listed in Moving): the bundle's
        // `work-map` cell, placed directly (`work-map.test.tsx`).
        join("app", "_lib", "work-map", "work-map.tsx"),
        join("app", "(admin)", "disk", "_lib", "storage-view.tsx"),
        // The icon picker on a space's or project's header mark: the
        // bundle's `icon-picker` cell, placed directly.
        join("app", "_lib", "identity-mark", "editable-identity-mark.tsx"),
        // Pod health's Work and Reactions: the bundle's `health-section`
        // cell, placed by the page with no anchor (pod health W3).
        join("app", "(admin)", "health", "_lib", "health-sections.tsx"),
        // The pod's maps on /data, /engine and /kinds: the bundle's map
        // cells, placed directly (`graph-cell.test.tsx`).
        join("app", "_lib", "graph-cell", "graph-cell.tsx"),
        // A conversation's room: the bundle's `room` cell, placed by
        // `CellByKey` (frame contract 34: `channel-room.test.ts`).
        join("app", "open", "_views", "channel-room.tsx"),
        join(
          "app",
          "(admin)",
          "display",
          "_lib",
          "console",
          "cell-preview.tsx"
        ),
        join("app", "(admin)", "display", "_lib", "console", "cell-thumb.tsx"),
        // The cell page draws its version's Preview (`CellVersionPreview`).
        join(
          "app",
          "(admin)",
          "display",
          "blocks",
          "cells",
          "_lib",
          "cell-console.tsx"
        ),
        join("app", "_lib", "object", "views", "session-body.tsx"),
        // A scope's Home bound to a page: its page runs as a record's
        // attached page does (`DocumentContentSection`; `scope-home.test.tsx`).
        join("app", "_lib", "scope-home", "scope-home.tsx"),
        // The page chosen for an object, in the whole view: ONE frame per
        // page (`object-versions.dom.test.tsx`).
        join("app", "_lib", "object", "views", "object-versions.tsx"),
        // A document's Look picker: the selected look's preview, ONE frame
        // while the picker is open (`look-picker.test.tsx`).
        join("app", "_lib", "look-picker", "look-picker.tsx"),
        // A past version of a stored HTML page (`?at=`, versions plan
        // b24e4f1a): its content drawn read-only through
        // `DocumentContentSection`, the same ONE page frame as the page's
        // body, one per page (`version-reading.test.tsx`).
        join("app", "_lib", "object", "time", "version-reading.tsx"),
        join("app", "open", "_views", "document-view.tsx"),
        join("app", "open", "_views", "entity-body.tsx"),
        join("app", "proposal", "[id]", "LiveObject.tsx"),
        join("app", "proposal", "[id]", "ProposedObject.tsx"),
        join("app", "proposal", "[id]", "ToolRunArguments.tsx"),
      ].sort()
    );
    // The session's preview sites draw through the PREVIEW (no bridge) only.
    for (const site of sessionPreviewSites) {
      const body = FILES.find((f) => f.path === site)?.body ?? "";
      expect(body, site).toContain("<HtmlPagePreview");
      expect(body, site).not.toMatch(
        /\b(?:HtmlFrame|SandboxedFrame|HtmlPageSection|HtmlPageBody)\b/
      );
    }
    // The connected-objects site draws through the PREVIEW (no bridge) only:
    // never the bridged frame, section or body.
    const connectedBody =
      FILES.find((f) => f.path === connectedSite)?.body ?? "";
    expect(connectedBody).toContain("<HtmlPagePreview");
    expect(connectedBody).not.toMatch(
      /\b(?:HtmlFrame|SandboxedFrame|HtmlPageSection|HtmlPageBody)\b/
    );
    // A document update draws the page in its ONE frame (founder, 7 Dec
    // 2026), and opens the data door only for the live page (`bridge={live}`).
    // What `live` excludes (After, a copy kept at approval) is proved by the
    // rendered tests (`DocumentUpdateChanges.test.tsx`,
    // `proposed-changes.test.tsx`), not by this scan.
    const updateBody =
      FILES.find(
        (f) => f.path === join(proposalDir, "DocumentUpdateChanges.tsx")
      )?.body ?? "";
    expect(updateBody.match(/<HtmlPageBody\b/g)).toHaveLength(1);
    expect(updateBody).toContain("bridge={live}");
    expect(updateBody).not.toMatch(
      /\b(?:HtmlFrame|SandboxedFrame|HtmlPageSection|HtmlPagePreview)\b/
    );
    // Non-vacuity: the preview never answers pod reads.
    expect(FILES.find((f) => f.path === previewDoor)?.body).toContain(
      "bridge={false}"
    );
    // Non-vacuity: the embed site mounts the shared frame, by its name.
    expect(FILES.find((f) => f.path === embedSite)?.body).toMatch(
      /<HtmlFrame\b/
    );
  });

  it("mounts the module frame only through rendered-object, at the listed sites", () => {
    // `ModuleFrame` is mounted in ONE file (`rendered-object.tsx`: the cell's
    // source + the bundle's host modules), and that file's components are
    // used only by a cell embed, a cell's page, a view's page, an entity's
    // detail (`entity-body.tsx`: its own page, and an approved request's live
    // entity, which draws the same body), a text document's page (the
    // bundle's live editor, frame contract v6), Home's "Made for you" card
    // (its first record only, capped
    // by `MAX_FRAMED_ENTITY_CARDS`: `member-home.test.tsx`) and the space map
    // of a space's and a project's page (one frame per page:
    // `space-map.test.tsx`, `scope-frame.test.tsx`), and a pending request on
    // an entity (`ProposedRendered.tsx`: the entity's renderer with the
    // proposed state, only a cell that declared it, frame contract v9:
    // `rendered-object.test.tsx`, `proposed-object.test.tsx`), and Display's
    // open look on its Real data view. A new site would run a cell where no
    // test looks. ONE other site mounts the module frame's parts directly:
    // the command bar's warm overlay (`command-bar-frame.tsx`, frame contract
    // 22), which keeps ONE cell mounted hidden for the whole session and so
    // cannot use `ModuleFrame` (it mounts near the viewport and draws a page's
    // chrome). It runs in `ModuleSandbox` with `createModuleFrameHost`, the
    // same sandbox and bridge (`command-bar-overlay.dom.test.tsx`).
    const content = ["app", "_lib", "object", "content"];
    const moduleDoor = join(...content, "module-frame.tsx");
    const renderedDoor = join(...content, "rendered-object.tsx");
    const frameSites = FILES.filter(
      (f) =>
        !f.test &&
        f.path !== moduleDoor &&
        /\b(?:ModuleFrame|ModuleSandbox|createModuleFrameHost)\b/.test(f.body)
    ).map((f) => f.path);
    expect(frameSites.sort()).toEqual(
      [
        renderedDoor,
        join("app", "_lib", "command-bar", "command-bar-frame.tsx"),
      ].sort()
    );
    const renderedSites = FILES.filter(
      (f) =>
        !f.test &&
        f.path !== renderedDoor &&
        /\b(?:RenderedObject|CellByKey|ModuleCell)\b/.test(f.body)
    ).map((f) => f.path);
    expect(renderedSites.sort()).toEqual(
      [
        join(...content, "embed-view.tsx"),
        join("app", "open", "_views", "cell-view.tsx"),
        join("app", "open", "_views", "view-view.tsx"),
        join("app", "open", "_views", "entity-body.tsx"),
        join("app", "open", "_views", "document-view.tsx"),
        // A conversation's room (frame contract 34): one `room` cell per
        // conversation page or beside panel, with today's transcript as its
        // fallback (`channel-room.test.ts`, `channel-view.test.tsx`).
        join("app", "open", "_views", "channel-room.tsx"),
        join("app", "(admin)", "home", "_lib", "member-cards.tsx"),
        // The icon picker cell on the header mark of a space or project.
        join("app", "_lib", "identity-mark", "editable-identity-mark.tsx"),
        join("app", "_lib", "space-map", "space-map.tsx"),
        // The work map on the project's goals page (not the goal page): one
        // frame per page, anchored to the project (`work-map.test.tsx`).
        join("app", "_lib", "work-map", "work-map.tsx"),
        // A scope's Home: its bound cell (one frame per page, anchored to the
        // space or the project) or its bound view (`scope-home.test.tsx`).
        join("app", "_lib", "scope-home", "scope-home.tsx"),
        // A kind's Records tab draws the kind's saved table, board or grid
        // (one view frame at a time, the one the view switch shows; founder,
        // 22 Dec 2026: the renderer's views, never a pod admin copy).
        join("app", "(admin)", "kinds", "_lib", "kind-records.tsx"),
        // A document's Look picker: the selected look drawing the document,
        // one frame while the picker is open (`look-picker.test.tsx`).
        join("app", "_lib", "look-picker", "look-picker.tsx"),
        // An engine object's page body (wave eb60e1fd): a bound cell, else
        // the bundle's `defaults.<kind>`, else the page's own body, one
        // frame per page (`engine-home-renderer.test.ts`).
        join("app", "_lib", "object", "views", "process-object.tsx"),
        // ...or the page chosen for the object, in the whole view: that cell
        // instead of the body's, never both (`object-versions.dom.test.tsx`).
        join("app", "_lib", "object", "views", "object-versions.tsx"),
        join("app", "_lib", "object", "views", "automation-object.tsx"),
        join("app", "_lib", "object", "views", "run-object.tsx"),
        join("app", "_lib", "object", "views", "capability-object.tsx"),
        // Storage's disk forecast: the bundle's `forecast` cell, placed by
        // the page (`storage-view.test.tsx`).
        join("app", "(admin)", "disk", "_lib", "storage-view.tsx"),
        // Pod health's Work and Reactions: the bundle's `health-section`
        // cell, one frame per page (`health-sections.test.tsx`).
        join("app", "(admin)", "health", "_lib", "health-sections.tsx"),
        // The pod's maps: the bundle's `data-map`, `engine-map`,
        // `kinds-map` and `entity-graph` cells, one frame per page (/data,
        // /engine, /kinds in its map view, /entities): `graph-cell.test.tsx`.
        join("app", "_lib", "graph-cell", "graph-cell.tsx"),
        join("app", "proposal", "[id]", "ProposedRendered.tsx"),
        // A pending request to create a document, drawn by the document
        // cell with its proposed body (frame contract 11), and the document
        // an approved one landed, drawn as its page draws it:
        // `proposed-document.test.tsx`, `rendered-object.test.tsx`.
        join("app", "proposal", "[id]", "ProposedDocumentRendered.tsx"),
        // A pending change of a whiteboard, drawn on the board by its own
        // cell with the change as the proposed state (frame contract v9),
        // the same way: `view-view-change.test.tsx`, `proposed-board.test.ts`.
        // A pending TEXT EDIT of a document, drawn by the document's own
        // editor cell with the change as the proposed edit (frame contract
        // 54, plan 8516bc85 slice 2): `ProposedDocumentEditRendered.test.tsx`.
        join("app", "proposal", "[id]", "ProposedDocumentEditRendered.tsx"),
        join("app", "proposal", "[id]", "ProposedBoardRendered.tsx"),
        join("app", "proposal", "[id]", "LiveObject.tsx"),
        // Display's cell page, its Preview of ONE kept version: in review
        // mode, sample data unless the person opts in, one frame per page
        // (`module-frame-review.test.tsx`).
        join(
          "app",
          "(admin)",
          "display",
          "blocks",
          "cells",
          "_lib",
          "cell-version-preview.tsx"
        ),
      ].sort()
    );
    // Non-vacuity: the door mounts the frame by its name.
    expect(FILES.find((f) => f.path === renderedDoor)?.body).toMatch(
      /<ModuleFrame\b/
    );
    // Second order, derived: files that run a module frame through a listed
    // site's exported wrapper. Display's cell preview and gallery thumbs
    // (`CellRun`; a gallery runs at most `MAX_FRAMED_TILES`, each only while
    // on screen: `cell-thumb.test.tsx`), the space map's pages, the open
    // pages that draw a view, a document or an entity, and the proposal card.
    const second = wrapperMounts(
      renderedSites,
      "RenderedObject|CellByKey|ModuleCell"
    );
    expect(second.wrappers).toContain("CellRun");
    expect(second.mounters).toEqual(
      [
        join(
          "app",
          "(admin)",
          "display",
          "_lib",
          "console",
          "cell-preview.tsx"
        ),
        join("app", "(admin)", "display", "_lib", "console", "cell-thumb.tsx"),
        // The engine object pages (wave eb60e1fd): every place that mounts a
        // playbook, an automation, a run or a capability page, each drawing
        // one body frame at most (`engine-home-renderer.test.ts`).
        join("app", "(admin)", "automations", "[id]", "page.tsx"),
        join("app", "(admin)", "processes", "[id]", "page.tsx"),
        // Data and Engine (decision 573c6a88): the section's map as the
        // screen (`GraphMapView`), one frame per page (`graph-cell.test.tsx`).
        join(
          "app",
          "(admin)",
          "components",
          "map-section",
          "map-section-page.tsx"
        ),
        // The Entities page (decision 2329f2e0): the whole graph as the
        // screen of its map view (`GraphMapView`), one frame per page.
        join("app", "(admin)", "entities", "entity-graph-view.tsx"),
        join("app", "_lib", "beside", "beside-panel.tsx"),
        join("app", "open", "_views", "automation-view.tsx"),
        join("app", "open", "_views", "capability-view.tsx"),
        // A record: its body (`EntityBody`) or the page chosen for it
        // (`ObjectVersions`), one frame at a time.
        join("app", "open", "_views", "entity-view.tsx"),
        join("app", "open", "_views", "playbook-view.tsx"),
        join("app", "open", "_views", "run-view.tsx"),
        // The cell page draws its version's Preview (`CellVersionPreview`).
        join(
          "app",
          "(admin)",
          "display",
          "blocks",
          "cells",
          "_lib",
          "cell-console.tsx"
        ),
        join("app", "(admin)", "projects", "[id]", "page.tsx"),
        // A kind's own page draws the Home someone chose for the kind (its
        // `entity-profile` binding, through `ScopeHome`) and the Home picker's
        // live preview (`HomePicker`): one Home frame at most, none for a
        // role or an empty kind (founder, 22 Dec 2026, Kind Home).
        join("app", "(admin)", "kinds", "_lib", "kind-page.tsx"),
        // A goal: its Home in the whole view (`ObjectVersions`) and the Home
        // picker's live preview (`HomePicker`), one frame, none for a goal
        // with no Home (`goal-object.test.tsx`).
        join("app", "_lib", "object", "views", "goal-object.tsx"),
        // "Create its page" on a space, a project or a goal: the Home picker's
        // preview, while it is open (`object-versions.dom.test.tsx`).
        join("app", "_lib", "object", "views", "create-its-page.tsx"),
        // A session: the page chosen for it (`ObjectVersions`), one frame.
        join("app", "_lib", "object", "views", "session-body.tsx"),
        // A project's map (design note 39964291 §3): the Map row of its
        // sidebar, the `space-map` cell anchored to the project, one frame.
        join("app", "(admin)", "projects", "[id]", "map", "page.tsx"),
        // A space's map on its own page: where the picture on its default Home
        // leads, the same cell anchored to the space, one frame.
        join("app", "(admin)", "workspaces", "[id]", "map", "page.tsx"),
        // The lens header's About panel draws the project's editable mark
        // (`EditableIdentityMark`, the bundle's icon-picker cell): one frame,
        // mounted only while the panel is open.
        join("app", "(admin)", "components", "lens-header.tsx"),
        // A space seen inside its project draws the space's Home narrowed to
        // the project (`ScopeHome`), like the space and project pages.
        join(
          "app",
          "(admin)",
          "projects",
          "[id]",
          "spaces",
          "[spaceId]",
          "page.tsx"
        ),
        // Storage's page mounts the forecast section (`ForecastSection`).
        join("app", "(admin)", "disk", "page.tsx"),
        // Pod health's page mounts its sections (`HealthSections`): one
        // frame per page.
        join("app", "(admin)", "health", "page.tsx"),
        join("app", "(admin)", "workspaces", "[id]", "page.tsx"),
        join("app", "open", "[type]", "[id]", "OpenSurface.tsx"),
        join("app", "open", "_views", "attached-surface-view.tsx"),
        // A conversation's page and beside panel draw its room
        // (`ChannelRoom`, frame contract 34: `channel-view.test.tsx`).
        join("app", "open", "_views", "channel-view.tsx"),
        // (`entity-view.tsx` is a first-order site now: it places the page
        // cell itself, frame contract 37.)
        // A member's space page: its Home and its map tab, as a project's
        // (`map-view.test.tsx`).
        join("app", "open", "_views", "map-view.tsx"),
        // A project's hosted page (lane G2): its Home (`ScopeHome`) and its
        // map tab (`SpaceMap`), one frame each, only the open tab mounted
        // (`project-view.test.tsx`).
        join("app", "open", "_views", "project-view.tsx"),
        join("app", "proposal", "[id]", "ProposalReviewCard.tsx"),
      ].sort()
    );
  });

  it("a body frames at most ONE entity card, and every module frame mounts lazily", () => {
    // Each module frame carries the renderer bundle (about 3 MB of srcdoc).
    // A body with twenty record embeds must not mount twenty: the body picks
    // its framed cards (`entityFrameNodes`, capped by
    // `MAX_FRAMED_ENTITY_CARDS`), every other card is its identity card, and
    // each frame mounts only near the viewport (`observeNear`). Behaviour:
    // `embed-view.test.tsx` ("a body runs at most …"), `module-frame.test.tsx`.
    const content = ["app", "_lib", "object", "content"];
    const body = (name: string) =>
      FILES.find((f) => f.path === join(...content, name))?.body ?? "";
    const embed = body("embed-view.tsx");
    expect(embed).toMatch(/export const MAX_FRAMED_ENTITY_CARDS = 1;/);
    // The card slot is reached only within the cap.
    expect(embed).toMatch(/if \(!subject \|\| !mayFrame\) return identity;/);
    const markdown = body("markdown-view.tsx");
    expect(markdown).toMatch(/entityFrameNodes\(tree\)/);
    expect(markdown).toMatch(/<EmbedBodyContext\.Provider\b/);
    expect(markdown).toMatch(/node=\{node\}/);
    const frame = body("module-frame.tsx");
    // No srcdoc is built before the frame is near.
    expect(frame).toMatch(/refusal \|\| !near\s*\?\s*""/);
    expect(frame).toMatch(/useNearViewport\(/);
  });

  it("draws an image only through the one image door", () => {
    // `app/_lib/media/media-view.tsx` signs on the reader's own floor, draws
    // only allowlisted rasters and never loads an outside address. A second
    // `<img>` (or `next/image`, which would fetch and cache a signed URL on
    // the console's server) would skip all three.
    // The diagram's blob image (pinned above) is the one other site.
    const door = join("app", "_lib", "media", "media-view.tsx");
    const diagram = join(
      "app",
      "_lib",
      "object",
      "content",
      "mermaid-fence.tsx"
    );
    const imgs = FILES.filter((f) => !f.test && /<img\b/.test(f.body));
    expect(imgs.map((f) => f.path).sort()).toEqual([door, diagram].sort());
    const nextImage = FILES.filter((f) =>
      /["']next\/image["']|\bnew Image\(/.test(f.body)
    );
    expect(nextImage.map((f) => f.path)).toEqual([]);
  });

  it("plays video and audio only through the one media door", () => {
    // The door signs on the reader's own floor and decides on the type the pod
    // SIGNED, against three allowlists that never overlap. A second `<video>`
    // or `<audio>` would play whatever it was handed, from any address, with
    // none of that. (`SpatialMediaPreview` is the app's door, not this one.)
    const door = join("app", "_lib", "media", "media-view.tsx");
    const players = FILES.filter(
      (f) => !f.test && /<(video|audio)\b/.test(f.body)
    );
    expect(players.map((f) => f.path)).toEqual([door]);
    // Non-vacuity: the scan can still see both elements where they live.
    const body = FILES.find((f) => f.path === door)?.body ?? "";
    expect(body).toMatch(/<video\b/);
    expect(body).toMatch(/<audio\b/);
    // A player never autoplays and never loads the whole file up front.
    expect(body).not.toMatch(/\bautoPlay\b/i);
    expect(body).not.toMatch(/preload=["']auto["']/);
    // The door hands a player only a `src` it got from the signing: a literal
    // address in a media element is the pod's signed URL replaced by a guess.
    expect(body).not.toMatch(/<(video|audio)\b[^>]*\bsrc=["']https?:/);
  });
});
