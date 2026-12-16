/**
 * COMPILE FLOOR — the surface anchor kinds this zero-dependency package
 * publishes (`HubSurfaceAnchorKind`) must stay EQUAL to the canonical ones
 * (`AnchorKind` in `@synap-core/types/surfaces`, the enum every surface door
 * validates against). The copy was hand-typed and nothing checked it: the
 * `document` anchor (Look picker slice 3) was missing from it, so a client
 * typed against it could not name a document's look.
 *
 * Why a mirror at all, and why outside `src/`: see `space-brief.floor.ts`.
 * Run by `pnpm typecheck` (tsconfig.parity.json).
 */
import type { AnchorKind } from "../../types/src/surfaces/model.js";
import type { HubSurfaceAnchorKind } from "../src/types.js";

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;

export const _surfaceAnchorKind: Same<HubSurfaceAnchorKind, AnchorKind> = true;
