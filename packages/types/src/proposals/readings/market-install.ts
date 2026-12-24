/**
 * A marketplace install request (`capability.install`) for a WORKSPACE
 * TEMPLATE, read as what approving it makes: "Install the Finance space",
 * with the package's own one line (report 7aed31fc, 2026-12-17).
 *
 * It read "Install Tool": the generic verb + the request's target type
 * (`capability`, whose word is Tool), because the row named no object and the
 * card then listed its raw fields (Kind, Slug, Params, Version…). The pod now
 * stamps the catalog row's `name` and `description` on the request when it
 * files it (`marketInstallCardWords`, pinned against revision); a request
 * filed before that names its slug, humanized.
 *
 * An extension makes no space: it is added to its base ("Add {name} to
 * {base}", `addsTo`); a suite neither ("Install {name}", `suite`). Both are
 * stamped by the pod; a request filed without them reads as a space.
 *
 * Only a template: a tool, a card or an automation install keeps the generic
 * title, which names the package through the same `name` (`proposalSubjectName`).
 */

import { humanizeToken } from "../../vocabulary/index.js";
import { proposalsT } from "../copy.js";

/** The request type `runMarketInstall` files. */
export const MARKET_INSTALL_PROPOSAL_TYPE = "capability.install" as const;

export interface MarketInstallReading {
  /** What approving does: "Install the Finance space", "Add X to Y". */
  title: string;
  /** The template's name as the card says it. */
  name: string;
  /** The package's one line from the catalog, when the request carries it. */
  description: string | null;
}

const text = (v: unknown): string | null =>
  typeof v === "string" && v.trim() ? v.trim() : null;

/**
 * The reading of a template install request, or null for any other request
 * (a caller then keeps its own title).
 */
export function describeMarketInstallProposal(p: {
  proposalType?: string | null;
  data?: unknown;
}): MarketInstallReading | null {
  if (p.proposalType !== MARKET_INSTALL_PROPOSAL_TYPE) return null;
  const data =
    p.data && typeof p.data === "object"
      ? (p.data as Record<string, unknown>)
      : null;
  if (!data || data.kind !== "template") return null;
  const slug = text(data.slug);
  const name = text(data.name) ?? (slug ? humanizeToken(slug) : null);
  if (!name) return null;
  const base = text(data.addsTo);
  const t = proposalsT();
  return {
    title: base
      ? t("proposals.reading.install.extension", { name, base })
      : data.suite === true
        ? t("proposals.reading.install.suite", { name })
        : t("proposals.reading.install.space", { name }),
    name,
    description: text(data.description),
  };
}
