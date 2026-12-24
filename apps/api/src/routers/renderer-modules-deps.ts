/**
 * Real dependencies for `createRendererModulesRouter`: the `/trpc` session
 * gate (a Kratos session or a Synap app's device token), the admission a
 * `podProcedure` query makes, and the read of one module of the active set.
 */

import {
  admitPodReadSession,
  appSessionMiddleware,
  readRendererHostModuleBySha256,
} from "@synap/api";
import type { RendererModulesDeps } from "./renderer-modules.js";

export const rendererModulesDeps: RendererModulesDeps = {
  authenticate: [appSessionMiddleware(), admitPodReadSession],
  readModule: readRendererHostModuleBySha256,
};
