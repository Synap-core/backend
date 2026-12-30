# Automations

Create workflow automations that trigger automatically based on events, schedules, or webhooks.

## Automation Structure

Every automation has:

1. **Trigger** (exactly one) — what starts the automation
2. **Steps** (one or more) — commands, conditions, delays, outputs connected in a flow

## Trigger Types

| Type      | Config                       | Example                              |
| --------- | ---------------------------- | ------------------------------------ |
| `event`   | `{ eventPattern, filters? }` | Entity created with specific profile |
| `cron`    | `{ expression, timezone? }`  | Daily at 9am: `"0 9 * * *"`          |
| `webhook` | `{ webhookSubscriptionId }`  | External service sends data          |
| `manual`  | `{}`                         | User-triggered from UI               |

A `webhook` trigger also takes `webhookEvents` (the sender's event types) and `webhookActions` (per event); set them, or every delivery of the source starts a run. How facts reach reactions, and why not to poll: `system/synap/event-backbone`.

### Event Patterns

Format: `{subjectType}.{action}.completed`

Common patterns:

- `entity.create.completed` — entity created and persisted
- `entity.update.completed` — entity updated
- `entity.delete.completed` — entity deleted
- `document.create.completed` — document created
- `document.update.completed` — document updated

`entity.date_reached.completed` runs once when a record's declared date (an event's start or end) arrives; filter on `profileSlug`, `role` (`at|start|end`) or `field`. A whole day arrives at the start of the owner's day; a date more than a day past never fires. A DUE date is `entity.signal.completed` instead: `signal` is `approaching`, `late`, or `stuck` (too long in one status).

Every other type, with what it is about, its payload keys and its filter keys: load `event-catalog` (`event-catalog/<prefix>` for one family, e.g. `event-catalog/focus_session`). Only a type marked "fires reactions" can trigger an automation; one marked "logged only" is history.

Filters narrow the event to specific conditions:

```json
{
  "eventPattern": "entity.create.completed",
  "filters": { "profileSlug": "task", "priority": "high" }
}
```

On `entity.create.completed` the payload carries only `profileSlug` and `title`; a filter on any
other key (`priority`) is checked against the new record's properties, which the run is not handed.

### Status changes: the transitioned event

