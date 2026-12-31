import { isLabPod } from "@synap/shared-utils";

/** The `source` stored on a lab preview's rows (the catalog source is `synap`). */
export const LAB_PREVIEW_SOURCE = "lab-preview" as const;

/**
 * Whether a bundle's source stands for Synap's own ON THIS POD because it is a
 * preview of it: only on a lab pod, whose preview door (pod admin only) held
 * the bundle to Synap's fence when it installed it. On any other pod the
 * source is worth nothing, whoever wrote it.
 */
export const isLabPreviewSource = (source: string | null | undefined) =>
  source === LAB_PREVIEW_SOURCE && isLabPod();
