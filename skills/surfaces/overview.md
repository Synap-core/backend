# Surfaces: one way to make UI on any pod object

Every UI on a pod is a **Surface**: a body anchored to an object (an entity, a kind, a space, a project, a goal, a playbook, a session). It opens with that object's context and brand.

- **Derived body**: the **View**, computed from a query and a config.
- **Composed bodies**: **Document** (text with live embeds), **Bento** (a responsive grid of blocks), **HTML artifact** (a designed page or deck, read-only data; people see it as a **Page**), **Whiteboard** (a canvas to think together). Presenter is a mode that plays a document or a board as slides; it is not a body.
- Everything placed inside a composed body is a **Block**, one of three kinds: `view` (a saved view), `entity` (one record) or `cell` (a catalog or generated cell, `cellKey` + `props`).
- Two relations: **renders** = a kind's default look per slot (list, detail, card, dashboard), kind-level only; **attached** = 0..n extra surfaces on one object.

## First: which playbook is this?

A screen that makes a person DO something (make, plan, send, import, review) is the front of a flow, and the flow lives on the pod. Before you make any screen, answer in one line, with ids:

1. **Which playbook does it?** `synap_find` with the person's words, then `synap_match_playbooks`. None: make the playbook first. It has a start, an end and a result; what one must know to do it well is a skill it names; a single act is a tool or a capability; an automation only when it starts by itself.
2. **Does the playbook have its own page?** `synap_find_surfaces` (kind `playbook`). None: attach one, a cell that asks its questions, starts it (the frame's `run_playbook`) and shows the result. An object opens on its own page first, and on the basic one only when it has none.
3. **What is left outside the pod?** Only opening and starting. An app that calls an AI by itself, writes its own prompt or holds the steps of a flow is a second copy of the flow. If the pod cannot express it, say what is missing; never go around it.

**Where it is built**: on the pod first, through the doors below: no code change, no release, and it can go on the Marketplace, the playbook with its page. A kind, a project or a space starts with no look of its own: offer to make one, never make it unasked.

## The path: find, choose, create anchored, inspect, hand over

1. **Find.** `synap_find_surfaces` with `kind` and `id` (the object's anchor) lists what the object already carries: its kind's renderers, the surfaces attached to it, its body document, views pinned to it, its home or start page, session outputs and Sites. A store it could not read comes back under `unavailable`: that is not "nothing there". Then `synap_list_views` and `synap_list_cells`. Reuse or extend; never make a twin.
2. **Choose the body** with the table in "Which body", and say in one line which one and why.
3. **Create it anchored.** For ONE object: `synap_create_surface` with `anchor` (`{kind, id}`; a kind of record goes by its slug: `{kind: "profile", id: "task"}`), `body`, `title` and the body's `spec`, or pass `attachTo: {kind, id}` to `synap_create_view` or `synap_create_document`. To put a surface that already exists on one more object: `synap_attach_surface` (`detach: true` takes it off). A document that holds a `:::synap-ask` is created without `attachTo`, then attached with `synap_attach_surface`. **A Home is any surface**: what a space, a project or a goal opens on is one view, document or cell, set with `synap_set_start_page` (`workspaceId`, `projectId` or `trackId`, then `viewId`, `documentId` or `cellKey`) or with `synap_attach_surface` in `slot: "detail"`; a cell for a project or a goal goes through `synap_promote_cell_to_renderer`; with none set it shows the invitation. A goal with a Home opens on it; its checks and work stay one tab away, in Progress. Work for a whole space (a list of every deal, the space's own dashboard) is created in that space with `synap_create_view` or `synap_create_document`.
4. **Inspect it** before you hand it over: `synap_inspect_surface` with `kind` (`cell`, `document` or `view`) and `typeKey` or `id` (a cell by `typeKey`, a document or a view by `id`) reports section by section: the reads it made, hard-coded colours instead of tokens, accessibility, and the render. A section it could not check comes back `unavailable` (the render always does on the pod: it has no headless renderer), and that is not a pass: open the surface yourself for what it could not see. Fix what it names first.
5. **Hand over**: give the person the open link the reply carries, `/open/<kind>/<id>?surface=<id>` for an attached surface, `/open/<id>` otherwise. An agent's write is a proposal: `proposed` is success; pass the review link on, never retry.
