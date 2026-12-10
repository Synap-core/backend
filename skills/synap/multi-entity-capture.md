## Multi-entity capture from free-form text

When the user pastes a block of unstructured content (a meeting transcript, an email, a LinkedIn bio) or when several related things come up at once, send it through the **one capture door** — `synap_capture` (CLI: `synap capture`). Don't chain manual creates, and don't run a two-step "structure then commit" dance.

The payload is a gradient in a single call:

```
{ "text": "…paste the raw content…" }              → the AI structures it into entities
{ "entities": [ … ], "relations": [ … ] }          → you supply the graph directly (refs link them)
```

Everything lands as ONE reviewable proposal (or auto-applies when every op is safe), and you get back one receipt — `status: "applied" | "proposed" | "rejected"`. `proposed` is success: surface the review link. There is no separate commit step. Read **`capture.md`** for the full flow, dedup signals, name-refs, and reject reasons.

## Examples (moved from the synap_capture definition)

**PLAN EXAMPLE — a project, a root session with two children (one blocked by the other), a spec document**

```json
{
  "entities": [
    {
      "ref": "acme",
      "profileSlug": "company",
      "title": "Acme Corp",
      "properties": { "website": "https://acme.com" }
    }
  ],
  "projects": [
    {
      "ref": "p1",
      "name": "Acme onboarding",
      "subjectRef": "acme",
      "evidenceRefs": ["acme"]
    }
  ],
  "sessions": [
    {
      "ref": "s0",
      "title": "Onboard Acme",
      "goal": "Acme is live on the platform",
      "projectRef": "p1",
      "subjectRef": "acme"
    },
    {
      "ref": "s1",
      "title": "Write the spec",
      "goal": "Spec signed off by Acme",
      "parentRef": "s0",
      "projectRef": "p1"
    },
    {
      "ref": "s2",
      "title": "Build the import",
      "goal": "Acme data imported",
      "parentRef": "s0",
      "projectRef": "p1",
      "blockedByRefs": ["s1"]
    }
  ],
  "documents": [
    {
      "ref": "spec",
      "title": "Acme onboarding spec",
      "content": "# Spec\n…",
      "sessionRef": "s1"
    }
  ]
}
```

**PLAN EXAMPLE 2: a pathway, a one-off long plan: its goal, a root session, steps that wait on each other, a decision with two arms, a measured milestone** (when to use it: `from-intent` §2d). The goal is in the plan (`tracks[]`, `workKind: "pathway"`) and every step joins it with `trackRef`. Each step lists ALL the steps it waits on in `blockedByRefs`, so it is born planned and owes nothing until they are delivered; "Run the first meetings" also waits for March 2027 (`plannedFor`). The decision is `proposed`, so the person is asked to choose; `answerBy` is when. "Close the angel round" and "Sign a lead fund" are its two arms: each link in `links[]` waits on the decision and names its `option` (`angels`, `fund`), so the arm not chosen closes as skipped. The investor count is measured by the pod (`measure.check`), and the goal shares that criterion key with the step that delivers it. No step declares an output owed by the person: their part is added to a step when it starts. `projectId` is the project the goal lives in.

