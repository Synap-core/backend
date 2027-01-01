/**
 * The version of the frame contract: what a cell may ask its host and what
 * the host tells it. A renderer bundle built against a newer version needs a
 * pod that answers it, so the version is what a bundle names as a requirement
 * (a pod on an older release holds the bundle instead of running cells whose
 * reads and writes it would refuse).
 *
 * Bump it, and record the new shape in its test, whenever an op gains, loses
 * or changes a param (`read-ops.ts`, `write-ops.ts`), an op's answer changes
 * shape (it joins or leaves `CELL_BRIDGE_PROJECT_SPACE_OPS`, a param becomes
 * a list), the init context gains a field a cell reads
 * (`CellFrameInitContext`), a cell may declare a new input
 * (`CELL_FRAME_INPUTS`), or a message gains a field.
 *
 *   1  the contract before 23 Nov 2026
 *   2  `views.execute` limit / offset, `update_entity` title (alone or with
 *      properties), `profiles.get` fill, init `locale`, `synap:error` reason
 *   3  the frame's context (`surface-context.ts`): `synap:context` /
 *      `synap:context:result` (`window.synap.context()`,
 *      `SynapWidget.context()`), init `anchor` / `projectId` / `goalId` /
 *      `filters` / `brand`, and the brand's CSS after the host's tokens
 *   4  `graph.of`: an entity's graph neighbours (semantic relations and
 *      structural property links) for HTML pages and frames
 *   5  what a space runs: `automations.list`, `automations.runs`,
 *      `playbooks.list`, `surfaces.of` (lean answers)
 *   6  kit layers (`@synap/kit/<layer>`, a bundle's `kit:<layer>` host
 *      modules, embedded only in a frame whose cell imports them) and the
 *      live room (`live-room.ts`: the `document.room` op a cell declares,
 *      the `synap:room:*` messages)
 *   7  a space map's doors: context `workspaceIds` (a project's spaces), a
 *      cell on a project reads `CELL_BRIDGE_PROJECT_SPACE_OPS` across them
 *      (`CellBridgeProjectAnswer`), and what a space connects to:
 *      `connections.list`, `capabilities.list` (lean answers)
 *   8  batch reads: `flow.of` and `attention.needsYou` take `profileSlugs`,
 *      `playbook.process` takes `playbookIds` (a list param,
 *      `CELL_BRIDGE_LIST_PARAMS`), answered per key
 *      (`CellBridgeBatchAnswer`); and `attention.needsYou` on a project reads
 *      every space of it (`CELL_BRIDGE_PROJECT_SPACE_OPS`, answered per
 *      space); each space of a project answer carries its `name`; a frame
 *      may open a `workspace` (`FRAME_OPEN_KINDS`). From 8 the shape also
 *      holds the project ops, the list params and the open kinds: moving an
 *      op in or out of them changes its answer.
 *   9  the proposed input (`proposed-input.ts`, wave 7 design fe9803a4
 *      §2.2): a renderer bundle's cell declares `inputs: ["proposed"]`, and
 *      only then its init carries `proposed` (the object as a pending request
 *      would leave it: the fields the request sets, their values now and
 *      after); while it does, every write from the frame is answered denied.
 *      From 9 the shape also holds the declarable inputs and the proposed ops.
 *  10  a space's health: `space.health` (the findings `synap_diagnose`
 *      reads for a space, lean through `spaceHealthAnswer`), one space's
 *      read (`CELL_BRIDGE_SPACE_READ_OPS`) and, on a project, per space
 *      (`CELL_BRIDGE_PROJECT_SPACE_OPS`)
 *  11  a proposed BODY (`CellFrameProposed.content`, time-dimension plan
 *      3c716c27 P1): a document a request would create has no id, so the
 *      document cell is handed its whole markdown and draws it read-only,
 *      with no room. From 11 the shape also holds the body's formats
 *      (`CELL_FRAME_PROPOSED_CONTENT_FORMATS`).
 *  12  the module door (`frame-modules.ts`): a frame asks its host for one of
 *      its bundle's kit layers on demand (`synap:module:get` →
 *      `synap:module`), so a heavy engine (the diagram and math engines,
 *      `kit:fences`) is carried by no srcdoc. From 12 the shape also holds
 *      the door's message types.
 *  13  a bundle may carry five kit layers (`RENDERER_BUNDLE_MAX_KIT_LAYERS`,
 *      was four): a document's live cells come on demand as `kit:cells`.
 *      Every pod's install check holds the cap, so from 13 the shape also
 *      holds it: an older pod HOLDS a five-layer bundle instead of refusing it.
 *  14  what the pod forecasts: `pod.forecasts` (each measured trend the
 *      pod-health tick fits, today its disks: value, limit, growth a day,
 *      days left and the history fitted; lean through `podForecastsAnswer`),
 *      a pod admin's pod-wide read
 *  15  one object of the machinery, by its id: `playbooks.get`,
 *      `automations.get` (its flow and its recent runs with per-step status),
 *      `automations.run`, `capabilities.get` (lean answers: `playbookGetAnswer`,
 *      `automationGetAnswer`, `automationRunAnswer`, `capabilityGetAnswer`)
 *  16  a bundle may carry six kit layers (`RENDERER_BUNDLE_MAX_KIT_LAYERS`,
 *      was five: `kit:flow` is its own layer) and its defaults may name the
 *      engine pages (`ENGINE_PAGE_DEFAULT_SLOTS`: `playbook`, `automation`,
 *      `run`), each an `entity-detail` cell. From 16 the shape also holds
 *      those slots.
 *  17  the pod's maps: `kinds.map`, `data.map` (`kind`, `limit`, `offset`)
 *      and `engine.map`, lean networks a graph cell draws (`graph-maps.ts`:
 *      `kindsMapAnswer`, `dataMapAnswer`, `engineMapAnswer`)
 *  18  the host's PROJECT FILTER (`projectFilter` on the frame read door,
 *      beside `workspaceId`, distinct from the project lens `projectId`):
 *      "this space, only what is filed in this project". How each op answers
 *      under it is `CELL_BRIDGE_PROJECT_FILTER_OPS` (filters, unaffected or
 *      refused), which the shape holds from 18.
 *  19  what the pod holds by kind: `data.kinds` (each kind's count and how
 *      the things of two kinds link, `dataKindsAnswer`); `engine.map` also
 *      draws the tools an automation's flow calls (`uses` edges)
 *  20  the whole graph: `graph.skeleton` (`version`), every thing the viewer
 *      reads as a columnar skeleton and the relations between two of them
 *      (`graph-skeleton.ts`), or `{ unchanged: true }` when the version the
 *      host holds is current; read once on a project
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`), narrowed under a project filter
 *  21  the work graph: `work.graph` (`trackId`), the goals (each with the
 *      goal it sits under), the sessions and the `serves`, `blocked_by` and
 *      `spawned_from` links between them, folded from the pod's one work
 *      graph read (`work-graph.ts`); read once on a project
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`), refused under a project filter
 *  22  the command bar as a renderer cell (`command-bar.ts`, founder 7 Dec
 *      2026): a bundle's `defaults["command-bar"]` names a cell whose
 *      contentKind is `command-bar` (`HOST_SLOT_DEFAULT_SLOTS`); the host
 *      tells the warm frame it is shown or hidden (`synap:command-bar`, with
 *      the page's context) and the frame asks to close
 *      (`synap:command-bar:dismiss`); what a bar reads: `find.things`,
 *      `search.records`, `entities.recent`, `commands.list`, and
 *      `playbooks.list` `params`; `catalogs`, `collections` and
 *      `entityTypes` are list params. From 22 the shape also holds the host
 *      slots, the bar's messages and its context's fields.
 *  23  a block's action, as the person (`@synap-core/types/actions`): the
 *      write op `act { action, subjectId, input, fingerprint }` (today
 *      `answer-ask` → `focusSessions.answerOutput`), sent only by a frame its
 *      host lets act (`CellFrameHostOptions.acts`; declared only by a
 *      renderer bundle from Synap), answered `data.result` (`applied |
 *      proposed | denied | stale | failed`); and the read `sessions.ask`
 *      (`id`, `slot`): one question of a session, its stored slot, answer,
 *      asker and the viewer's role (`askSlotAnswer`)
 *  24  what a command bar runs and asks (founder 9 Dec 2026: the browser's
 *      palette, whole): the write ops `run_playbook` (`playbooks.run`, its
 *      launch choice `resolveRunChoice`) and `run_capability`
 *      (`capabilities.execute`), each governed with the frame as its issuer
 *      (an untrusted cell's run proposes); the read `ask.answer` (one
 *      answer from the recall door, `askAnswerAnswer`); `commands.list`
 *      rows name the page they open on (`opens`); a frame may open a
 *      `capability`, `tool`, `skill` or `automation` (`FRAME_OPEN_KINDS`).
 *      `synap:surface:open` is THE door a frame opens an object through;
 *      `synap:navigate` stays a clicked link (an href).
 *  25  Engine's When column and its panel (decision 5e8b28d8): `engine.map`
 *      answers `event` nodes (`when:<key>`, what wakes an automation or
 *      starts a process: an event, the clock, a webhook, a person) with
 *      `reacts_to` / `starts` edges, and each node carries `trigger`,
 *      `condition`, `steps`, `stages`, `writes`, `runs`, `health` and
 *      `startedBy` (`EngineMapNode`); a map selection may name an `event`
 *      (`MAP_SELECTION_TYPES`). The op tables are unchanged: the recorded
 *      shape is 24's.
 *  26  kit layers embed TRANSITIVELY (`FRAME_KIT_LAYER_EMBEDDING`,
 *      `cellModuleFrameKit`): a frame carries the layers its kit and its
 *      layers import, not only the ones its code names, so a bundle can
 *      hold the libraries its kit and layers share in shared layers,
 *      grouped by who uses them; a bundle may carry twelve kit layers
 *      (`RENDERER_BUNDLE_MAX_KIT_LAYERS`, was six). A bundle built for 26
 *      imports such a layer from its kit; a pod on 25 would not embed it,
 *      so it holds the bundle. From 26 the shape also holds how a frame
 *      embeds its layers.
 *  27  an engine trigger's own words: `engine.map`'s `EngineMapTrigger`
 *      carries `label` (the automation's trigger step label, which a catalog
 *      authors), and `engineMapWhenWords` says it first, so a domain's event
 *      words live in its catalog. The op tables are unchanged: the recorded
 *      shape is 26's.
 *  28  the pod's health by section: `pod.health` (`section`; with none, the
 *      index of sections; with one, its mark, reason, measured count, 14-day
 *      mark strip and metrics, the same read as `synap_diagnose
 *      type:<section>`; lean through `podHealthAnswer`), a pod admin's
 *      pod-wide read.
 *  29  the count door: `entities.count` (`profileSlug`, `facetSlug`,
 *      `includeDescendants`, `createdAfter`, the list params `statuses` and
 *      `statusCategories`), how many things `entities.list` would page
 *      through, with no row read (`{ total }`); it narrows under a project
 *      filter as the list does, and under a project LENS it is read once
 *      over the caller's floor narrowed to the project
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`: a per-space sum would count a
 *      pod-wide thing once per space). A stat card counts through it, never
 *      by the length of a capped page. From 29 a frame's `views.execute`
 *      answers the rows WITHOUT `relations` (the key is absent: not read); a
 *      page that read `.relations` from it reads `graph.of` instead.
 *  30  batch reads of one object by id: `entities.get` and `graph.of` take
 *      `ids`, `automations.runs` takes `automationIds` (list params,
 *      answered per key, `CellBridgeBatchAnswer`): a whiteboard asked one
 *      read per card, a space map one per failing automation (finding
 *      eec3b2d7).
 *  31  the block actions the host knows are part of the shape
 *      (`@synap-core/types/actions`): `set-project-icon` (`projects.update`)
 *      and `set-space-icon` (`workspaces.setIdentityIcon`) join
 *      `answer-ask`, each sent as `act { action, subjectId, input: { icon },
 *      fingerprint }` by the icon picker cell (founder, 10 Dec 2026). A
 *      bundle built for 31 sends them; a pod on 30 would deny them, so it
 *      holds the bundle.
 *      filter as the list does. A stat card counts through it, never by the
 *      length of a capped page.
 *  32  the links leaving some things: `relations.from` (`sourceIds`, a list
 *      param answered as one page of edges, `type`, `limit`, `offset`; lean
 *      through `relationsFromAnswer`), what a graph view's frame reads to
 *      draw the relations among its rows
 *  33  time (`time-reads.ts`): `events.window` (`from`, `to` required,
 *      `[from, to)` at most its scope's `TIME_READ_CAPS` days; `subjectIds`,
 *      `types`, `subjectTypes`
 *      list params; `sessionId`, `cursor`, `limit`), what happened, newest
 *      first, through the events door's floor, lean (`eventsWindowAnswer`)
 *      and keyset-paged, refused on a project (`CELL_BRIDGE_PROJECT_REFUSED_OPS`);
 *      and `entities.window` (`from`, `to`, `statusCategories`, `timeZone`,
 *      `limit`), what is dated in the window across kinds, lean
 *      (`entitiesWindowAnswer`), on a project read once
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`)
 *  34  a channel (`chat-turn.ts`, decision 75771780 "Chat inside a renderer
 *      frame"): the reads `chat.channel` (`channelId`, `includeContext`:
 *      `chat.getChannel`'s answer), `chat.messages` (`channelId`, `cursor`,
 *      `limit` at most `CHAT_MESSAGES_FRAME_MAX_LIMIT`: `chat.getMessages`'
 *      answer) and `chat.members` (`channelId`: `chat.listRoomMembers`'
 *      answer), each the procedure's own so the app's room runs on its own
 *      hooks; and the live op `chat.send`, declared only by a renderer
 *      bundle from Synap: the frame sends `synap:turn:send` / `cancel`, the
 *      host sends the message AS THE PERSON in the channel ITS page shows
 *      (`POST /api/chat/turns`) and relays the turn as `synap:turn:event`,
 *      then one `done` or `failed`. A bundle built for 34 declares it; a pod
 *      on 33 would refuse the op, so it holds the bundle. From 34 a bundle
 *      has two size limits (founder, 14 Dec 2026): what ONE frame embeds
 *      (`RENDERER_BUNDLE_MAX_VIEW_BYTES`, 16 MB: the React modules and the
 *      tokens, the cell, the kit and the layers it embeds; a layer fetched on
 *      demand does not count) and the whole pack
 *      (`RENDERER_BUNDLE_MAX_PACK_BYTES`, 256 MB), where 33 held the whole
 *      bundle to 16 MB. A pod on 33 would refuse a pack past 16 MB, so it
 *      holds it; from 34 the shape also holds both limits.
 *  35  never released: reserved for backend#2016 (words handed to ⌘K),
 *      which landed after 37 and is 38.
 *  36  a proposal card (`proposals/card.ts`, founder 16 Dec 2026: the ask
 *      card's in-place answer, for requests): the read `proposals.get`
 *      (`id`: the viewer's own `proposals.get`, lean through
 *      `ProposalCardAnswer`; NOT_FOUND for a request the viewer may not
 *      see; read only by a renderer bundle from Synap,
 *      `CELL_BRIDGE_SYNAP_ONLY_READ_OPS`) and the block actions
 *      `approve-proposal` (`proposals.approve`, bound to the revision the
 *      card showed) and `reject-proposal` (`proposals.reject`); and the
 *      bridge's error CODES (`error-codes.ts`): `synap:query:result` and
 *      `synap:mutate:result` carry `code` (`NOT_FOUND`, `FORBIDDEN`,
 *      `BAD_REQUEST`, `FRAME_READ_UNDECLARED`) beside `error` when the door
 *      typed its refusal, so a frame tells "not yours to see" from "failed".
 *      An older frame ignores `code`; a bundle that relies on it, or on the
 *      new read or actions, needs 36.
 *  37  a channel's page (the channel wave, founder 16 Dec 2026, plan
 *      b70cb81c, phase A; `page-cell.ts`, `chat-room.ts`): the init of a
 *      cell that declares `presentation: page` (it IS the object's page: the
 *      host draws no object page around it, only its window controls) may
 *      carry `placement` (`side` | `page`, where the host placed it) and
 *      `hostInset` (`{start, end}`, the CSS px the host's overlaid controls
 *      take on the cell's top row), both optional and sent only to a page
 *      cell (`pageCellInitFields`); `chat.channel` takes `includePlace` and
 *      then answers the room's `place` (`ChatChannelPlace`: its space and
 *      project, named on the viewer's floor); the reads `chat.mentionables`
 *      (`channelId`, `query`, `kinds` a list param of
 *      `CHAT_MENTIONABLE_KINDS`, `limit` at most
 *      `CHAT_MENTIONABLES_MAX_LIMIT` a list: `chat.listMentionables`' answer,
 *      `ChatMentionablesAnswer`, the composer's `@` and `#`) and
 *      `chat.search` (`channelId`, `query`, `limit` at most
 *      `CHAT_SEARCH_FRAME_MAX_LIMIT`: `chat.searchMessages` in that
 *      channel), both read only by a renderer bundle from Synap
 *      (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`); and the live op `chat.markRead`,
 *      declared only by a renderer bundle from Synap: the frame sends
 *      `synap:chat:read`, the host marks the channel ITS page shows read for
 *      the person (`chat.markChannelRead`) and answers
 *      `synap:chat:read:done`. A bundle that declares the new reads or the op
 *      needs 37; a pod on 36 would refuse them, so it holds the bundle. A
 *      bundle that declares `presentation: page` needs 37 too (a pod on 36
 *      refuses the value as invalid, so it holds the bundle). An older cell
 *      ignores the two init fields.
 *  38  words handed to ⌘K (founder, 16 Dec 2026, finding 8ecd9ad8): the
 *      command bar's show message `synap:command-bar` gains `query`, the
 *      words an opening was handed (Home's pill), at most
 *      `COMMAND_BAR_QUERY_MAX` characters (`parseCommandBarMessage`); the
 *      cell opens with them typed instead of empty, so pod admin opens the
 *      cell for a handed opening too. A bundle built for 38 reads it; a pod
 *      on 37 would never send it (the cell would open empty and drop the
 *      words), so it holds the bundle. From 38 the shape also holds the
 *      message's fields (`COMMAND_BAR_MESSAGE_FIELDS`).
 *  39  the palette brain (wave 6f5b924c, lane W1b: what the browser's
 *      palette reads and writes directly, through the bridge): the read
 *      `search.records` takes `viewTypes` (a list param, the views it reads
 *      by type); the reads `query.understand` (`query`: what the pod
 *      understands of the words, `knowledge.search` `parseOnly`, lean through
 *      `queryUnderstandAnswer`) and `intelligence.commands` (`limit`: the
 *      viewer's AI commands, `intelligence.listCommands`, lean through
 *      `intelligenceCommandsAnswer`); the write ops `start_session`
 *      (`focusSessions.create`), `create_rule` (`skills.createRule`, its
 *      scope `createRuleFrameScope`) and `run_command`
 *      (`intelligence.runCommand`, `commandArgumentValues`), each with the
 *      frame's identity, its trust resolved by the pod (an untrusted cell's
 *      session or rule proposes; its command is refused), and the field rule
 *      `text!`; a frame may open a `channel` or a `project`
 *      (`FRAME_OPEN_KINDS`) and a kind's page by its slug
 *      (`FRAME_OPEN_SLUG_KINDS`, `kind`); and the host-stamped POD-WIDE lens
 *      (`podWide` on the frame read door): a frame asks with `lens: "pod"`
 *      on `find.things` or `search.records` (`CELL_BRIDGE_POD_LENS_OPS`,
 *      `frameAsksPodLens`), only the command bar's host honours the ask
 *      (`CellFrameHostOptions.podLens`; any other host drops it) and stamps
 *      `podWide`, and the pod refuses it for any other surface or op, a
 *      project lens or filter, and a key bound to one space. A bundle that
 *      reads or writes any of these needs 39; a pod on 38 refuses them, so
 *      it holds the bundle. From 39 the shape also holds the pod lens ops and
 *      the slug kinds.
 *  40  the Data map's bubbles (founder, 17 Dec 2026; POC 866da89d round 2,
 *      document 9adbdc3e): the read `data.spaces` (every space the caller
 *      reads, the empty ones too, with its kinds and their counts, and how
 *      many links join the things of two spaces; lean through
 *      `dataSpacesAnswer`, read by a frame with `parseDataSpaces`; on a
 *      project, the project's spaces the caller reads, read once,
 *      `CELL_BRIDGE_PROJECT_MERGED_OPS`); the param `space` on `data.kinds`
 *      and `data.map` (`CELL_BRIDGE_SPACE_NARROW_OPS`), which narrows a
 *      pod-wide frame's read to ONE space the caller reads (a space opened in
 *      place on the pod-wide map), refused with a project lens or filter, the
 *      pod-wide stamp or another host-named space; and a map selection may
 *      name a `space` (`MAP_SELECTION_TYPES`). A bundle that reads any of
 *      these needs 40; a pod on 39 refuses the op and drops the param, so it
 *      holds the bundle. From 40 the shape also holds the narrowable ops and
 *      the map selection's types.
 *  41  the host's command pack (wave "one input for all of Synap", lane
 *      W1c): the command bar's show message `synap:command-bar` gains
 *      `pages`, the host's own pages the viewer may open (pod admin: its
 *      navigation, and inside a space or a project that scope's pages), each
 *      `{ id, title, path, subtitle?, keywords? }` with `path` on the host,
 *      at most `COMMAND_BAR_PAGES_MAX` of them and each field within
 *      `COMMAND_BAR_PAGE_LIMITS` (`parseCommandBarMessage` refuses anything
 *      else whole). The cell finds them by their words and opens one through
 *      the frame link door. A bundle built for 41 lists them; a pod on 40
 *      never sends them (the cell would find no page), so it holds the
 *      bundle. From 41 the shape also holds a page's fields and the most
 *      pages a show carries.
 *  42  the Engine's river (founder, 17 Dec 2026, direction C and its
 *      categories "Set 2", document 9adbdc3e): each automation of
 *      `engine.map` carries `autonomy` (how far it goes alone: `run`,
 *      `tell`, `propose`, `alone`, `agent`), `produces` (`process`,
 *      `written`, `message`, `outside`, `created`, `changed`, `nothing`) and
 *      `creates` (the kinds it creates), each from its stored flow by ONE
 *      rule (`classifyEngineFlow`, `engine-river.ts`); a map selection may
 *      name a `river` pick (a box or a band; the person's ribbon pick was
 *      removed by backend#2148; `engineRiverPickId`, `MAP_SELECTION_TYPES`). A bundle that draws the
 *      river needs 42: a pod on 41 sends no categories (the frame then
 *      keeps its pill map). From 42 the shape holds the `river`
 *      map selection type.
 *  43  a playbook's run, drawable (finding bb3d3374): `sessions.get` answers
 *      the lean session read AND `process`, the process its run follows
 *      (`sessionGetAnswer`, `SessionProcessFrame`: its playbook and its
 *      stages, the session's own first, else the run's frozen definition,
 *      else its playbook's; `unavailable` when that read failed, never an
 *      empty process). The lean
 *      read names no step and no playbook, so a run cell built for 42 had
 *      nothing to draw. A bundle that draws a run needs 43: a pod on 42 sends
 *      no process, so it holds the bundle. The op tables are unchanged: the
 *      recorded shape is 42's.
 *  44  (lane E of the room wave, the room's orchestration cards) and
 *  45  (lane R1, the room's doors through the frame): numbers held for those
 *      lanes (plan 6491f645), never released: 46 landed first, so each lane
 *      takes the next free number when it lands (lane E: 49, lane R1: 50).
 *  46  the live room in a frame (room wave lane R2, plan 6491f645, gap 2):
 *      the host relays what happens in the channel its page shows to the
 *      room cell's frame as ONE host message, `synap:room-event`
 *      (`room-events.ts`: `FrameRoomEventMessage`, built by
 *      `frameRoomEventOf`, read by `parseFrameRoomEventMessage`): a new
 *      message, a message changed (edited, deleted, a reaction, a pin), an
 *      agent answering, a branch decision, a route to a room, and `resync`
 *      after the host's socket was away. Only that channel's events, only
 *      what the pod sends the person, only to a frame whose cell may talk in
 *      the channel (`cellMaySendChat`). A bundle that draws a live room needs
 *      46: a pod on 45 sends nothing (the room is live only on the frame's
 *      own turns, as before). From 46 the shape also holds the room-event
 *      message, its version and its kinds (`roomEvent`).
 *  48  the BASE KIT through the module door (lane room-r5 of the room wave
 *      9efd9627): a frame may ask for `kit` (`FRAME_MODULE_BASE_KIT`,
 *      `isFrameModuleName`) besides a `kit:<layer>`. The document and room
 *      frames carry no kit (their layers are self-contained); a
 *      `:::synap-view` or `:::synap-cell` in a document or a message loads
 *      it on demand and draws the view or the cell live. A bundle built for
 *      48 asks for it; a pod on an older contract drops the ask (the embed
 *      shows its failed state after the module timeout), so it holds the
 *      bundle. The shared frame host (`createCellFrameHost`) stamps
 *      `hostContract` (this version) on every `synap:init`, so a frame
 *      reads whether its host serves the kit before it asks (absent = a
 *      host before 48: the embed says the pod must be updated, at once).
 *      From 48 the shape also holds the base kit's module name, its first
 *      contract and the init field.
 *      (47 was never released: it was held for lane E of the wave,
 *      #2075, which landed after 48 and takes 49.)
 *  49  a session's room carries its orchestration (lane E of the channel
 *      wave, founder 16 Dec 2026, plan b70cb81c; `session-room/index.ts`):
 *      the read `sessions.room` (`channelId`: `focusSessions.room`'s answer,
 *      `SessionRoomAnswer`, the cards of the session that channel belongs
 *      to, from `roomCards`: a plan to approve, the child work, the results,
 *      the other proposals; read only by a renderer bundle from Synap,
 *      `CELL_BRIDGE_SYNAP_ONLY_READ_OPS`), and the block action
 *      `stop-session` (`focusSessions.detachAgent` with `removeAs: "stop"`,
 *      bound to the agent the child card showed). A bundle that declares the
 *      read, or sends the action, needs 49; a pod on 48 would refuse both, so
 *      it holds the bundle.
 *  50  the room's doors (founder, 18 Dec 2026, the room wave, plan
 *      6491f645, lane R1; `room-doors.ts`): pod admin's room frame makes
 *      every door the browser's room makes. The reads `chat.reactions`
 *      (`messageIds`, a list param: `chat.getChannelReactions`' answer),
 *      `chat.branches` (`channelId`: `chat.getBranchTree`'s answer),
 *      `chat.pins` (`channelId`: `chat.listPinnedMessages`' answer),
 *      `chat.proposals` (`channelId`, `status`, `limit`: `proposals.list` of
 *      that one channel), `chat.slashables` (`limit`: the `/` menu,
 *      `chatSlashablesAnswer`), `users.me` (`usersMeAnswer`) and
 *      `files.image` (`id`: one stored image's bytes, `FileImageAnswer`, its
 *      own answer cap), `sessions.outputs` (`id`: `focusSessions.outputs`'
 *      answer) and `chat.memberCandidates` (`channelId`:
 *      `chat.listRoomMemberCandidates`' answer), all read only by a renderer bundle from Synap
 *      (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`); `chat.channel` takes
 *      `includeBranches`; the room's block actions (`react-to-message`,
 *      `pin-message`, `unpin-message`, `edit-message`, `delete-message`,
 *      `start-thread`, `answer-route-choice`, `settle-relayed-answer`,
 *      `trigger-automation`, `add-room-member`, `remove-room-member`,
 *      `bind-room`), `reject-proposal` takes `reasonCode`, an applied act's `data.id` (the thread or run
 *      it made); and the person-gesture write `attach_file` (`fileName`,
 *      `mimeType`, `data` under the field rule `base64!`), stored through
 *      the pod's upload door; a frame may open a `run` or an `agent`
 *      (`FRAME_OPEN_KINDS`); the block action `attest-ask`
 *      (`focusSessions.attestOutput`, an `act` ask's "I did this"). A bundle
 *      that reads, sends or declares any of these needs 50; a pod on 49 refuses them, so it holds the bundle. *  51  the palette door (search plan f3ddf5ae, phase 1; `palette-search.ts`):
 *      the read `palette.search` (`query`, `kinds` and `viewTypes` as list
 *      params, `limit`): one read per keystroke, the index and the database
 *      finds together on the viewer's floor, every row on one 0..1 score, and
 *      the kinds, the best row (`top`), `nothingMatched` and each source's
 *      state in the answer (`paletteSearchAnswer`). It is one of the reads a
 *      command bar's host may stamp pod-wide (`CELL_BRIDGE_POD_LENS_OPS`) and
 *      one a project's page reads once (`CELL_BRIDGE_PROJECT_MERGED_OPS`). A
 *      bundle that reads it needs 51; a pod on 50 refuses it, so it holds
 *      the bundle.
 *  52  the command bar's dictation (`command-bar.ts`): the host owns the
 *      microphone (a sandboxed frame cannot record). The frame asks with
 *      `synap:command-bar:dictate` (`start`, `stop`, `cancel`), the host
 *      answers with `synap:command-bar:dictated` (`listening`, `transcribing`,
 *      then `idle` with the words to add at the cursor, or `error` with a
 *      reason), and a show carries `dictation` (`available` or
 *      `unavailable`). A host on 51 sends no `dictation`, so a cell that
 *      draws a microphone draws none there.
 *  53  a new conversation from a frame (plan "one input, next" 336c184e,
 *      lane A1; founder decisions D1 and D3, 21 Dec 2026; `chat-turn.ts`):
 *      `synap:turn:send` gains `newConversation` (true: the pod makes a NEW
 *      room for this question, in the space and project of the HOST's page,
 *      pod-wide on a page with no space; its id comes back in the turn's
 *      `start` event) and `channelId` (keep talking in a channel the host
 *      gave the frame: the page's, or a new conversation's from its
 *      `start`). A send naming a channel the host did not give, or asking for
 *      a new conversation where the host starts none, is answered
 *      `failed: no-access`. Only the command bar's host starts new
 *      conversations, for a cell whose installed row declares `chat.send`.
 *      A bundle that sends either field needs 53: a host on 52 drops both
 *      and sends in the page's channel (or answers nothing where the page
 *      shows none), so it holds the bundle. From 53 the shape also holds a
 *      send's fields (`FRAME_TURN_SEND_FIELDS`).
 *  54  a document CHANGE drawn in the document's own editor (plan
 *      8516bc85, slice 1; `proposed-input.ts`): a cell may declare the input
 *      `proposed-edit` (`CELL_FRAME_INPUTS`), and only then its init carries
 *      `proposed` with `content.before` (the stored body the change was
 *      computed on) and `content.hunks` (`{ id, old, new }`); the frame
 *      posts what the person staged as `synap:context-update` meta
 *      (`parseProposedDecisions`). A bundle that declares it needs 54: a pod
 *      on 53 refuses the unknown input name, so it holds the bundle. From 54
 *      the shape also holds the declarable inputs' new name and the decision
 *      words (`CELL_FRAME_PROPOSED_DECISIONS`).
 *  55  a view takes the host's search and stage filter (plan dedcc7ab,
 *      decision 3a603738; `CellFrameViewNarrow`): `views.execute` gains
 *      `search` and `statuses` (a list param already), `lifecycle.board`
 *      gains `search`, and the init context gains `narrow` (a change
 *      arrives as a `synap:update`, no reload). They NARROW the saved view:
 *      the pod ANDs them onto its stored filters inside the same access
 *      scope; never a replace, never a widen. A bundle that sends them
 *      needs 55: an older host drops the params and shows the whole view,
 *      so it holds the bundle. (Renumbered from 54: #2410 took 54 first.)
 *  57  a microphone for any module frame (`frame-dictation.ts`; founder, Dec
 *      2026: dictation in the room): the live op `dictate` a cell declares
 *      in its `writes` (only a renderer bundle from Synap stores it). The
 *      HOST owns the microphone and the pod's transcription door; the frame
 *      is told `synap:dictation` (`available` or `unavailable`, once it has
 *      started and on a change), asks with `synap:dictate` (`start`, `stop`,
 *      `cancel`; or `synap:dictation:ask` to be told the state again, for a frame
 *      that mounted after the host's first one), and hears `synap:dictated` (`listening`, `transcribing`,
 *      then `idle` with the words to add, or `error` with a reason). The
 *      vocabulary is the command bar's 52, moved to one shared file. A bundle
 *      that declares `dictate` needs 57: an older host does not know the op
 *      and never answers, so it holds the bundle. (Renumbered from 55: main took 55 for the view narrow, #2471 takes 56.)
 *  58  the command bar at rest (`read-ops.ts`): the person's own reads
 *      `attention.needsYouCount`, `resources.recentOpened` (`limit`, `kinds`)
 *      and `launcher.get`. The last two are Synap-only
 *      (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`). A bundle that reads one needs 58;
 *      a pod on 57 or less refuses it, so it holds the bundle. (Planned as
 *      56, but 57 landed first: a pod on 57 lacks these reads, so 56 stays
 *      unused.)
 *  59  host items in the command bar (lane B12; founder, 22 Dec 2026: every
 *      page and app, and actions such as light and dark, from ⌘K;
 *      `command-bar.ts`): the show message gains `items` (the host's places
 *      and actions) and the frame may post `synap:command-bar:item` `{ id }`,
 *      which the host runs when the id was in its last show. A bundle whose
 *      bar draws items needs 59: a host on 58 sends none. From 59 the shape
 *      also holds an item's fields and the most items a show carries.
 *      (Numbered 58 at first: #2410 took 57 and #2471's launcher reads
 *      took 58 before this landed.)
 *  60  what a board places draws inside it: the reads `cellInstances.get`
 *      (`id`: one placed cell on the viewer's floor, `cellInstanceAnswer`)
 *      and `page.read` (`documentId`, `op`, `params` as JSON: one read of an
 *      HTML page the frame draws, answered by the frame read door AS that
 *      page, under the page's own declaration; a page that declares nothing
 *      reads nothing, and the page's own budget pays). Both are Synap-only
 *      (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`). `documents.get` hands over a
 *      whole page (`CELL_FRAME_MAX_BYTES`), and an answer past its cap is
 *      typed `ANSWER_TOO_LARGE` (`CELL_BRIDGE_ERROR_CODES`). A bundle that reads either needs
 *      60; an older pod refuses them, so it holds the bundle. (Renumbered
 *      from 57: 57, 58 and 59 landed first.)
 *  61  the relation types in a frame: the read `relations.types` (no params:
 *      `relations.listTypes`' answer), what a board's frame offers when an
 *      arrow between two records is saved as a relation. A bundle that reads
 *      it needs 61; a pod on 60 refuses it, so it holds the bundle.
 *  62  a live source in a frame (`source-reads.ts`): the reads `source.live`
 *      (`provider`, `kind`, `parentId`, `cursor`: the viewer's own list of a
 *      service that may only be shown live) and `source.image` (`provider`,
 *      `kind`, `parentId`, `id`: one listed item's picture, as bytes), both
 *      answered for a signed-in person only
 *      (`CELL_BRIDGE_PERSON_ONLY_READ_OPS`); and the open target
 *      `connect-source` (`parseFrameConnectSource`): the host opens its page
 *      to connect a service and brings the person back. A bundle that reads
 *      one or asks to connect needs 62; a pod on 61 refuses the reads and
 *      drops the ask, so it holds the bundle. From 62 the shape also holds
 *      the person-only reads and that target.
 *  63  `sessions.openAsks`: a project's (or space's) open questions for the
 *      viewer, lean rows a list cell draws with `sessions.ask`
 *      (`session-open-asks.ts`; `limit`: the owed slots of the sessions
 *      they own that carry an ask, drafts left out, oldest first). Read once
 *      over a project (`CELL_BRIDGE_PROJECT_MERGED_OPS`), narrowed under a
 *      project filter, read only by Synap's own cells. A bundle that reads
 *      it needs 63; a pod on 62 refuses it, so it holds the bundle.
 *  64  open beside, said both ways: the init context gains `besideKinds`
 *      (the kinds this host opens beside the page; absent where nothing
 *      opens beside: no beside panel, or a frame already in it), and an
 *      open message may carry `placement: "side"` (`parseFrameOpen`), the
 *      person's own "Open beside". Without it a document or a view opens as
 *      its page, as before; any other kind opens as it did. A host on 63
 *      sends no list and drops the placement (a document opens as its
 *      page), so a bundle works on both and need not require 64.
 *  65  one number over a kind's records: `entities.aggregate` (`profileSlug`,
 *      `field`, `fn`, `statuses`, `dateField`, `windowDays`, `trackId`; the
 *      count door's WHERE, one SQL aggregate of a number field, answered
 *      `{ value, counted, skipped }`, `EntityAggregateAnswer`), narrowed under
 *      a project filter and read once over a project
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`). What a goal's check reads to say
 *      "the paid invoices sum to at least 10 000". A bundle that reads it
 *      needs 65; a pod on 64 refuses it, so it holds the bundle.
 *  66  a deck edited by hand: the read `slides.get` (`documentId`: the deck
 *      and the revision to save against, for who may edit it; Synap-only)
 *      and the person-gesture write `save_slides` (`documentId`,
 *      `baseRevision`, `deck`, its own size limit), which the host sends only
 *      for the document the frame was opened on, answered `{ revision }`, or
 *      denied with `data.result: "conflict"` when the deck changed since. The
 *      frame says what the pod does not have yet (`synap:unsaved`,
 *      `frame-unsaved.ts`), so the host holds a person who leaves. A
 *      bundle's `defaults.slides` names the cell a deck opens in. A bundle
 *      that declares `save_slides` needs 66: an older pod refuses the op and
 *      the default, so it holds the bundle.
 *  67  the picture of an HTML page: the read `documents.picture`
 *      (`documentId`, `theme`: the viewer's mode), answered `ready` with the
 *      picture as a `data:` URL, `pending` while the pod draws it, or `none`
 *      with why (`page-picture.ts`), on the document's own read floor. A
 *      bundle that reads it needs 67; a pod on 66 refuses it, so it holds
 *      the bundle.
 *  68  `comments.threads`: the comment threads of the document the frame is
 *      drawn for, lean (`document-threads.ts`; `state`: open or resolved),
 *      each with its place, author, replies and the question it asks. The
 *      document is the surface's, never a param: an html page's own id, or
 *      the document the host draws a cell for (the door's `documentId`,
 *      stamped by the host as the one whose room it relays). Read only by
 *      Synap's own cells. A bundle that reads it needs 68; a pod on 67
 *      refuses it, so it holds the bundle.
 *  69  the command bar routes and keeps. Where a typed line could be sent: the read `palette.route` (`query`,
 *      up to `PALETTE_ROUTE_QUERY_MAX_CHARS` characters, a sentence and not
 *      a search word; `anchorKind` and `anchorId`, what the page shows),
 *      answered `{ suggestions, truncated? }` (`PaletteRouteAnswer`): at
 *      most three of the viewer's live work sessions and live goals the line
 *      fits, each saying what it is (`kind`: `session` with a `sessionId`, or
 *      `track`, a goal, with a `trackId` and its `projectId`), how it was
 *      found (`because`: name, page or words) and a reason in plain words;
 *      at equal evidence a goal comes before the sessions serving it, and a
 *      goal and a session of it are not both offered for the same evidence
 *      unless the line names the session; a goal the viewer cannot read or
 *      that is closed is never named; nothing fits is an empty list. It only
 *      suggests, it sends nothing. A command bar may stamp it pod-wide
 *      (`CELL_BRIDGE_POD_LENS_OPS`), a project's page reads it once
 *      (`CELL_BRIDGE_PROJECT_MERGED_OPS`), and it is refused under a project
 *      filter.
 *
 *      What the command bar keeps: the writes `capture_text` (`text`, up to
 *      the `text!` limit: the words are saved first as typed, and AI organises
 *      them for the person's yes) and `keep_link` (`url`, one http(s) link,
 *      up to the same limit: kept in the Library). Both are governed by the
 *      view's trust (an untrusted view writes nothing) and are not
 *      person-gesture ops. `capture_text` answers `approved` with `data`
 *      `{ result: "structured", sessionId, proposalId, applied }` or
 *      `{ result: "kept_as_typed", why, sourceDocumentId, sessionId, ai }`
 *      (kept as typed is a success), or `proposed` when the organised version
 *      waits; `keep_link` answers `approved` `{ itemId, deduplicated }`. The
 *      host gives each its own wait (`CELL_BRIDGE_WRITE_WAIT_MS`, the other
 *      ops keep the usual), and a write whose wait ran out reads
 *      `CELL_BRIDGE_WRITE_WAIT_OVER`: it is not known whether it was saved.
 *
 *      A bundle that reads `palette.route` or declares either write needs 69:
 *      a pod on 68 refuses the op, so it holds the bundle.
 *  70  `entities.aggregate` counts: `fn: "count"` (`ENTITY_AGGREGATE_FNS`),
 *      how many records match its statuses, filters and dates, each once,
 *      with no `field`. A bundle that asks for a count needs 70; a pod on 69
 *      refuses the fn, so it holds the bundle. From 70 the shape also holds
 *      the aggregate's fns.
 *  71  the ordered members of a record in a frame: the read `relations.members`
 *      (`id` the record, `limit` up to `RELATIONS_MEMBERS_PAGE_MAX`, `offset`:
 *      `relations.members`' own answer, a playlist's songs in the order the
 *      service lists them, one page at a time, any length). Only the members
 *      the viewer may read are returned and counted. A bundle that reads it
 *      needs 71; a pod on 70 refuses it, so it holds the bundle.
 *
 *  72  the command bar sends a line. The read `sendLine.preview` (`targetKind`:
 *      `track`, `entity`, `document` or `session`; `targetId`): who runs that
 *      conversation and the question waiting in it, answered as the pod gives
 *      it (`SendLinePreview`: `name`, `conversationId` (null while nobody has
 *      spoken there), `holder`, `audience`, `question`). It reads on the
 *      viewer's own floor, a target the viewer may not read is not found, it
 *      writes nothing and makes no room, and it is read only by Synap's own
 *      cells (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`). The write `send_line`
 *      (`targetKind`, `targetId`, `text` up to the `text!` limit,
 *      `clientRequestId` one id per send, `answering` the id of the open
 *      question the line answers, absent = beside it) speaks in the person's
 *      name: a person-gesture op (`CELL_BRIDGE_PERSON_WRITE_OPS`), declared
 *      only by a renderer bundle from Synap and sent only from a frame its
 *      host lets act, and the pod still refuses an untrusted view before it
 *      stores anything. It answers `approved` `{ conversationId, messageId,
 *      delivery }` (`SendLineAnswerData`; the line is stored in each
 *      delivery) or `denied` with the pod's sentence, a `code` (`FORBIDDEN`,
 *      `BAD_REQUEST` or `NOT_FOUND`: nothing was stored; a CONFLICT is read as
 *      `BAD_REQUEST`) and `data.reason`, the pod's reason (for example
 *      `SEND_LINE_QUESTION_NOT_OPEN`, `SEND_LINE_ANSWER_ON_CARD`); any other
 *      failure reaches the frame with no code, and it is not known whether the
 *      line was stored. The host's wait for it is 30 s
 *      (`CELL_BRIDGE_WRITE_WAIT_MS`). The command bar's host allows its
 *      frame this one person-gesture op, and only when its installed row
 *      declares it (`cellMaySendPersonOp`): never `act` with it.
 *
 *      A bundle that reads `sendLine.preview` or declares `send_line` needs
 *      72: a pod on 71 refuses the op, so it holds the bundle.
 *
 *  73  a page edited by hand, as slides are: the read `pageLayout.get`
 *      (`documentId`: its sections, columns and blocks, and the revision to
 *      save against, for who may edit it; Synap-only) and the person-gesture
 *      write `save_page` (`documentId`, `baseRevision`, `page`), sent only
 *      for the document the frame was opened on, answered `{ revision }`, or
 *      denied with `data.result: "conflict"` when the page changed since. A
 *      bundle's `defaults.page` names the cell a page opens in. A bundle that
 *      declares `save_page` needs 73: an older pod refuses the op and the
 *      default, so it holds the bundle. And `files.image` takes `large`: a
 *      picture up to 10 MB, for a frame that makes it smaller itself.
 *
 *  74  a list made by hand has members. The read `relations.members` takes
 *      `type`, the link type the page means (a relation slug), read beside the
 *      types found from what a service stamped; without it nothing changes.
 *      Links nobody stamped are listed after the stamped ones, oldest first,
 *      ties by id. An older pod ignores `type` (it reads only the params it
 *      knows), so a page that sends it keeps working there and shows the
 *      stamped members alone; a bundle that needs a hand-made list to show
 *      needs 74.
 *
 *  75  one image of a markdown document: the read `documents.image` (`src`:
 *      the address in the text, `documentId`, `load`: the person asked for
 *      another site's image), answered with the bytes, `external` or `failed`
 *      with why (`document-image.ts`), read only by Synap's own cells. A
 *      bundle that reads it needs 75; a pod before it refuses it, so it holds
 *      the bundle.
 *
 *  76  the command bar makes something new. The writes `create_document`
 *      (`title`, absent = the create door's own "Untitled") and `create_view`
 *      (`type` one of `CREATE_VIEW_FRAME_TYPES`, the views a person can
 *      create, a whiteboard included; `name`, absent = the type's own name;
 *      `profileSlug`, the kind a structured view shows). Each goes to the ONE
 *      door a person's own session calls (`documents.create`,
 *      `views.create`), in the page's space, stamped with the view
 *      (`viewContext`): the pod resolves its trust, and an untrusted view is
 *      refused before anything is stored. Neither is a person-gesture op.
 *      `create_document` answers `approved` `{ documentId }`
 *      (`CreateDocumentAnswerData`); `create_view` answers `approved`
 *      `{ viewId, documentId? }` (`CreateViewAnswerData`; `documentId` for a
 *      whiteboard) or `proposed` when the pod holds it for review; a type or
 *      kind that cannot be made is `denied` with `BAD_REQUEST` before
 *      anything is sent.
 *
 *      A bundle that declares either write needs 76: a pod on 75 refuses the
 *      op, so it holds the bundle.
 *
 *  78  the page and slides editors search the whole pod. `palette.search` with
 *      `lens: "pod"` (`CELL_BRIDGE_EDITOR_POD_LENS_OPS`) is answered on the
 *      viewer's whole floor for a cell that edits by hand (`cellEditsByHand`:
 *      an installed cell of a renderer bundle from Synap that declares
 *      `save_page` or `save_slides`), as it is for the command bar; every
 *      other cell is refused. Each row's `workspaceId` says where it lives,
 *      so the editor can tell a person that something comes from another
 *      space. An older pod answers for the page's space alone (its host drops
 *      the ask), so a bundle needs no new pod for it: it must not say "the
 *      whole pod" to a host under 78 (`hostContract`).
 *
 *  79  a failed READ says why (`error-codes.ts`): `UNAUTHORIZED` (signed
 *      out), `TOO_MANY_REQUESTS` (the host's cap, the door's rate limit) and
 *      `UNREACHABLE` (no pod answered) join `CELL_BRIDGE_ERROR_CODES`. A
 *      write's answer never carries them (`cellBridgeWriteErrorCode`): no
 *      code there still means it is not known whether the change was made. A
 *      bundle needs nothing new: a host under 79 sends no code for these, and
 *      the card then says only that it could not be loaded.
 *
 *  81  a playbook's own page shows what its run made. The read `run.made`
 *      (`id` the run): `{ things: [{ kind, id, title }], total }`, the things
 *      that run made that the viewer may open (`things` holds the first 50,
 *      `total` counts them all), never their content nor the words of the
 *      run's room. It is answered only to the cell that is the page of the
 *      run's playbook at the time of the read, and only for the person who
 *      owns the run. The pod finds the playbook, its page and the owner from
 *      the run itself; any other cell, page, run or person gets one same
 *      "not found". A thing that is only a link to another site is left out.
 *
 *      A bundle that reads `run.made` needs 81: a pod on 79 refuses it, so it
 *      holds the bundle.
 */
export const CELL_BRIDGE_CONTRACT_VERSION = 81;
