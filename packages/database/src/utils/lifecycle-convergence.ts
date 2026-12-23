/**
 * What a layer-1 reconcile did not CONVERGE, one line each. Pure, no I/O.
 *
 * A template's `profiles[].lifecycle` the pass could not declare
 * (`report.properties.lifecycles.refused`: an authoring error, a link it could
 * not pick, an initial status that is not an option) is NOT converged, like a
 * playbook or a rule that did not land: no stamp may claim it (backend-rules:
 * a marker asserts only what was checked). Both stamping paths ask this one
 * predicate: the boot sweep (`reconcile-workspaces-to-templates.ts`) and the
 * apply finisher (`finishTemplateApply`, via `layerOneFailures`).
 *
 * `kept` (a reused profile that already runs another lifecycle) is not a
 * refusal: the pod's own declaration wins by design; template health reports
 * the mismatch.
 *
 * A kind or role left out (`report.profiles.leftOut`) is not here: it waits for
 * a person's yes or no like every other item (`templateWaits`), and a no lets
 * the version land.
 *
 * Returns one line per refusal (`lifecycle:<kind>: <reason>`, the shape of a
 * layer-2 failure line); `[]` = converged. A report without the field (older
 * fixtures, a dry run) has nothing refused.
 */
export function layerOneUnconvergedLines(
  report:
    | {
        properties?: {
          lifecycles?: {
            refused: ReadonlyArray<{ profile: string; reason: string }>;
          };
        };
      }
    | null
    | undefined
): string[] {
  return (report?.properties?.lifecycles?.refused ?? []).map(
    (r) => `lifecycle:${r.profile}: ${r.reason}`
  );
}