A status move (a kind's own lifecycle, or a role's) emits ONE event, `entity.transition.completed` (the verb "transitioned"), whatever moved it: a person, a board drag, an agent through `update_entity` + `expectedStatus`, a sync. Filter it on `lifecycleProfile` (the kind or ROLE whose lifecycle moved; `profileSlug` stays the entity's kind even for a role) and `to` / `from` / `property`:

```json
{
  "eventPattern": "entity.transition.completed",
  "filters": { "lifecycleProfile": "lead", "to": "qualified" }
}
```

Prefer it to `entity.update.completed` for any status. For a ROLE it is the only one: a role's status lives on its facet, so an update rule never sees it.

Other subjects move through the same door and emit their own transition event, filtered the same way (`to`, `from`, `category`): `track.transition.completed` (a goal), `focus_session.transition.completed` (a session), `playbook_run.transition.completed` (a run, with `stopReason`), `proposal.transition.completed` (every move of a proposal: approved, rejected, expired, withdrawn, failed) and `slot.transition.completed` (an ask or a declared output). `proposal.approved.completed` and `proposal.rejected.completed` still fire for a proposal in a space; the transition also covers the rest.

**The pod applies some automations itself.** An outcome met wherever it was filed, a run that stops early going to Needs you, a roll-up a relation declares: each shows in the same list as the person's automations (Built in, Declared on a link), applied by the pod after the move (`work-model`). Do not write an automation that repeats one.

**A worker usually beats a hand-written rule.** "When a post enters Review, run the review" is an activator on the playbook (`on: enters_status`), and "once 5 leads wait in qualified" is `on: count` + `min`; both compile to an automation like the one above, fire once per thing per transition, and are throttled by `maxPendingApprovals`. Write the rule by hand only for work no method owns. Workers: `processes`.

### Which space

- An automation kept in a space starts on what happens in that space, and saves there.
- An automation that covers all spaces (no space of its own) starts on what its person does in any space, and on what belongs to no space, such as a synced email. `triggerConfig.audience: "everyone"` also lets it answer other members, but only in a space its person can see, never on their things that have no space.
- When what started it belongs to no space, it saves records only to `triggerConfig.saveWorkspaceId` (on its page: **Save to**). Its owner must be able to write there, and that space's approval rules apply. With none set, a step that saves is refused; reading, notifying, posting and tools still work. The key is refused on an automation kept in a space.
- An update replaces `triggerConfig` whole: read it first and send every key back, or the save space, the audience and the daily limits are lost.

### Cron Expressions

Standard 5-field cron (minute hour day month weekday), read in `triggerConfig.timezone` (an IANA zone such as `"Europe/Paris"`). Without a zone it runs in the zone of the person it belongs to (UTC when they have set none), and an edit that leaves the zone out keeps the one it has; an unknown zone is refused.

- `"0 9 * * *"` — daily at 9am
- `"0 9 * * MON"` — every Monday at 9am
- `"*/30 * * * *"` — every 30 minutes
- `"0 0 1 * *"` — first day of month at midnight

## Step Types

### command

Execute an intelligence command. Reference by `commandId` or describe inline.

```json
{
  "id": "extract",
  "type": "command",
  "data": {
    "commandTitle": "Extract key entities",
    "inputMapping": {
      "content": "{{trigger.payload.entity.content}}",
      "context": "{{trigger.payload.entity.name}}"
    }
  }
}
```

**Input mapping** uses template syntax:

- `{{trigger.payload.*}}` — data from the triggering event
- `{{steps.<stepId>.output.*}}` — output from a prior step
- `{{loop.item}}` — current item in a loop

### condition

Branch the flow based on a boolean expression.

```json
{
  "id": "check-priority",
  "type": "condition",
  "data": {
    "label": "High priority?",
    "expression": "trigger.payload.entity.metadata.priority === 'high'",
    "trueLabel": "Yes",
    "falseLabel": "No"
  }
}
```

Conditions have two output handles: `yes` and `no`. Connect subsequent steps to the appropriate handle.

### delay

Wait before continuing.

```json
{
  "id": "wait",
  "type": "delay",
  "data": { "duration": "5m", "label": "Cool down" }
}
```

Supported durations: `30s`, `5m`, `1h`, `1d`, `1w`.

### output

Terminal action — the end result of the automation.

```json
{
  "id": "notify",
  "type": "output",
  "data": {
    "label": "Send notification",
    "outputType": "notification",
    "config": {
      "message": "New high-priority task: {{trigger.payload.entity.name}}"
    }
  }
}
```

Output types:

- `notification` — in-app notification to the user
- `entity_create` — create a new entity (config: `{ profileSlug, title, properties }`)
- `entity_update` — update an existing entity (config: `{ entityId, properties }`)
- `webhook` — POST to external URL (config: `{ url, headers?, body }`)
- `channel_message` — post a message to a channel (config: `{ channelId, content }`)

### loop

Iterate over a collection from a prior step.

```json
{
  "id": "for-each-result",
  "type": "loop",
  "data": {
    "label": "For each search result",
    "iteratorExpression": "steps.search.output.results",
    "itemVariable": "item"
  }
}
```

Inside the loop, reference `{{loop.item}}` for the current element.

## Connecting Steps

Steps are connected via `dependsOn` (which step must complete first) and optional `conditionBranch` (which branch to follow from a condition).

```json
{
  "steps": [
    { "id": "check", "type": "condition", "data": {...} },
    { "id": "notify-high", "type": "output", "data": {...}, "dependsOn": ["check"], "conditionBranch": "yes" },
    { "id": "log-normal", "type": "output", "data": {...}, "dependsOn": ["check"], "conditionBranch": "no" }
  ]
}
```

## Discovering Commands

Before creating automations with command steps, call `list_commands` to discover available intelligence commands in the workspace. Use the command `id` in the step's `commandId` field.

If no suitable command exists, you can leave `commandId` empty and set `commandTitle` + `inputMapping` — the execution engine will use the title as a prompt template.

## Vault References

Automation configs that need secrets (API keys, auth tokens) should use vault references instead of hardcoded values:

- `vault://secret-uuid` — resolves to the full secret value at runtime
- `vault://secret-uuid/field-name` — resolves a specific field from a JSON secret

Only server-encrypted secrets can be resolved by the automation engine. The user must store the credential in the vault first.

## Best Practices

1. **Keep it simple** — Start with trigger → command → output. Add complexity only when needed.
2. **Name clearly** — Use descriptive labels: "When task created with high priority" not "Trigger 1".
3. **One purpose** — Each automation should do one thing well. Compose multiple automations rather than building one complex flow.
4. **Filter early** — Use trigger filters to avoid unnecessary execution. Don't use a condition step when a trigger filter suffices.
5. **Review first** — An agent's create is a proposal: the person reviews the flow visualization, and approving it turns the automation on. Ask for `draft` only when they want to switch it on later themselves.

## Example: Auto-archive completed tasks

```json
{
  "name": "Auto-archive completed tasks",
  "description": "When a task status changes to 'done', archive it after 24 hours",
  "trigger": {
    "type": "event",
    "config": {
      "eventPattern": "entity.update.completed",
      "filters": { "profileSlug": "task", "metadata.status": "done" }
    }
  },
  "steps": [
    {
      "id": "wait-24h",
      "type": "delay",
      "data": { "duration": "1d", "label": "Wait 24h" }
    },
    {
      "id": "archive",
      "type": "output",
      "data": {
        "label": "Archive task",
        "outputType": "entity_update",
        "config": {
          "entityId": "{{trigger.payload.entity.id}}",
          "properties": { "archived": true }
        }
      },
      "dependsOn": ["wait-24h"]
    }
  ]
}
```

## Example: Notify on high-priority tasks

```json
{
  "name": "High-priority task alerts",
  "description": "Send a notification when a high-priority task is created",
  "trigger": {
    "type": "event",
    "config": {
      "eventPattern": "entity.create.completed",
      "filters": { "profileSlug": "task" }
    }
  },
  "steps": [
    {
      "id": "check-priority",
      "type": "condition",
      "data": {
        "label": "High priority?",
        "expression": "trigger.payload.entity.metadata.priority === 'high'"
      }
    },
    {
      "id": "notify",
      "type": "output",
      "data": {
        "label": "Alert: high-priority task",
        "outputType": "notification",
        "config": {
          "message": "New urgent task: {{trigger.payload.entity.name}}"
        }
      },
      "dependsOn": ["check-priority"],
      "conditionBranch": "yes"
    }
  ]
}
```
