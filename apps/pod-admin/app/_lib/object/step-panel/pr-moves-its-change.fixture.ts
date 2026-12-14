/**
 * The flow of the automation "A pull request moves its change", as the
 * founder's pod stored it on 14 Dec 2026 (its nodes, without positions and
 * edges): the automation whose step panel "don't render any data". The step
 * panel's tests read what it draws for each of its 20 nodes.
 */
export const PR_MOVES_ITS_CHANGE_FLOW = {
  nodes: [
    {
      id: "t",
      data: {
        label: "GitHub posts an event",
        config: {
          webhookSource: {
            name: "GitHub changes",
          },
        },
        triggerType: "webhook",
      },
      type: "trigger",
    },
    {
      id: "route",
      data: {
        cases: [
          {
            label: "A pull request",
            value: "pull_request",
          },
          {
            label: "A workflow run",
            value: "workflow_run",
          },
        ],
        label: "Which GitHub event",
        expression: "{{trigger.payload.event}}",
      },
      type: "switch",
    },
    {
      id: "pr-action",
      data: {
        cases: [
          {
            label: "Opened",
            value: "opened",
          },
          {
            label: "Reopened",
            value: "reopened",
          },
          {
            label: "Marked ready",
            value: "ready_for_review",
          },
          {
            label: "Back to draft",
            value: "converted_to_draft",
          },
          {
            label: "Pushed to",
            value: "synchronize",
          },
          {
            label: "Closed or merged",
            value: "closed",
          },
        ],
        label: "What happened to it",
        expression: "{{trigger.payload.body.action}}",
      },
      type: "switch",
    },
    {
      id: "into-default",
      data: {
        label: "Its base is the default branch",
        expression:
          "trigger.payload.body.pull_request.base.ref == trigger.payload.body.repository.default_branch",
      },
      type: "condition",
    },
    {
      id: "upsert",
      data: {
        label: "Find or create its change",
        config: {
          title:
            "{{trigger.payload.body.repository.full_name}}#{{trigger.payload.body.pull_request.number}} {{trigger.payload.body.pull_request.title}}",
          dedupeBy: "prRef",
          properties: {
            url: "{{trigger.payload.body.pull_request.html_url}}",
            repo: "{{trigger.payload.body.repository.full_name}}",
            prRef:
              "{{trigger.payload.body.repository.full_name}}#{{trigger.payload.body.pull_request.number}}",
            branch: "{{trigger.payload.body.pull_request.head.ref}}",
            number: "{{trigger.payload.body.pull_request.number}}",
            headSha: "{{trigger.payload.body.pull_request.head.sha}}",
          },
          profileSlug: "change",
        },
        outputType: "entity_create",
      },
      type: "output",
    },
    {
      id: "is-merged",
      data: {
        label: "It merged",
        expression: 'trigger.payload.body.pull_request.merged == "true"',
      },
      type: "condition",
    },
    {
      id: "is-closed",
      data: {
        label: "It closed",
        expression: 'trigger.payload.body.action == "closed"',
      },
      type: "condition",
    },
    {
      id: "is-draft",
      data: {
        label: "It is a draft",
        expression: 'trigger.payload.body.pull_request.draft == "true"',
      },
      type: "condition",
    },
    {
      id: "when-draft",
      data: {
        when: "{{steps.is-draft.output.result}}",
        label: "A draft is Working, else Checks running",
        ifTrue: "working",
        ifFalse: "checks",
      },
      type: "select",
    },
    {
      id: "when-closed",
      data: {
        when: "{{steps.is-closed.output.result}}",
        label: "Closed unmerged is Closed",
        ifTrue: "closed",
        ifFalse: "{{steps.when-draft.output.value}}",
      },
      type: "select",
    },
    {
      id: "when-merged",
      data: {
        when: "{{steps.is-merged.output.result}}",
        label: "Merged is Merged",
        ifTrue: "merged",
        ifFalse: "{{steps.when-closed.output.value}}",
      },
      type: "select",
    },
    {
      id: "move",
      data: {
        label: "Move the change and keep its head",
        config: {
          entityId: "{{steps.upsert.output.entityId}}",
          properties: {
            url: "{{trigger.payload.body.pull_request.html_url}}",
            branch: "{{trigger.payload.body.pull_request.head.ref}}",
            headSha: "{{trigger.payload.body.pull_request.head.sha}}",
            changeStatus: "{{steps.when-merged.output.value}}",
          },
        },
        outputType: "entity_update",
      },
      type: "output",
    },
    {
      id: "wr-action",
      data: {
        cases: [
          {
            label: "Finished",
            value: "completed",
          },
        ],
        label: "Has it finished",
        expression: "{{trigger.payload.body.action}}",
      },
      type: "switch",
    },
    {
      id: "wr-event",
      data: {
        cases: [
          {
            label: "A pull request",
            value: "pull_request",
          },
        ],
        label: "It ran for a pull request",
        expression: "{{trigger.payload.body.workflow_run.event}}",
      },
      type: "switch",
    },
    {
      id: "gate-workflow",
      data: {
        cases: [
          {
            label: "CI",
            value: "CI",
          },
        ],
        label: "The workflow that gates a merge",
        expression: "{{trigger.payload.body.workflow_run.name}}",
      },
      type: "switch",
    },
    {
      id: "find",
      data: {
        label: "The change at this head commit",
        limit: 1,
        filter:
          '{"prRef": "{{trigger.payload.body.repository.full_name}}#{{trigger.payload.body.workflow_run.pull_requests[0].number}}", "headSha": "{{trigger.payload.body.workflow_run.head_sha}}"}',
        profileSlug: "change",
      },
      type: "query",
    },
    {
      id: "open-change",
      data: {
        label: "A change waiting on its checks",
        checks: [
          {
            path: "steps.find.output.count",
            message:
              "No change at this head commit (an older push, a fork, or a pull request this flow never saw): nothing moves.",
            numberGte: 1,
          },
          {
            path: "steps.find.output.entities[0].properties.changeStatus",
            anyOf: [
              {
                path: "steps.find.output.entities[0].properties.changeStatus",
                equals: "checks",
              },
              {
                path: "steps.find.output.entities[0].properties.changeStatus",
                equals: "red",
              },
              {
                path: "steps.find.output.entities[0].properties.changeStatus",
                equals: "ready",
              },
            ],
            message:
              "The change is a draft, merged or closed: a verdict does not move it.",
          },
        ],
      },
      type: "guard",
    },
    {
      id: "verdict",
      data: {
        cases: [
          {
            label: "Green",
            value: "success",
          },
          {
            label: "Red",
            value: "failure",
          },
          {
            label: "Timed out",
            value: "timed_out",
          },
          {
            label: "Could not start",
            value: "startup_failure",
          },
        ],
        label: "What it concluded",
        expression: "{{trigger.payload.body.workflow_run.conclusion}}",
      },
      type: "switch",
    },
    {
      id: "mark-ready",
      data: {
        label: "Ready to merge",
        config: {
          entityId: "{{steps.find.output.entities[0].id}}",
          properties: {
            checksUrl: "{{trigger.payload.body.workflow_run.html_url}}",
            changeStatus: "ready",
            checksVerdict: "{{trigger.payload.body.workflow_run.name}} success",
          },
        },
        outputType: "entity_update",
      },
      type: "output",
    },
    {
      id: "mark-red",
      data: {
        label: "Checks red",
        config: {
          entityId: "{{steps.find.output.entities[0].id}}",
          properties: {
            checksUrl: "{{trigger.payload.body.workflow_run.html_url}}",
            changeStatus: "red",
            checksVerdict:
              "{{trigger.payload.body.workflow_run.name}} {{trigger.payload.body.workflow_run.conclusion}}",
          },
        },
        outputType: "entity_update",
      },
      type: "output",
    },
  ],
  edges: [],
};
