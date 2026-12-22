"use client";

import { Tab, Tabs } from "@heroui/react";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { useReplaceParams } from "../../../lib/use-replace-params";

export interface UrlTab {
  key: string;
  label: string;
  content: ReactNode;
}

/** How wide the fade over a strip's cut edge is, in px. */
const TAB_FADE_PX = 32;

/**
 * The mask that fades the strip's edge where more tabs sit out of view (a
 * phone: "Members · API keys · Conn…"), so the strip reads as one that
 * scrolls; null when every tab is in view. Pure: the strip's own scroll
 * numbers in, the CSS `mask-image` out.
 */
export function tabFadeMask(strip: {
  scrollLeft: number;
  scrollWidth: number;
  clientWidth: number;
}): string | null {
  const before = strip.scrollLeft > 1;
  const after = strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 1;
  const fade = `${TAB_FADE_PX}px`;
  if (before && after) {
    return `linear-gradient(to right, transparent, #000 ${fade}, #000 calc(100% - ${fade}), transparent)`;
  }
  if (after) {
    return `linear-gradient(to right, #000 calc(100% - ${fade}), transparent)`;
  }
  if (before) {
    return `linear-gradient(to left, #000 calc(100% - ${fade}), transparent)`;
  }
  return null;
}

/** Keeps the fade of the tab strip inside `box` in step with its scroll. */
function useTabFade(box: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const strip = box.current?.querySelector<HTMLElement>('[role="tablist"]');
    if (!strip) return;
    const apply = () => {
      const mask = tabFadeMask(strip) ?? "";
      strip.style.maskImage = mask;
      strip.style.setProperty("-webkit-mask-image", mask);
    };
    apply();
    strip.addEventListener("scroll", apply, { passive: true });
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(apply);
    observer?.observe(strip);
    return () => {
      strip.removeEventListener("scroll", apply);
      observer?.disconnect();
    };
  }, [box]);
}

/**
 * Underlined tab strip whose active tab lives in a URL query param, so deep
 * links (`?tab=installed`) land on the right tab. The first tab is the default
 * (or `defaultKey`, when the link says which tab it is for, as a map link's
 * `?layer=` does) and is encoded by omitting the param. Other params (`?focus=`) survive a
 * switch, and the history entry is replaced: a tab is a view of the page, not
 * a place to go back to. Must sit under a Suspense boundary
 * (`useSearchParams`). On a narrow screen the strip scrolls sideways, its
 * cut edge faded (`tabFadeMask`) so the tabs out of view are seen to be there.
 */
export function UrlTabs({
  param,
  ariaLabel,
  tabs,
  defaultKey: preferred,
  aliases,
}: {
  param: string;
  ariaLabel: string;
  tabs: UrlTab[];
  /** The tab shown when the param is absent; the first tab when unset or unknown. */
  defaultKey?: string;
  /** Old tab keys a link may still carry, and the tab each now means. */
  aliases?: Readonly<Record<string, string>>;
}) {
  const searchParams = useSearchParams();
  const replaceParams = useReplaceParams();
  const defaultKey = tabs.find((t) => t.key === preferred)?.key ?? tabs[0].key;
  const asked = searchParams.get(param);
  const raw = (asked && aliases?.[asked]) || asked;
  const active = tabs.find((t) => t.key === raw)?.key ?? defaultKey;
  const box = useRef<HTMLDivElement | null>(null);
  useTabFade(box);

  function setActive(next: string | number) {
    const value = String(next);
    replaceParams((params) => {
      if (value === defaultKey) params.delete(param);
      else params.set(param, value);
    });
  }

  return (
    <div ref={box} className="min-w-0">
      <Tabs
        aria-label={ariaLabel}
        variant="underlined"
        selectedKey={active}
        onSelectionChange={setActive}
        classNames={{
          // The strip never grows past its column: it scrolls inside it.
          base: "max-w-full",
          tabList: "gap-4 px-0 border-b border-foreground/[0.05] rounded-none",
          tab: "px-1 h-10",
          cursor: "bg-primary",
          tabContent:
            "text-foreground/65 group-data-[selected=true]:text-foreground text-[12.5px] font-medium",
        }}
      >
        {tabs.map((t) => (
          <Tab key={t.key} title={t.label}>
            <div className="pt-5">{t.content}</div>
          </Tab>
        ))}
      </Tabs>
    </div>
  );
}
