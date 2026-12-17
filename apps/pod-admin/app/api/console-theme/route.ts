/**
 * Console theme — `/api/console-theme`, the door behind Settings › Appearance.
 *
 *   GET     what the pod holds, whether it is valid, and the bundled examples
 *   POST    check a file (nothing is stored): `{ ok, errors }`
 *   PUT     validate, then store it on the pod (`consoleTheme.set`, pod admins)
 *   DELETE  back to the console's own look (`consoleTheme.clear`, pod admins)
 *
 * Every call needs a signed-in session; the POD re-checks the pod-admin role on
 * the two writes, so a member gets its refusal, not a stored file. A write must
 * come from this origin. The text is validated here with the SAME compiler every
 * page read uses (`lib/theme-file.ts`), so what is stored is what will apply;
 * and it is validated again on every read, so a file stored some other way can
 * never reach a page unchecked. Pod calls go through the raw caller
 * (`lib/pod-trpc.ts`): the typed client does not know a new procedure until the
 * contracts are republished.
 */

import { apiSessionDenial } from "../../../lib/kratos";
import { callPodMutation, callPodQuery } from "../../../lib/pod-trpc";
import { MAX_THEME_BYTES } from "../../../lib/theme-file";
import {
  bundledThemes,
  checkThemeText,
  forgetPodTheme,
} from "../../../lib/theme-source";

export const dynamic = "force-dynamic";

type PodTheme = { css: string | null; updatedAt: string | null };

/** A write must come from this origin (the cookie is the only credential). */
function foreignOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.headers.get("host");
  } catch {
    return true;
  }
}

async function readCss(req: Request): Promise<string | Response> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > MAX_THEME_BYTES * 2)
    return Response.json({ error: "That file is too large." }, { status: 413 });
  const body = (await req.json().catch(() => null)) as { css?: unknown } | null;
  if (typeof body?.css !== "string" || body.css.trim() === "")
    return Response.json({ error: "No theme text was sent." }, { status: 400 });
  return body.css;
}

export async function GET(req: Request) {
  const denied = await apiSessionDenial(req);
  if (denied) return denied;
  const res = await callPodQuery<PodTheme>(
    "consoleTheme.get",
    undefined,
    req.headers
  );
  const examples = bundledThemes();
  if (!res.ok) {
    // An older pod has no such procedure: the page says so rather than erroring.
    return Response.json({
      supported: false,
      css: null,
      updatedAt: null,
      errors: [],
      examples,
    });
  }
  const checked = res.data.css ? checkThemeText(res.data.css) : null;
  return Response.json({
    supported: true,
    css: res.data.css,
    updatedAt: res.data.updatedAt,
    errors: checked && !checked.ok ? checked.errors : [],
    examples,
  });
}

export async function POST(req: Request) {
  const denied = await apiSessionDenial(req);
  if (denied) return denied;
  const css = await readCss(req);
  if (css instanceof Response) return css;
  const result = checkThemeText(css);
  return Response.json(
    result.ok ? { ok: true, errors: [] } : { ok: false, errors: result.errors }
  );
}

export async function PUT(req: Request) {
  const denied = await apiSessionDenial(req);
  if (denied) return denied;
  if (foreignOrigin(req))
    return Response.json(
      { error: "Cross-origin request refused." },
      { status: 403 }
    );
  const css = await readCss(req);
  if (css instanceof Response) return css;
  const result = checkThemeText(css);
  if (!result.ok)
    return Response.json({ ok: false, errors: result.errors }, { status: 422 });
  const res = await callPodMutation<{ updatedAt: string }>(
    "consoleTheme.set",
    { css },
    req.headers
  );
  if (!res.ok)
    return Response.json({ error: res.message }, { status: res.status });
  forgetPodTheme();
  return Response.json({ ok: true, updatedAt: res.data.updatedAt });
}

export async function DELETE(req: Request) {
  const denied = await apiSessionDenial(req);
  if (denied) return denied;
  if (foreignOrigin(req))
    return Response.json(
      { error: "Cross-origin request refused." },
      { status: 403 }
    );
  const res = await callPodMutation<{ cleared: true }>(
    "consoleTheme.clear",
    undefined,
    req.headers
  );
  if (!res.ok)
    return Response.json({ error: res.message }, { status: res.status });
  forgetPodTheme();
  return Response.json({ ok: true });
}
