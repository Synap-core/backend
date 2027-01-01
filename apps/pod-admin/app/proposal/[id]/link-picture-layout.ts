/**
 * The picture of a link pack, as pure layout: items on the left, the things
 * they link to on the right, one line per link. No React, no DOM; every
 * coordinate is computed from these constants and the data.
 *
 * A pod-admin copy of the layout in app-bases `proposal-ui/linkPictureLayout`
 * (the shared renderer is not published to the registry pod-admin consumes
 * yet). Remove this copy when that package is consumed.
 */

/** Shown only up to this many links; a bigger pack is a list job. */
export const LINK_PICTURE_MAX_LINKS = 15;

export const LINK_PICTURE_GEOMETRY = {
  width: 320,
  /** Vertical distance between two nodes of the same side. */
  rowPitch: 24,
  padY: 12,
  /** Where the labels end / the lines start, as an x from each edge. */
  labelGutter: 112,
  dotRadius: 3,
} as const;

export interface LinkPictureInput {
  sourceId: string;
  sourceName: string;
  targetId: string;
  targetName: string;
  doubtful: boolean;
  /** The reviewer left this link out: it is drawn faded, not counted. */
  leftOut?: boolean;
}

export interface LinkPictureNode {
  key: string;
  name: string;
  x: number;
  y: number;
}

export interface LinkPictureEdge {
  key: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  doubtful: boolean;
  leftOut: boolean;
}

export interface LinkPictureLayout {
  width: number;
  height: number;
  items: LinkPictureNode[];
  targets: LinkPictureNode[];
  edges: LinkPictureEdge[];
  /** Items / targets with at least one link that is still in. */
  keptItems: number;
  keptTargets: number;
}

/** True when a pack of this many links gets a picture. */
export function showsLinkPicture(linkCount: number): boolean {
  return linkCount > 0 && linkCount <= LINK_PICTURE_MAX_LINKS;
}

/** Nodes in first-seen order, vertically centred against the taller side. */
export function layoutLinkPicture(
  links: readonly LinkPictureInput[]
): LinkPictureLayout {
  const g = LINK_PICTURE_GEOMETRY;
  const itemKeys = new Map<string, string>();
  const targetKeys = new Map<string, string>();
  for (const l of links) {
    if (!itemKeys.has(l.sourceId)) itemKeys.set(l.sourceId, l.sourceName);
    if (!targetKeys.has(l.targetId)) targetKeys.set(l.targetId, l.targetName);
  }
  const rows = Math.max(itemKeys.size, targetKeys.size, 1);
  const height = g.padY * 2 + (rows - 1) * g.rowPitch;
  const place = (names: Map<string, string>, x: number) => {
    const span = (names.size - 1) * g.rowPitch;
    const top = (height - span) / 2;
    return [...names].map(([key, name], i) => ({
      key,
      name,
      x,
      y: top + i * g.rowPitch,
    }));
  };
  const items = place(itemKeys, g.labelGutter);
  const targets = place(targetKeys, g.width - g.labelGutter);
  const at = (nodes: LinkPictureNode[], key: string) =>
    nodes.find((n) => n.key === key)!;
  const edges = links.map((l, i) => {
    const from = at(items, l.sourceId);
    const to = at(targets, l.targetId);
    return {
      key: `${l.sourceId}>${l.targetId}#${i}`,
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y,
      doubtful: l.doubtful,
      leftOut: !!l.leftOut,
    };
  });
  const kept = links.filter((l) => !l.leftOut);
  return {
    width: g.width,
    height,
    items,
    targets,
    edges,
    keptItems: new Set(kept.map((l) => l.sourceId)).size,
    keptTargets: new Set(kept.map((l) => l.targetId)).size,
  };
}