```json
{
  "tracks": [
    {
      "ref": "goal",
      "name": "Fund to seed",
      "projectId": "<the project's id>",
      "workKind": "pathway",
      "endState": "The seed round is closed and the money is in the bank.",
      "criteria": [
        {
          "key": "round-closed",
          "statement": "The round is signed and the money is in the bank",
          "check": { "kind": "human" }
        },
        {
          "key": "forty-investors",
          "statement": "At least 40 investors who fit our stage are on the list",
          "check": {
            "kind": "capability",
            "capability": "measure.check",
            "params": {
              "op": "entities.list",
              "params": { "profileSlug": "company", "facetSlug": "investor" },
              "threshold": 40
            }
          }
        }
      ]
    }
  ],
  "sessions": [
    {
      "ref": "root",
      "title": "Fund to seed",
      "goal": "The seed round is closed and the money is in the bank",
      "trackRef": "goal"
    },
    {
      "ref": "list",
      "title": "Build the investor list",
      "goal": "Forty investors who fit our stage, each with a ticket size",
      "parentRef": "root",
      "trackRef": "goal",
      "criteria": [
        {
          "key": "forty-investors",
          "statement": "At least 40 investors who fit our stage are on the list",
          "check": {
            "kind": "capability",
            "capability": "measure.check",
            "params": {
              "op": "entities.list",
              "params": { "profileSlug": "company", "facetSlug": "investor" },
              "threshold": 40
            }
          }
        }
      ],
      "expectedOutputs": [{ "kind": "document", "label": "Investor list" }]
    },
    {
      "ref": "deck",
      "title": "Write the deck",
      "goal": "A deck ready to send",
      "parentRef": "root",
      "trackRef": "goal",
      "blockedByRefs": ["list"],
      "criteria": [
        {
          "key": "deck-ready",
          "statement": "The deck covers problem, traction, team and the ask",
          "check": { "kind": "evidence", "evidenceKey": "deck" }
        }
      ],
      "expectedOutputs": [{ "kind": "document", "label": "Pitch deck" }]
    },
    {
      "ref": "meet",
      "title": "Run the first meetings",
      "goal": "Ten first meetings held and logged",
      "parentRef": "root",
      "trackRef": "goal",
      "blockedByRefs": ["list", "deck"],
      "plannedFor": "2027-03",
      "dueBy": "2027-05",
      "criteria": [
        {
          "key": "ten-meetings",
          "statement": "Ten meetings are logged, each with a next step",
          "check": { "kind": "evidence", "evidenceKey": "meeting-log" }
        }
      ],
      "expectedOutputs": [{ "kind": "document", "label": "Meeting log" }]
    },
    {
      "ref": "angels",
      "title": "Close the angel round",
      "goal": "Enough angels have signed to close the round",
      "parentRef": "root",
      "trackRef": "goal",
      "blockedByRefs": ["meet"],
      "criteria": [
        {
          "key": "angels-signed",
          "statement": "The signed tickets add up to the round",
          "check": { "kind": "evidence", "evidenceKey": "cap-table" }
        }
      ],
      "expectedOutputs": [{ "kind": "document", "label": "Cap table" }]
    },
    {
      "ref": "fund",
      "title": "Sign a lead fund",
      "goal": "One lead fund has signed a term sheet",
      "parentRef": "root",
      "trackRef": "goal",
      "blockedByRefs": ["meet"],
      "criteria": [
        {
          "key": "offers-compared",
          "statement": "Every offer is compared on valuation, amount and control",
          "check": { "kind": "evidence", "evidenceKey": "offer-table" }
        }
      ],
      "expectedOutputs": [{ "kind": "document", "label": "Offer comparison" }]
    }
  ],
  "entities": [
    {
      "ref": "route",
      "profileSlug": "decision",
      "title": "Raise from angels or a fund",
      "properties": {
        "decisionStatus": "proposed",
        "summary": "Angels close faster; a fund brings a lead and a bigger round.",
        "decisionOptions": [
          { "label": "Angels", "value": "angels" },
          { "label": "A fund", "value": "fund" }
        ],
        "recommendedOption": "angels",
        "answerBy": "2027-04-30"
      }
    }
  ],
  "links": [
    {
      "type": "blocked_by",
      "fromRef": "angels",
      "toEntityRef": "route",
      "option": "angels"
    },
    {
      "type": "blocked_by",
      "fromRef": "fund",
      "toEntityRef": "route",
      "option": "fund"
    }
  ]
}
```

**DOMAIN EXAMPLE — a new space, a kind with its lifecycle, the playbook that works it, an automation that runs it, a pipeline and a page for each record, in ONE plan the person approves once.** Every step lives in the new space through `workspaceRef`; the playbook runs on the kind through `subjectProfileRef`; the lifecycle names the kind through `kindRef`; a flow names the playbook by its name (`playbookName`: the plan applies playbooks before automations, so the name resolves); a renderer names the cell (`cellRef`) and the playbook (`target.ref`). The pod applies them in that order (space, kinds, lifecycles, playbooks, automations, views, cells, renderers), whatever the order you send. Approving it on its page turns the playbook and the automation on (send `status: "draft"` / `enabled: false` to keep one off).

