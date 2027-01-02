"use client";

/**
 * The drawing of a link pack: items on the left, what they link to on the
 * right, one line per link (dashed when the agent could not confirm it, faded
 * when the reviewer left it out). It repeats the list below, so the drawing is
 * hidden from assistive tech and a one-line summary says the same in words;
 * the list stays the source of truth. Renders nothing for a pack over the
 * size limit. The layout is pure (`link-picture-layout.ts`).
 */

import { useState } from "react";
import { Button } from "@heroui/react";
import { proposalPageT } from "./copy";
import {
  layoutLinkPicture,
  LINK_PICTURE_GEOMETRY,
  showsLinkPicture,
  type LinkPictureInput,
} from "./link-picture-layout";

/** One-line label that fits the gutter. */
function clip(name: string, max = 16): string {
  return name.length > max ? `${name.slice(0, max - 1)}…` : name;
}

export function LinkPicture({ links }: { links: readonly LinkPictureInput[] }) {
  const t = proposalPageT();
  const [picture, setPicture] = useState(true);
  if (!showsLinkPicture(links.length)) return null;
  const layout = layoutLinkPicture(links);
  const g = LINK_PICTURE_GEOMETRY;
  return (
    <div data-link-picture="" className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <span className="type-meta text-foreground/70">
          {t("pack.picture.summary", {
            items: layout.keptItems,
            targets: layout.keptTargets,
          })}
        </span>
        <Button
          size="sm"
          variant="light"
          aria-pressed={picture}
          className="h-7 min-w-0 px-1 type-meta text-foreground/65"
          onPress={() => setPicture((v) => !v)}
        >
          {t("pack.picture.toggle")}
        </Button>
      </div>
      {picture && (
        <svg
          className="max-w-full text-foreground"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-hidden="true"
          focusable="false"
        >
          {layout.edges.map((e) => (
            <line
              key={e.key}
              stroke="currentColor"
              strokeOpacity={e.leftOut ? 0.12 : e.doubtful ? 0.45 : 0.55}
              strokeWidth={1.25}
              strokeDasharray={e.doubtful ? "3 3" : undefined}
              x1={e.x1}
              y1={e.y1}
              x2={e.x2}
              y2={e.y2}
            />
          ))}
          {layout.items.map((n) => (
            <g key={n.key}>
              <circle cx={n.x} cy={n.y} r={g.dotRadius} fill="currentColor" />
              <text
                x={n.x - g.dotRadius * 2}
                y={n.y}
                textAnchor="end"
                dominantBaseline="central"
                className="type-label"
                fill="currentColor"
                fillOpacity={0.8}
              >
                {clip(n.name)}
              </text>
            </g>
          ))}
          {layout.targets.map((n) => (
            <g key={n.key}>
              <circle cx={n.x} cy={n.y} r={g.dotRadius} fill="currentColor" />
              <text
                x={n.x + g.dotRadius * 2}
                y={n.y}
                textAnchor="start"
                dominantBaseline="central"
                className="type-label"
                fill="currentColor"
                fillOpacity={0.8}
              >
                {clip(n.name)}
              </text>
            </g>
          ))}
        </svg>
      )}
    </div>
  );
}
