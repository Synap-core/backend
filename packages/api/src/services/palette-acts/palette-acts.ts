/**
 * `palette.acts`: which acts of the person's OWN tools fit what they typed
 * (design 0d156604). Someone types `mysite.com`, an email address or a link,
 * and nothing else; this answers at most three tool rows, one per tool.
 *
 * THE POD KNOWS NO TOOL BY NAME. Two declarations are read, never a table
 * here: a verb's `offer` (`skills.offer`: a domain or an email address) and a
 * reader's `urls` (the one url-reader door: a link).
 *
 * NOTHING IS RUN AND NOTHING IS SENT. A tool learns nothing until the person
 * chooses its row, and the run then goes through its own door and gate. What
 * was typed is matched here, on the pod, and our code neither stores nor logs
 * it. The web server's access log may still keep the request address that
 * carries it (finding "What a person types in search can be kept in the web
 * server's access log").
 *
 * THE ROW'S WORDS NEVER STAND IN FOR THE ACT. An `offer` may change with no
 * new approval, so each act carries the verb's own `name`, made from its id,
 * beside the package's `text`: a form's title and a review card show the
 * name and the tool, never `text`. A verb that writes says so (`writes`).
 *
 * A PACKAGE'S WORD THAT IT ONLY READS IS TAKEN FROM THE OFFICIAL CATALOG ONLY.
 * A package names itself and its verb, so one could dress a verb that takes
 * what was typed as a harmless search. Any other package's row opens the form
 * first, every time, with the tool and its `publisher` named. A pasted link is
 * held the same way: only an official reader may get it from one choice. (The
 * Library's own "Read with X" is not this row: the person opened a kept item
 * and picked the tool by its name.)
 *
 * Order: a reader of this exact address, then what only reads and starts at
 * once, then what opens a form, then what writes; equal, by the tool's name.
 * A tool that is installed but off or not connected is ONE row, only when
 * nothing ready fits; a tool that is not installed is silence.
 *
 * This file is pure. The reads and the access rule are in
 * `palette-acts.deps.ts`. A failed read THROWS: it is never "no tool fits".
 */
import { OFFICIAL_SOURCE_ID } from "@synap-core/types/marketplace-source";
import type { UrlReaderOffer } from "@synap-core/types/url-read";
import {
  lonelyShapeOf,
  offerValueOf,
  PALETTE_ACTS_MAX,
  type LonelyShape,
  type PaletteAct,
  type PaletteActsAnswer,
} from "@synap-core/types/verb-offer";
import {
  humanizeToken,
  isKnownToolName,
  resolveToolLabel,
} from "@synap-core/types/vocabulary";
import {
  projectWithSource,
  withheldWithSource,
  type WithheldReason,
} from "../capabilities/action-projection.js";
import {
  capabilityCardLink,
  resolveCapabilityBlock,
} from "../capabilities/capability-enable-link.js";
import type { RegistryCapability } from "../capabilities/capability-registry.js";
import {
  defaultPaletteActsDeps,
  type PaletteActsContext,
  type PaletteActsDeps,
} from "./palette-acts.deps.js";

/**
 * The approved verb's own name, in words, from its id. A verb nobody named is
 * humanized, never the vocabulary's generic "a tool": this is what the person
 * says yes to.
 */
function verbName(verbId: string): string {
  return isKnownToolName(verbId)
    ? resolveToolLabel(verbId, "imperative")
    : humanizeToken(verbId);
}

/** What a row belongs to: its package, else the brick itself. One row each. */
const toolKeyOf = (row: Pick<RegistryCapability, "containerId" | "id">) =>
  row.containerId ?? row.id;
const toolNameOf = (row: Pick<RegistryCapability, "containerName" | "name">) =>
  row.containerName ?? row.name;

type Offer = Extract<PaletteAct, { kind: "offer" }>;
type Keyed<A extends PaletteAct = PaletteAct> = { key: string; act: A };

const offerOf = (row: RegistryCapability, verbId: string) =>
  row.verbs?.find((v) => v.id === verbId)?.offer;

function compareOffers(a: Keyed<Offer>, b: Keyed<Offer>): number {
  const rank = ({ act }: Keyed<Offer>) =>
    (act.writes ? 2 : 0) + (act.start === "form" ? 1 : 0);
  return (
    rank(a) - rank(b) ||
    a.act.tool.localeCompare(b.act.tool) ||
    a.act.verbId.localeCompare(b.act.verbId)
  );
}

