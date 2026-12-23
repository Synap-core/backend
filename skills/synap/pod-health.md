## Analyze pod health — read the marks, file one cleanup pack

The person asks "what is wrong with my pod", "clean it up", or presses **Analyze with AI** on Pod health in pod admin (`/health`; the playbook "Analyze pod health"). You read the pod's health marks, look closer at what they point at, and file ONE cleanup pack the person reviews item by item. **You never apply anything yourself**: no close, no archive, no merge, no pause. The pack is the only write; the person's approval is what acts.

Not this skill: why ONE run, capture or automation did not do what it should → `diagnostics` (the runs door). What the review queue and the governance rules are → `governance`. A roll-up declared on a link → `work-model`. Why links matter → `linking-principle`.

**Who.** Pod health is pod-wide: only the pod's owner and admins read it, and only they (or an agent or the pod's AI acting for one, whose key holds `health.read`) file a pack. Anyone else is refused; say so and stop.

### 1. Read the marks

Run the verb `pod_health.read_section` once per section in scope (the whole pod: `work` and `reactions`; or only the section the run was asked for), as the body of `synap_run_capability`:

```json
{ "verbId": "pod_health.read_section", "parameters": { "section": "work" } }
```

It is read-only and reads exactly what `synap_diagnose({ type: "work" })` reads (an agent on MCP may call that instead: same report). It answers `{ status: "ok", section, report }`, and the report is a `summary` line and a `detail`:

