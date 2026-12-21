/**
 * The console's frame policy: ONE response header, built here and nowhere
 * else, that stops a stored page from sending the frame it runs in to an
 * outside address (finding 24f75df1, report 5d5f083d gap G1).
 *
 * THE GAP. A stored HTML page runs in `<iframe sandbox="allow-scripts"
 * srcdoc>` (`html-frame.tsx`, `module-frame.tsx`). The sandbox and the
 * frame's own `<meta>` policy stop its requests, but not `location = url` or
 * `<meta http-equiv="refresh">`: the frame leaves for that URL, and whatever
 * the page read can ride in it. The host sees the frame's second `load` only
 * after the request has left.
 *
 * THE POLICY. `frame-src 'none'` on the console's own responses. Every frame
 * the console draws is a `srcdoc` document (inventory in
 * `frame-csp.test.ts`): `about:srcdoc` is never fetched (HTML "navigate"),
 * so the frame-src check, a check on a fetch (CSP3 §6.1.5.1, pre-request
 * check), does not apply to it, and the frames keep working. A frame that
 * navigates to a URL is a fetch of destination `iframe`, whose effective
 * directive is `frame-src` (CSP3 §6.8.1): refused. Measured in Chromium, not
 * inferred: the PR that added this file records the run.
 *
 * A srcdoc frame inherits a clone of its parent's policy container (HTML
 * §7.1.7, "determine navigation params policy container", step 2), so this
 * policy also holds INSIDE every frame. It adds nothing there: the frame's
 * own policy (`buildCellFrameCsp`, `buildCellModuleFrameCsp`) already says
 * `frame-src 'none'`, and this header names no other directive.
 *
 * NO `child-src`. With `frame-src` present, `child-src` no longer governs
 * frames; it would only become the fallback of `worker-src` (CSP3 §6.8.3:
 * frame-src → child-src → default-src; worker-src → child-src → script-src
 * → default-src), restricting workers the console and its frames start
 * today. It would add a risk and no protection.
 *
 * THE SWITCH. `POD_ADMIN_FRAME_CSP` (deploy/.env, read per request, so a
 * restart of the console applies it; no rebuild):
 *   enforce (default)  `Content-Security-Policy`: the navigation is refused.
 *   report-only        `Content-Security-Policy-Report-Only`: nothing is
 *                      blocked; a page that tries to leave is reported in the
 *                      reader's browser console.
 *   off                no header (the state before this file).
 * An unknown value falls back to the default, enforce: a typo never lowers
 * the protection.
 *
 * ENFORCED BY DEFAULT (founder, 8 Dec 2026): every pod is protected without
 * anyone setting anything. Proven in a real browser (Chromium; Firefox and
 * WebKit not run): off and report-only let a stored page's frame navigate
 * out, enforce refuses it with a frame-src violation, and the srcdoc frames
 * work in all three.
 *
 * ROLLBACK, one switch: `synap config set POD_ADMIN_FRAME_CSP off`, then
 * restart the pod-admin container. `report-only` stays selectable the same
 * way.
 *
 * Not covered: published pages (rendered by the consuming site, report gap
 * G3), and pages excluded from the proxy matcher (`/login`, `/setup`, ...),
 * which draw no stored page.
 */

export const FRAME_CSP_ENV = "POD_ADMIN_FRAME_CSP" as const;

export const FRAME_CSP_MODES = ["report-only", "enforce", "off"] as const;
export type FrameCspMode = (typeof FRAME_CSP_MODES)[number];

export const FRAME_CSP_DEFAULT_MODE: FrameCspMode = "enforce";

/** The policy text: every source a child frame of the console may load. */
export const FRAME_CSP_POLICY = "frame-src 'none'";

/** The env value, read into a mode; empty or unknown is the default. */
export function frameCspMode(raw: string | undefined | null): FrameCspMode {
  const value = (raw ?? "").trim().toLowerCase();
  return (FRAME_CSP_MODES as readonly string[]).includes(value)
    ? (value as FrameCspMode)
    : FRAME_CSP_DEFAULT_MODE;
}

/** The header to set for a mode, or null when the policy is off. */
export function frameCspHeader(
  mode: FrameCspMode
): { name: string; value: string } | null {
  switch (mode) {
    case "off":
      return null;
    case "enforce":
      return { name: "Content-Security-Policy", value: FRAME_CSP_POLICY };
    case "report-only":
      return {
        name: "Content-Security-Policy-Report-Only",
        value: FRAME_CSP_POLICY,
      };
  }
}

/**
 * The confirm sheet (`/proposal/<id>?sheet=1`, an app's popup): the page where
 * a person's tap approves for an app. It must never be drawn inside a frame,
 * or the app could put its own buttons over the pod's Approve (clickjacking).
 * `frame-ancestors 'none'` is ENFORCED on it whatever `POD_ADMIN_FRAME_CSP`
 * says (the switch rolls back the stored-page policy, not this one), and is
 * folded into the one `Content-Security-Policy` header when that is enforced.
 * `frame-ancestors` is ignored in a report-only policy, so it never rides there.
 */
export const SHEET_FRAME_ANCESTORS = "frame-ancestors 'none'";

/** The frame headers for one response: the mode's policy, plus the sheet's. */
export function frameCspHeaders(
  mode: FrameCspMode,
  sheet: boolean
): { name: string; value: string }[] {
  const base = frameCspHeader(mode);
  if (!sheet) return base ? [base] : [];
  if (base && base.name === "Content-Security-Policy") {
    return [
      { name: base.name, value: `${base.value}; ${SHEET_FRAME_ANCESTORS}` },
    ];
  }
  return [
    ...(base ? [base] : []),
    { name: "Content-Security-Policy", value: SHEET_FRAME_ANCESTORS },
  ];
}

/** Is this request the confirm sheet? (`/proposal/<id>` with `?sheet=1`.) */
export function isSheetRequest(
  pathname: string,
  search: URLSearchParams
): boolean {
  return /^\/proposal\/[^/]+\/?$/.test(pathname) && search.get("sheet") === "1";
}
