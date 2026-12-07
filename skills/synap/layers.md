## The four layers: data, displays, engine, sources

Read this once; it is for your own reasoning. Never show "layer 1/2/3/4" to the person (`response-style`): they hear plain words (a goal, a space, a look, a connection).

Everything in a pod is one of four things, stacked:

| Layer                    | What it is                                                                                              | Doors                                                                                                                                                                  |
| ------------------------ | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **1. Data**              | kinds, entities, relations: what is remembered                                                          | `synap_capture`, `synap_define_kind`, `synap_create_entity`, `synap_link_entities`                                                                                     |
| **2. Displays**          | what SHOWS the data: a view, a card (renderer binding), a bento, a document, a whiteboard, an HTML page | `synap_find_surfaces`, `synap_create_view`, `synap_create_surface`, `synap_create_document`, `synap_promote_cell_to_renderer` (pick the body: `system/surfaces/skill`) |
| **3. Engine**            | what MOVES the work: playbooks, goals, automations, rules                                               | `synap_create_playbook`, `synap_start_track`, `synap_create_automation`, `synap_create_rule`                                                                           |
| **4. Sources and tools** | what brings data in or lets the pod act outside: connectors, capabilities                               | `synap_list_capabilities`, `synap_run_capability` (never inside a plan: `from-intent` §2b)                                                                             |

### The order

Start from data, then the display and/or the engine (they can run in parallel: they read the same data), then sources. A layer built before the one under it has nothing to stand on; a layer left out leaves the person with a pile they cannot see or run.

### Every object you create gets a display offer

Data with no way to see it is half done. Whenever you create an object, offer its display in the same reply, in the same plan when it references the new object (`from-intent` §2: one proposal per connected plan), and name which body and why:

| You created                  | Offer                                                                                                                       |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| a kind (`synap_define_kind`) | its card or view: `synap_find_surfaces` first (one may exist); a playbook works the kind: `synap_propose_app_from_playbook` |
| a playbook                   | `synap_propose_app_from_playbook`                                                                                           |
| a project                    | its home: a whiteboard (`from-intent`, "Starting a project")                                                                |
| a space                      | the view or bento that makes it usable, never an empty scaffold                                                             |

A view is a saved query plus a preferred layout (decision eaea6d25): it holds no records, so changing the look never moves data. Offer, do not impose: one line and one confirm. A display is a look at the same data, never a copy of it (`rules/apps-are-views-of-pod-state`, `surfaces`).

### Reaching the person

Hand back ONE link, the home of what you made; everything else is reachable from it. Say what the person can now see and do, in their words.
