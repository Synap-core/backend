/**
 * Display › Renderers › Packs: the pod's renderer packs and who draws what
 * (decision d69849d3), as ONE pure view over `renderers.status` (its `packs`
 * and `choices`). The card draws it; the one write is `renderers.setChoices`
 * (a patch) and the one removal `renderers.removePack`, both a person's act.
 *
 *   packs   each installed pack, oldest install first: its name, when its
 *           version was installed (the version itself on demand),
 *           whether it is the default pack, and what its ⋯ menu offers
 *           (Make default when it is not; Remove when another pack stays)
 *   rows    each content type a pack OTHER than the default declares
 *           (`packContentTypes`), by group (Documents · Views · Records ·
 *           Engine pages · Console, `groupContentTypes`), with the packs
 *           that cover it; a type only the default pack draws offers no
 *           choice and is left out (OMIT, rule ui-composition)
 *
 * The Packs card shows only with two packs or more: with one pack there is
 * nothing to manage and Synap's card above already names the pack. Who
 * draws what is the page's own tab (`RENDERERS_TAB_PARAM` = `WHO_DRAWS_TAB`,
 * deep-linkable): with one pack it invites to add a second.
 */

import { packContentTypes } from "@synap-core/types/renderables";
import type {
  RenderersPack,
  RenderersStatus,
} from "../../../../_lib/object/content/use-object-renderer";
import {
  groupContentTypes,
  type ContentTypeGroup,
} from "../../../../_lib/object/content/local-pack/local-pack-model";
import { SYNAP_RENDERERS_SLUG } from "./renderers-model";

/**
 * Display › Renderers' tabs live in the address (`UrlTabs`), so a link lands
 * on one: `?tab=who-draws`. The first tab (the renderers themselves) is the
 * address with no `tab`.
 */
export const RENDERERS_TAB_PARAM = "tab";
export const RENDERERS_TAB = "renderers";
export const WHO_DRAWS_TAB = "who-draws";

/** One installed pack, as the Packs list draws it. */
export interface PackRowView {
  slug: string;
  /** Synap's own pack has a name; any other is named by its slug. */
  synap: boolean;
  /** The machine version: shown only on demand (a tooltip), never as the line. */
  version: string;
  /** When its current version was installed (ISO): the line a person reads. */
  versionInstalledAt: string | null;
  isDefault: boolean;
  /** ⋯ menu: what it offers, in order. */
  menu: Array<"make-default" | "remove">;
}

/** One content type a person may hand to another pack. */
export interface TypeRowView {
  type: string;
  /** The pack chosen for it; null = the default pack draws it. */
  chosen: string | null;
  /** The packs other than the default that declare it, by slug. */
  options: string[];
}

export interface PacksView {
  /** Two packs or more: the section shows. */
  show: boolean;
  /** The default pack's slug (the chosen default, else the oldest install). */
  defaultSlug: string | null;
  packs: PackRowView[];
  groups: Array<{ group: ContentTypeGroup; rows: TypeRowView[] }>;
}

/** A pack's content types (what its `defaults` declare). */
function typesOf(pack: RenderersPack): string[] {
  return packContentTypes(pack.defaults);
}

/** The default pack, as `renderers.status` describes it. */
function defaultPackOf(status: RenderersStatus): RenderersPack | null {
  return (
    (status.choices.default
      ? status.packs.find((p) => p.slug === status.choices.default)
      : undefined) ??
    status.packs[0] ??
    null
  );
}

/**
 * (status, the draft of type choices) → the section. `draft` is what the
 * person picked and has not saved yet, by content type (null = the default
 * pack); absent types read as saved.
 */
export function packsView(
  status: RenderersStatus,
  draft: Readonly<Record<string, string | null>> = {}
): PacksView {
  const def = defaultPackOf(status);
  const defaultSlug = def?.slug ?? null;
  const packs = status.packs.map((p): PackRowView => ({
    slug: p.slug,
    synap: p.slug === SYNAP_RENDERERS_SLUG,
    version: p.version,
    versionInstalledAt: p.versionInstalledAt ?? null,
    isDefault: p.slug === defaultSlug,
    menu: [
      ...(p.slug !== defaultSlug ? (["make-default"] as const) : []),
      ...(status.packs.length > 1 ? (["remove"] as const) : []),
    ],
  }));
  const others = status.packs.filter((p) => p.slug !== defaultSlug);
  const types = [...new Set(others.flatMap(typesOf))];
  // The default pack's order first (the order a person knows), then the rest.
  const ordered = def
    ? [
        ...typesOf(def).filter((t) => types.includes(t)),
        ...types.filter((t) => !typesOf(def).includes(t)),
      ]
    : types;
  const groups = groupContentTypes(ordered).map(
    ({ group, types: inGroup }) => ({
      group,
      rows: inGroup.map((type): TypeRowView => ({
        type,
        chosen:
          type in draft
            ? (draft[type] ?? null)
            : (status.choices.types[
                type as keyof typeof status.choices.types
              ] ?? null),
        options: others
          .filter((p) => typesOf(p).includes(type))
          .map((p) => p.slug),
      })),
    })
  );
  return {
    show: status.packs.length > 1,
    defaultSlug,
    packs,
    groups,
  };
}

/**
 * The `renderers.setChoices` patch for a draft: only the types whose pick
 * differs from what is saved (`null` = back to the default pack). Empty =
 * nothing to save.
 */
export function choicesPatch(
  status: RenderersStatus,
  draft: Readonly<Record<string, string | null>>
): Record<string, string | null> {
  const patch: Record<string, string | null> = {};
  for (const [type, slug] of Object.entries(draft)) {
    const saved =
      status.choices.types[type as keyof typeof status.choices.types] ?? null;
    if ((slug ?? null) !== saved) patch[type] = slug ?? null;
  }
  return patch;
}
