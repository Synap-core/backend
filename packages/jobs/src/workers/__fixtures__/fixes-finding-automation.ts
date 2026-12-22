/**
 * THE stored automation "A merged pull request closes the findings it names"
 * (founder decision a74280cf), as it is proposed to the pod (DISABLED; the
 * person turns it on). Configuration, not code: the generic backend knows
 * only the `move_named` step; the line key, the kind, the statuses, the
 * evidence property and the repositories it trusts live here.
 *
 * Read by two tests, so the card and the proof never fork:
 *  - api `services/dev-loop/__tests__/fixes-finding-automation-config.test.ts`
 *    (it passes the author-time flow gate);
 *  - jobs `workers/move-named-fires-on-pr-merged.pglite.test.ts` (a
 *    `dev.pr_merged` recorded by the person's agent fires it, and the finding
 *    it names ends fixed).
 *
 * Where it is stored: a SPACE (the Builder space on the founder's pod), not
 * pod-wide: a pod-wide automation has no workspace to run in on a pod-wide
 * fact (`fireAutomation`), while a space's automation answers to every fact
 * its owner's person (or one of their agents) records, through the actor's
 * workspace floor.
 */
export const FIXES_FINDING_AUTOMATION = {
  name: "A merged PR closes the findings it names",
  description:
    "When a pull request merges into its default branch, each finding its body names on a `Fixes-finding:` line moves from open or fixing to fixed, with the PR in its evidence. At most 20 per PR.",
  triggerType: "event" as const,
  triggerConfig: { eventPattern: "dev.pr_merged" },
  /**
   * The repositories whose merges may close findings. The observation
   * producer already drops a fork's body; the guard says it again, from this
   * state, never from a name written in code.
   */
  state: { ownRepos: ["Synap-core/backend"] },
  flowDefinition: {
    nodes: [
      {
        id: "t",
        type: "trigger",
        position: { x: 0, y: 0 },
        data: {
          label: "A PR merged",
          triggerType: "event",
          config: { eventPattern: "dev.pr_merged" },
        },
      },
      {
        id: "ours",
        type: "guard",
        position: { x: 0, y: 120 },
        data: {
          label: "Merged into the default branch of one of our repositories",
          checks: [
            {
              path: "trigger.payload.data.intoDefault",
              equals: true,
              message: "Merged into a branch that is not the default one.",
            },
            {
              path: "automation.state.ownRepos",
              arrayIncludes: "{{trigger.payload.data.repo}}",
              message: "Not one of our repositories.",
            },
          ],
        },
      },
      {
        id: "close",
        type: "output",
        position: { x: 0, y: 240 },
        data: {
          label: "Move the findings it names to fixed",
          outputType: "move_named",
          config: {
            text: "{{trigger.payload.data.body}}",
            lineKey: "Fixes-finding",
            kinds: ["finding"],
            from: ["open", "fixing"],
            to: "fixed",
            max: 20,
            appendProperty: "evidence",
            appendLine:
              "Fixed by {{trigger.payload.data.repo}}#{{trigger.payload.data.number}} ({{trigger.payload.data.url}}), merged.",
          },
        },
      },
    ],
    edges: [
      { id: "e1", source: "t", target: "ours" },
      { id: "e2", source: "ours", target: "close" },
    ],
  },
};