```json
{
  "summary": "Set up the acquisition radar",
  "workspaces": [{ "ref": "ws", "name": "Acquisitions" }],
  "kinds": [
    {
      "ref": "target",
      "slug": "acquisition-target",
      "displayName": "Acquisition target",
      "workspaceRef": "ws",
      "fields": [{ "slug": "revenue", "valueType": "number" }]
    }
  ],
  "lifecycles": [
    {
      "ref": "target-flow",
      "kindRef": "target",
      "options": [
        { "key": "spotted", "category": "open" },
        { "key": "qualified", "category": "active" },
        { "key": "dropped", "category": "lost" },
        { "key": "signed", "category": "done" }
      ],
      "initialStatus": "spotted"
    }
  ],
  "playbooks": [
    {
      "ref": "qualify",
      "name": "Qualify a target",
      "goalTemplate": "Decide whether to pursue this target",
      "subjectProfileRef": "target",
      "workspaceRef": "ws"
    }
  ],
  "automations": [
    {
      "ref": "on-new",
      "name": "Qualify each new target",
      "triggerType": "event",
      "workspaceRef": "ws",
      "flowDefinition": {
        "triggerConfig": { "eventPattern": "entity.create.completed" },
        "nodes": [
          { "id": "start", "type": "trigger", "data": {} },
          {
            "id": "run",
            "type": "playbook_run",
            "data": { "playbookName": "Qualify a target" }
          }
        ],
        "edges": [{ "id": "e1", "source": "start", "target": "run" }]
      }
    }
  ],
  "views": [
    {
      "ref": "board",
      "name": "Targets",
      "viewType": "pipeline",
      "scopeProfileSlugs": ["acquisition-target"],
      "config": { "profileSlug": "acquisition-target" },
      "workspaceRef": "ws"
    }
  ],
  "cells": [
    {
      "ref": "page",
      "name": "Target page",
      "rendererSource": "export default function Page() { return null; }",
      "workspaceRef": "ws"
    }
  ],
  "renderers": [
    {
      "ref": "page-on-playbook",
      "target": { "kind": "playbook", "ref": "qualify" },
      "slot": "detail",
      "scope": "pod",
      "cellRef": "page"
    }
  ]
}
```

**EXAMPLE 1 — raw text**

```json
{
  "text": "Met Ada Lovelace of Acme at the conference — she owns their data platform and wants a demo in March."
}
```

**EXAMPLE 2 — one structured entity, with properties + a long body**

```json
{
  "entities": [
    {
      "profileSlug": "person",
      "title": "Ada Lovelace",
      "properties": { "email": "ada@acme.com", "role": "Head of Data" },
      "content": "## Notes\nOwns the data platform. Wants a March demo."
    }
  ]
}
```

**EXAMPLE 3 — a small graph (refs link entities that do not exist yet)**

```json
{
  "entities": [
    {
      "ref": "p1",
      "profileSlug": "person",
      "title": "Ada Lovelace",
      "properties": { "email": "ada@acme.com" }
    },
    {
      "ref": "c1",
      "profileSlug": "company",
      "title": "Acme Corp",
      "properties": { "website": "https://acme.com" }
    }
  ],
  "relations": [{ "sourceRef": "p1", "targetRef": "c1", "type": "works_at" }]
}
```

**TABLE EXAMPLE — a register of many rows of one kind, each linked to an existing record by an exact value** (at most 500 rows per call, one proposal). Column `title` names each row; the other columns are properties. `linkBy` links a row to the existing entity of `profileSlug` whose `property` equals that cell exactly. Cells that match no entity, or several, are not linked and come back in the reply's `table` (`unmatched`, `ambiguous`), by row. Send it with `validate: true` first to see those before anything is written.

```json
{
  "table": {
    "profileSlug": "expense",
    "columns": ["title", "amount", "currency", "receipt"],
    "rows": [
      ["Train Paris to Lyon", 42, "EUR", "R-0012"],
      ["Hotel Lyon", 120, "EUR", "R-0013"]
    ],
    "linkBy": [
      {
        "column": "receipt",
        "profileSlug": "document",
        "property": "receipt",
        "type": "references"
      }
    ]
  }
}
```
