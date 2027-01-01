/**
 * Building blocks › Renderers' trust mark: whether Synap's catalog, which the
 * renderers are installed and updated from, is signed. Read from the ONE
 * place the pod states it, the official row of `marketplace.sources.list`
 * (its `toWire`, `@synap/api` routers/marketplace.ts), never guessed:
 *   - Signed:         the row carries the key of the last verified index
 *                     (the official source stores no key of its own:
 *                     `describeCatalogSources`, @synap/jobs
 *                     cp-catalog-sync.ts, so its row's key is set only when
 *                     the standing is verified; pinned by the test);
 *   - Held:           the signature check paused installs and updates (the
 *                     row's state says why: enforce mode only);
 *   - Not signed yet: the row's sentence is the one the pod gives when no
 *                     trust anchor exists (`officialCatalogStanding` with no
 *                     anchors, the same function the pod calls).
 * Anything else (report mode, a check that did not verify) has no mark: the
 * pod's own sentence is shown as it is.
 */
import {
  formatKeyFingerprint,
  officialCatalogStanding,
} from "@synap-core/types/marketplace-source";
import type { StatusKind } from "../../../components/status-pill";
import type { MarketSource } from "../../../marketplace/_lib/types";

export type CatalogTrust = "signed" | "unsigned" | "held";

/** The mark's word, a key of `./copy`. */
export type CatalogTrustLabel = `trust.${CatalogTrust}`;

/** The states the official row takes only when its signature holds installs. */
const HELD_STATES: ReadonlySet<MarketSource["state"]> = new Set([
  "expired",
  "invalid",
  "bad_signature",
  "key_changed",
]);

/** The sentence the pod gives while no trust anchor exists. */
const UNSIGNED_NOTICE = officialCatalogStanding({
  anchors: false,
  enforce: false,
  allowExpired: false,
  status: null,
  now: new Date(0),
}).notice;

export interface CatalogTrustView {
  trust: CatalogTrust | null;
  mark: { kind: StatusKind; label: CatalogTrustLabel } | null;
  /** The key's fingerprint (Signed), else the pod's own sentence. */
  line:
    { key: "trust.signed.line"; fingerprint: string } | { text: string } | null;
}

const MARK: Record<
  CatalogTrust,
  { kind: StatusKind; label: CatalogTrustLabel }
> = {
  signed: { kind: "healthy", label: "trust.signed" },
  unsigned: { kind: "unknown", label: "trust.unsigned" },
  held: { kind: "down", label: "trust.held" },
};

/**
 * The official row → the mark and its line; null when the pod lists no
 * official row (nothing to say, so the part is omitted).
 */
export function catalogTrustView(
  sources: readonly Pick<
    MarketSource,
    "official" | "state" | "keyFingerprint" | "message"
  >[]
): CatalogTrustView | null {
  const official = sources.find((s) => s.official);
  if (!official) return null;
  const fingerprint = formatKeyFingerprint(official.keyFingerprint);
  const trust: CatalogTrust | null = HELD_STATES.has(official.state)
    ? "held"
    : fingerprint
      ? "signed"
      : official.message !== null && official.message === UNSIGNED_NOTICE
        ? "unsigned"
        : null;
  return {
    trust,
    mark: trust ? MARK[trust] : null,
    line:
      trust === "signed" && fingerprint
        ? { key: "trust.signed.line", fingerprint }
        : official.message
          ? { text: official.message }
          : null,
  };
}