- `status`: the section's mark, the worst judged mark of its numbers: `ok` (all good), `attention` (worth a look), `degraded` (act now). There is no pod score.
- `reason`: one sentence naming the numbers that set the mark. `checkedAt`: when it was measured. `source`: `stored` (the health tick's reading) or `live` (read now).
- `metrics[]`, one per number: `key`, `label`, `value`, `unit` (`rate` 0–1, `count`, `hours`), `mark` (the three above, or `neutral`: shown, never judged), `reason`, `numerator`/`denominator` for a rate, `breakdown`, `trend` (one point a day) and `sample`: up to 10 objects behind the number, worst first, each `{kind, id, label, note}`.

Read them honestly:

- `value: null` means **not measured** (nothing to count yet, no owner yet), never 0. A metric with `error` **could not be read**: report it as that, never as healthy.
- `exact: false` means the count is a floor ("100+").
- A `neutral` number is context. It is never, on its own, a reason to file anything.
- A refusal is an answer. `{ status: "withheld", section, reason, allowed, permission, request }`: your key does not hold `health.read`, so the section is withheld (never read it as "all good"); `request` is the access request the pod already filed for it: give the person its `url` in one line (one approval) and go on; with no `request`, ask for `health.read` with synap_request_access. Never tell the person to give full access or change settings. `allowed` lists the sections you may read. An error "only the pod's owner and admins can read it": the person is not one. Post it in the room and stop. **Never estimate a number you could not read.**

### 2. Take the worst first

Work `degraded` sections, then `attention`; inside a section, the metrics whose own mark is `degraded`, then `attention`. A section that reads `ok` gets one line in your report and nothing more. What each number points at:

| Metric                         | It counts                                                                            | What may follow                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `work.stuck`                   | runs that stopped moving now (aged: `degraded`; idle: `attention`)                   | look at each sample; `close_session` only for one idle a month or more     |
| `work.closed_properly`         | of the work sessions that ended in 7 days, the share with nothing required left open | nothing to file: it measures the past. Report which runs ended open        |
| `work.owed_to_person`          | what the owner owes now (`attention` once the oldest waited 7 days)                  | `withdraw_ask` for an ask still owed on a session that ended or went stale |
| `work.on_playbook`             | the share of work started on a playbook (`neutral`)                                  | context; `merge_playbooks` only for two that overlap                       |
| `work.time_in_stage`           | hours work sits in one stage (`neutral`)                                             | context; its sample names what sits longest                                |
| `work.filed_into_goal`         | the share of work filed into a goal (`neutral`)                                      | context only                                                               |
| `work.link_use`                | links made in 7 days (`neutral`)                                                     | context; `add_link` only for a link you can show is real                   |
| `work.holds_without_wait`      | paused things no Wait can resume (`attention` above 0)                               | a "You do this": report the sample; its `until` was bound to no Wait       |
| `work.open_without_wait`       | open requests that should have a Wait and have none (`neutral`)                      | context; a number to drive down                                            |
| `work.reconciler_would_close`  | what the reconciler, log-only, would have closed (`neutral`)                         | context; a sample approved afterwards means the rule is wrong              |
| `work.asks_per_day`            | questions agents put to the person a day, over 7 days (`attention` at 20 a day)      | context; name the agent that asks most (`topAgent`) in your report         |
| `reactions.rule_outcomes`      | the share of reaction attempts that failed                                           | look at the failures; usually a "You do this"                              |
| `reactions.dead_rules`         | reactions switched on that did nothing in 30 days (`neutral`)                        | context: a quiet reaction may have had nothing to react to                 |
| `reactions.chain_depth`        | reaction chains stopped for going too deep                                           | a "You do this": the person decides which link stops chaining              |
| `reactions.automation_success` | the share of automation runs in 7 days that completed                                | look at the failed runs (`diagnostics`); usually a "You do this"           |
| `reactions.never_ran`          | automations switched on that never ran                                               | `archive_automation`                                                       |
| `reactions.ai_caps`            | automations at their daily AI limit                                                  | a "You do this": raise the limit or narrow the trigger                     |
| `reactions.unfiltered_hooks`   | webhook automations with no `webhookEvents` (every delivery runs)                    | a "You do this": set `webhookEvents`                                       |

(A reaction is an automation the pod applies on its own; the metric labels call it a "rule".)

### 3. Look closer

Open what the samples name before you judge anything: `synap_get_session`, `synap_list_sessions`, `synap_list_automations`, `synap_list_playbooks`, `synap_list_agents`, `synap_get_entity`, `synap_get_relations`. On MCP, `synap_diagnose({ id })` explains any one object's state and `synap_diagnose({ agentId })` reads one agent's record. A sample is a pointer, not a verdict: an idle session may wait on a person on purpose, an automation may never have run because nothing happened yet.

### 4. Decide what is justified

Each item is one act on one subject. Propose it only when what you read supports it; when the facts do not settle it but the item is still worth the person's look, file it with `verdict: "inconclusive"` and say what is missing. **Never invent evidence.**

| Action               | Subject (`subjectId`)                    | `params`                               | Propose it when                                                                                                                                                                   | Never when                                                                                           |
| -------------------- | ---------------------------------------- | -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `close_session`      | the session                              | none                                   | idle 30 days or more, nobody waits on it                                                                                                                                          | it is this run's own session, or it holds an open ask                                                |
| `withdraw_ask`       | the session; `qualifier` = the ask's key | none                                   | its session ended or went stale 7 days ago or more and the ask is still owed                                                                                                      | the session is active or paused                                                                      |
| `archive_automation` | the automation                           | none                                   | switched on, its trigger has a producer, past its 14-day grace, never ran                                                                                                         | it is a manual button (it never runs on its own, by design)                                          |
| `retire_profile`     | the kind                                 | none                                   | 0 records, 30 days old or more, nothing depends on it                                                                                                                             | it is a system kind                                                                                  |
| `merge_entities`     | the record that goes away                | `{winnerId, winnerName}`               | two records of the SAME kind in the SAME space are one thing (same email, website or phone)                                                                                       | the kinds or the spaces differ; a person and the company they work at are two things                 |
| `merge_playbooks`    | the playbook that goes away              | `{keepPlaybookId, keepName}`           | two playbooks of the same space do the same job; the one kept stays, the other is archived                                                                                        | an enabled automation or worker still starts the one that goes                                       |
| `add_link`           | the link's source record                 | `{relationType, targetId, targetName}` | the link is real and you can say why (one names the other, they share a thread)                                                                                                   | only to lower an orphan count: **orphans are a rate, never a duty**                                  |
| `retire_agent`       | the agent                                | none                                   | it has done nothing for 30 days or more, its computer was revoked, or no runner ever served it and its keys sat unused for 30 days; retiring it **pauses** it, nothing is deleted | it is the person's own AI, or it holds open work                                                     |
| `move_agent`         | the agent that runs on no computer       | none (the pod names the computer)      | its keys' host label names exactly one of the person's computers and no agent of its engine already runs there; the move keeps its history, rules and keys                        | the label names two computers or none, or another agent holds its place there (then retire the twin) |
| `widen_auto_approve` | the agent                                | `{rule}`: `agentUserId` = the subject  | the person approves the same write by this agent every time, the write only fills a gap (a missing field, a tag, a link) and can be undone                                        | a delete, a send, a move into done or lost, money, or anything leaving the pod                       |
| `propose_reaction`   | the kind                                 | `{profileRelationId, reaction}`        | the person moves a parent by hand each time all its parts are done (a roll-up, `work-model`)                                                                                      | you cannot name the declared link between the two kinds                                              |

`widen_auto_approve` asks the person to prove it is them; when approving the pack cannot carry that proof, the item hands the person the widen door and it becomes a "You do this".

### 5. File ONE pack

One call, every item at once, at most 100:

```json
{
  "verbId": "pod_hygiene.propose_pack",
  "parameters": {
    "items": [
      {
        "action": "archive_automation",
        "subjectId": "3f0c6a52-1b7e-4c1a-9d55-0c2f3b8e9a11",
        "analysis": {
          "verdict": "evidence",
          "claim": "Switched on 41 days ago on a weekly schedule and never ran once."
        }
      },
      {
        "action": "merge_entities",
        "subjectId": "8b1d2e44-5c6f-4a7b-9e0d-1f2a3b4c5d6e",
        "params": {
          "winnerId": "2a9e7c10-3d4b-4f5a-8b6c-7d8e9f0a1b2c",
          "winnerName": "Acme Corp"
        },
        "analysis": {
          "verdict": "inconclusive",
          "claim": "Same name as Acme Corp, but neither record carries an email or a website to confirm it."
        }
      }
    ],
    "sessionId": "<this run's session id>"
  }
}
```

That is the body of `synap_run_capability`. Send ids and params, never numbers: **the pod measures every item again** when it files the pack and once more when the person approves it, and refuses one that changed meanwhile. `analysis.claim` is one sentence the person reads under the item (at most 500 characters).

The reply:

- `proposed` with a review link: the pack waits for the person. It is success; never call it twice. Read the pack (`synap_get_proposal`) to see what was filed: an item you sent that is not in it was refused or suppressed. When the reply carries `refused` and `suppressed`, use their reasons.
- `nothing_to_file`: no item survived. `refused` says why for each (`"This pod cannot apply this action yet"`, `"Active in the last 30 days"`...) and `suppressed` names the ones already handled: `open` (already in a pack waiting for review), `kept` (the person chose "Keep it as it is"), `refused` or `rejectedPack` (the person said no recently). Never re-send a suppressed item, and never reword a refused one into another action to get it through.
- An error saying only owners and admins file a pack: the person is not one. Say so.

### 6. Report in the run's room

Post once, in the run's room (`synap_post_message` to the session's `channelId`):

1. **What you found**, per section: its mark in words and the numbers that set it.
2. **What you filed**: the review link and how many items, by action.
3. **What did not go in**: each refused or suppressed item with its reason.
4. **You do this**: the steps only the person can take (fix a failing automation, raise an AI limit, a widen the pack cannot carry), one line each, with the object's link.

Then close the run. Nothing in the pod changes until the person approves the pack.
