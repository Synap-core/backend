/**
 * Compile-time only: every {@link SignalKind} is one the lens row shapes
 * (`LensSignalKind`, `@synap-core/types/lens`). A new kind fails the build here
 * until it is listed there, where its row then needs a case.
 */
import type { LensSignalKind } from "@synap-core/types/lens";
import type { SignalKind } from "./needs-you-union.js";

type AssertNever<T extends never> = T;
export type EverySignalKindHasALensRow = AssertNever<
  Exclude<SignalKind, LensSignalKind>
>;
