"use client";

/**
 * A published web page, drawn for a stranger. The pod sends it composed
 * (`PublicBody.page`): its policy, its project's brand, and a
 * `window.synap.query` that answers only from what was read at publish time.
 *
 * It runs in the console's one sandboxed element (`SandboxedFrame`) with the
 * console's tokens and the person's theme handed in, as `HtmlFrame` does.
 * `HtmlFrame` itself needs the console's session (its data bridge, its
 * context read); this page mounts neither, so nothing here answers a read:
 * the frame has no host to ask. A clicked link asks first
 * (`useFrameLinkDoor`), and a page that leaves for another address is torn
 * down.
 */

import { Button } from "@heroui/react";
import { useTheme } from "next-themes";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  frameNetworkCodeRefusal,
  frameTokensCss,
  frameUsesTokens,
  wrapHtmlForFrame,
} from "@synap-core/types/cell-bridge";
import { ambientCatalogLocale } from "@synap-core/types/i18n";
import { personThemeFrameCss } from "../../../lib/theme-frame";
import { useThemeFrameCss } from "../../../lib/use-theme-frame-css";
import { frameT } from "../object/content/frame-copy";
import { useFrameLinkDoor } from "../object/content/frame-link-door";
import { NotRun, SandboxedFrame } from "../object/content/html-frame";
import { publicCopyT } from "./copy";

export function PublishedPageFrame({
  page,
  title,
  fill = false,
}: {
  page: string;
  title: string;
  /** Fill its box (the page has the whole window) instead of a card. */
  fill?: boolean;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const loads = useRef(0);
  const [run, setRun] = useState(0);
  const [left, setLeft] = useState(false);
  const refusal = useMemo(() => frameNetworkCodeRefusal(page), [page]);
  const { resolvedTheme } = useTheme();
  const themeCss = useThemeFrameCss();
  const { srcDoc, themed } = useMemo(() => {
    const tokens = frameTokensCss(
      document.styleSheets,
      getComputedStyle(document.body)
    );
    return {
      themed: Boolean(tokens) && frameUsesTokens(page),
      srcDoc: wrapHtmlForFrame(page, {
        links: true,
        tokens,
        themeCss: personThemeFrameCss(
          resolvedTheme === "dark" ? "dark" : "light"
        ),
      }),
    };
    // `themeCss`: a new theme file draws the page again, as a mode change does.
  }, [page, resolvedTheme, themeCss]);
  // A new srcdoc is a new first load, not the page leaving.
  useEffect(() => {
    loads.current = 0;
  }, [srcDoc]);
  const linkDoor = useFrameLinkDoor(frameRef, !left && !refusal, run);

  if (refusal) {
    const t = frameT();
    return (
      <div className={fill ? "p-4" : undefined}>
        <NotRun
          mark={t("refused.mark")}
          line={t("refused.line")}
          why={refusal}
        />
      </div>
    );
  }
  if (left) {
    return (
      <div
        role="alert"
        className={`flex flex-col items-start gap-2 ${fill ? "p-4" : ""}`}
      >
        <p className="text-small text-foreground/70">{frameT()("left.line")}</p>
        <Button
          size="sm"
          variant="bordered"
          radius="md"
          onPress={() => {
            loads.current = 0;
            setRun((n) => n + 1);
            setLeft(false);
          }}
        >
          {publicCopyT(ambientCatalogLocale())("page.retry")}
        </Button>
      </div>
    );
  }
  return (
    <>
      <SandboxedFrame
        key={run}
        frameRef={frameRef}
        title={title}
        srcDoc={srcDoc}
        reads="none"
        fill={fill}
        themed={themed}
        onLoad={() => {
          loads.current += 1;
          if (loads.current > 1) setLeft(true);
        }}
      />
      {linkDoor}
    </>
  );
}
