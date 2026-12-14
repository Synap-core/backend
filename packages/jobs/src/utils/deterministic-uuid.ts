/**
 * deterministicUuidV5 lives in `@synap/events` (`deterministic-uuid.ts`), the
 * lowest package that needs it: the durable side-effect fan-out keys its
 * jobs with it. Re-exported here, through the subpath (never the package
 * index, which many tests mock), so the jobs call sites keep their import.
 */
export { deterministicUuidV5 } from "@synap/events/deterministic-uuid";