/** The offers that can run now, best first. */
function readyOffers(
  rows: RegistryCapability[],
  shape: LonelyShape
): Keyed<Offer>[] {
  return projectWithSource(rows)
    .flatMap(({ action, source }): Keyed<Offer>[] => {
      const row = source as RegistryCapability;
      const offer = action.verbId ? offerOf(row, action.verbId) : undefined;
      const value = offer ? offerValueOf(shape, offer.accepts) : null;
      if (!action.verbId || !offer || value === null) return [];
      return [
        {
          key: toolKeyOf(row),
          act: {
            kind: "offer",
            verbId: action.verbId,
            text: offer.text,
            name: verbName(action.verbId),
            tool: toolNameOf(row),
            publisher: offer.publisher,
            input: offer.input,
            value,
            writes: offer.writes,
            start:
              offer.publisher !== OFFICIAL_SOURCE_ID ||
              offer.writes ||
              offer.needsForm
                ? "form"
                : "now",
          },
        },
      ];
    })
    .sort(compareOffers);
}

/** The readers of the link that can run now, in the reader door's own order. */
function readyReaders(offers: readonly UrlReaderOffer[], url: string): Keyed[] {
  return offers.flatMap((o): Keyed[] =>
    // No verb: the pod's own reader, which "Keep this link" already uses.
    o.state === "ready" && o.verbId
      ? [
          {
            key: o.capabilityId ?? o.verbId,
            act: {
              kind: "read_link",
              verbId: o.verbId,
              // `web.read`'s parameter for the link.
              input: "url",
              value: url,
              name: verbName(o.verbId),
              tool: o.name,
              publisher: o.publisher ?? null,
              billed: o.billing === "account",
              start: o.publisher === OFFICIAL_SOURCE_ID ? "now" : "form",
            },
          },
        ]
      : []
  );
}

/** Reasons the person can undo on the tool's own page. */
const PERSON_FIXES: ReadonlySet<WithheldReason> = new Set([
  "not_enabled",
  "not_connected",
]);

/** The installed tools that would fit once turned on or connected. */
function turnOns(
  rows: RegistryCapability[],
  readers: readonly UrlReaderOffer[],
  shape: LonelyShape
): PaletteAct[] {
  const fromReaders = readers.flatMap((o): PaletteAct[] =>
    o.state === "enable" || o.state === "connect"
      ? [
          {
            kind: "turn_on",
            tool: o.name,
            need: o.state,
            ...pageOf(capabilityCardLink(o.capabilityId, o.state).url),
          },
        ]
      : []
  );
  const fromOffers = withheldWithSource(rows)
    .flatMap(({ verbId, source, reasons }): PaletteAct[] => {
      const row = source as RegistryCapability;
      const offer = offerOf(row, verbId);
      if (!offer || offerValueOf(shape, offer.accepts) === null) return [];
      if (!reasons.every((r) => PERSON_FIXES.has(r))) return [];
      const need = reasons.includes("not_connected") ? "connect" : "enable";
      const tool = toolNameOf(row);
      const door = resolveCapabilityBlock({
        name: tool,
        containerId: row.containerId ?? null,
        connection:
          need === "connect"
            ? {
                required: true,
                kind: "provider",
                provider: row.connection?.provider ?? "",
                state: "missing",
              }
            : null,
        enabled: false,
      });
      return [{ kind: "turn_on", tool, need, ...pageOf(door?.url) }];
    })
    .sort((a, b) => a.tool.localeCompare(b.tool));
  return [...fromReaders, ...fromOffers];
}

const pageOf = (url: string | undefined) => (url ? { url } : {});

/** PURE: the rows for one shape, over the caller's own registry rows. */
export function choosePaletteActs(
  shape: LonelyShape,
  rows: RegistryCapability[],
  readers: readonly UrlReaderOffer[]
): PaletteAct[] {
  const seen = new Set<string>();
  const links = shape.kind === "link" ? readyReaders(readers, shape.url) : [];
  const ready = [...links, ...readyOffers(rows, shape)].filter(
    ({ key }) => !seen.has(key) && !!seen.add(key)
  );
  if (ready.length > 0)
    return ready.slice(0, PALETTE_ACTS_MAX).map(({ act }) => act);
  return turnOns(rows, readers, shape).slice(0, 1);
}

/**
 * The acts that fit `text` for this person, in this lens. Ordinary words read
 * nothing at all: only a text that is ONE link, site or email address does.
 *
 * @throws when the registry or the readers cannot be read, or the lens is a
 * space the person may not open.
 */
export async function paletteActs(
  ctx: PaletteActsContext,
  text: string,
  deps: PaletteActsDeps = defaultPaletteActsDeps
): Promise<PaletteActsAnswer> {
  const shape = lonelyShapeOf(text);
  if (!shape) return { shape: null, acts: [] };
  const lens = await deps.resolveLens(ctx);
  const [rows, readers] = await Promise.all([
    // A link that names a page inside a site is no domain: no offer fits it.
    shape.kind === "link" && !shape.hostname
      ? []
      : deps.loadOfferRows({ ...ctx, workspaceId: lens }),
    shape.kind === "link"
      ? deps.readersOf({ ...ctx, workspaceId: lens }, shape.url)
      : [],
  ]);
  return { shape: shape.kind, acts: choosePaletteActs(shape, rows, readers) };
}
