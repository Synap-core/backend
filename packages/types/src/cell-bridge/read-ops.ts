import { LONELY_SHAPE_MAX_CHARS } from "../verb-offer/index.js";

/**
 * The READ operations a framed page may ask its host for, and the params each
 * one may carry. The hard ceiling: a host never answers an op outside this
 * table, and never forwards a param outside the op's own list.
 *
 * Ported from the desktop's `VIEW_FRAME_QUERY_OPS` (synap-app
 * `packages/web/src/cell-runtime/ViewFrame.tsx`) and its param whitelist
 * (`INTENT_READS`, browser `cells/createViewFrameHandlers.ts`), plus
 * `documents.get` for a document's content and `flow.of` for a kind's flow.
 * This is the ONE table: both
 * desktop hosts import it instead of keeping their own list.
 *
 * The LENS is never a param: `workspaceId` and `projectId` are in no list, so
 * a page cannot choose which space it reads. The host stamps its own lens
 * after picking (`pickBridgeParams` drops anything else). `trackId` is a
 * param: it only narrows, and the pod floors every read anyway.
 */

/** Op → the frame params it may carry (names as the frame sends them). */
export const CELL_BRIDGE_READ_OPS = {
  "entities.list": [
    "profileSlug",
    "facetSlug",
    "includeDescendants",
    "limit",
    "offset",
  ],
  // HOW MANY things `entities.list` would page through for the same params,
  // with no row read (frame contract 29): the count door (`entities.count`,
  // Hub `GET /entities/counts`). A stat card or a badge counts through it,
  // never by the length of a capped list (a card counted 100 of 440 tasks,
  // ranked report 1eb818d9 #13). `createdAfter` is an ISO instant;
  // `statuses` and `statusCategories` narrow to those lifecycle keys or
  // categories (list params), what a completion card divides by the total.
  "entities.count": [
    "profileSlug",
    "facetSlug",
    "includeDescendants",
    "createdAfter",
    "statuses",
    "statusCategories",
  ],
  // ONE NUMBER over a kind's records (frame contract 65): the count door's
  // WHERE (`entities.aggregate`, beside `entities.count`), one SQL aggregate
  // (`fn`: `ENTITY_AGGREGATE_FNS`) of a number `field` the kind declares,
  // only values stored as numbers counted. `dateField` (a date field of the
  // kind; left out: when the record was made) is what `windowDays` and
  // `latest` read. `trackId` reads the goal's project across every space the
  // reader may read. The answer: `{ value, counted, skipped }`, `skipped`
  // the records it reads that hold no number (or, where the date is read, no
  // date). `fn: "count"` reads no field: how many records match, each once.
  "entities.aggregate": [
    "profileSlug",
    "field",
    "fn",
    "statuses",
    "dateField",
    "windowDays",
    "trackId",
  ],
  // `ids` (frame contract 30): several records in ONE read, answered per id
  // (`CellBridgeBatchAnswer`): a whiteboard of 69 cards asked 69 reads.
  "entities.get": ["id", "ids"],
  "views.list": ["type", "profileSlug", "limit", "offset"],
  "profiles.list": ["creatableOnly"],
  "lifecycle.board": [
    "profileSlug",
    "trackId",
    "windowDays",
    "firstN",
    "column",
    "cursor",
    "limit",
    "workedBy",
    // Frame contract 55: the host's search, ANDed onto the board's own
    // conditions once (narrows, never replaces).
    "search",
  ],
  // A kind's or role's FLOW (`flow.of`, `services/lifecycle/flow-read.ts`):
  // its states in declared order, the playbook stage that owns each, the
  // things in each. What a board drawn from a playbook reads. Bounded like
  // the board: `firstN` cards per state (at most 50), `windowDays` of done
  // and lost; `properties` also carries each card's properties.
  // `profileSlugs` (frame contract 8): several kinds in ONE read, answered
  // per kind (`CellBridgeBatchAnswer`), instead of one read per kind.
  "flow.of": [
    "profileSlug",
    "profileSlugs",
    "trackId",
    "windowDays",
    "firstN",
    "properties",
  ],
  "lifecycle.throughput": ["profileSlug", "trackId", "bucket", "count"],
  "attention.needsYou": ["profileSlug", "profileSlugs", "trackId", "limit"],
  "attention.count": ["profileSlug", "trackId"],
  "sessions.list": ["profileSlug", "entityId", "status", "kind", "limit"],
  "lifecycle.home": [],
  "lifecycle.moving": ["limit"],
  "documents.get": ["documentId", "format"],
  // The comment threads of THE document the frame is drawn for (frame
  // contract 68, `document-threads.ts`): the viewer's own `comments.list`,
  // LEAN (`documentThreadsAnswer`): each thread's place, author, text,
  // replies and the question it asks. The document is the surface's (an html
  // page's own id, or the one the host draws a cell for), never a param: a
  // frame does not read another object's comments. `state`: `open` (the
  // default) or `resolved`.
  "comments.threads": ["state"],
  // A lens page, WHOLE (`signals.list({ lens: "page" })`, the read every lens
  // host makes): a space package's overview. The page may only bound
  // Happened (`since`, an ISO instant); the host stamps the space and project.
  "lens.page": ["since"],
  // One object by id, read by the procedure its own page reads:
  // `focusSessions.getLean`, `playbooks.process`, `playbooks.scorecard`,
  // `projects.get` with its pillars (`projectPillarsAnswer`).
  // `playbookIds` (frame contract 8): several processes in one read.
  // `sessions.get` also carries the process its run follows (frame contract
  // 43, `sessionGetAnswer`): the lean read alone names no step.
  "sessions.get": ["id"],
  // ONE question of a session (frame contract 23): the stored slot with its
  // answer, the asker and the viewer's role, read on the viewer's own floor
  // (`focusSessions.askSlot`, lean through `askSlotAnswer`), the read the
  // shared `askEmbedRead` draws an ask card from. `slot` is the slot's key or
  // label, as a `:::synap-ask` directive names it. A session or a slot the
  // viewer cannot read is an error, never an empty answer.
  "sessions.ask": ["id", "slot"],
  // The questions waiting on the viewer (frame contract 63,
  // `session-open-asks.ts`): the owed slots of the sessions they own that
  // carry an ask (`focusSessions.owed`, drafts left out), oldest first, LEAN
  // (`sessionOpenAsksAnswer`): each row names its session and slot, and a
  // list cell draws it with `sessions.ask`. `limit`: at most
  // `SESSION_OPEN_ASKS_MAX_LIMIT` rows. On a project, read once over it.
  "sessions.openAsks": ["limit"],
  // One REQUEST (frame contract 36, `proposals/card.ts`): the read a
  // proposal card draws from, the viewer's own `proposals.get` (its
  // visibility floor and review verdict) projected lean by the pod to a
  // `ProposalCardAnswer`, never the request's payload. A request the viewer
  // may not see is NOT_FOUND, whether it exists or not.
  "proposals.get": ["id"],
  "playbook.process": ["playbookId", "playbookIds"],
  "playbook.scorecard": ["playbookId"],
  // `id`, not `projectId`: naming one project is not a lens; the pod floors it.
  "project.pillars": ["id"],
  // What a view adapter reads to draw (renderer bundles, decision c91d26dc):
  // a view's definition and its rows (`views.get`, `views.execute`, the
  // stored query, narrowed and never replaced (frame contract 55: `search`
  // and `statuses` are ANDed onto the view's own stored filters, inside the
  // same access scope, so they can only remove rows, never add one; the
  // stored filters themselves are never sent or overridden by a frame); one
  // PAGE of it with `limit` and
  // `offset`, so a frame reads past the first 100 rows), a kind (`profiles.get`, by
  // slug or id), its fields (`propertyDefs.list`: with a profileId the host
  // asks `profileIds: [profileId]`, without one every field of its own
  // space) and its declared
  // lifecycle (`lifecycle.get`, in the host's space). A frame's
  // `views.execute` answers the rows without `relations` (frame contract 29:
  // the key is absent, not read); a page that needs links reads `graph.of`.
  "views.get": ["id"],
  "views.execute": ["id", "limit", "offset", "search", "statuses"],
  // `fill`: how many of the kind's things carry each field, the tiebreaker a
  // table's derived columns read (`useDerivedKindColumns`); opt-in, a boolean.
  "profiles.get": ["identifier", "fill"],
  "propertyDefs.list": ["profileId"],
  "lifecycle.get": ["profileSlug"],
  // An entity's graph neighbours — semantic relations + structural property links
  // (the same data `relations.getConnections` returns, without channels/sessions).
  // Params: id (entity uuid), direction (source|target|both), type (relation type filter),
  // limit, offset. The host stamps its workspace lens.
  // `ids` (frame contract 30): several entities' neighbours in one read.
  "graph.of": ["id", "ids", "direction", "type", "limit", "offset"],
  // What a space RUNS, for a page that draws its machinery (the live
  // machinery page, decision d2389fad): its automations with their run
  // counts (`automations.list`, answered through `automationsListAnswer`:
  // no flow definition, no trigger settings beyond the event or schedule),
  // one automation's recent runs (`automations.listRuns`, through
  // `automationRunsAnswer`: no payload, no snapshot), the playbooks usable in
  // the space (`playbooks.listAllPage` narrowed to it, through
  // `playbooksListAnswer`), and the surfaces one object carries
  // (`surfaces.forObject`, through `surfacesOfAnswer`: no address).
  "automations.list": ["status", "limit", "offset"],
  // `automationIds` (frame contract 30): several automations' last runs in
  // one read; a space map asked one read per failing automation.
  "automations.runs": ["automationId", "automationIds", "limit"],
  // `params: true` (frame contract 22): each playbook also carries its
  // declared params (what a run asks), for a bar's quick-run form.
  "playbooks.list": ["status", "limit", "cursor", "params"],
  "surfaces.of": ["kind", "id"],
  // What a space CONNECTS to, for the outside layer of a space map (plan
  // d6587451): its declared data sources (the spaces it reads a domain
  // from, `settings.defaultSources` / `sourceRoles`), the projects that run
  // through it, and its outbound webhooks without their address
  // (`connectionsListAnswer`); and the capabilities usable in it, the
  // integrations with their connected state and the standalone skills
  // (`capabilities.registry.sections`, through `capabilitiesListAnswer`).
  "connections.list": [],
  "capabilities.list": ["limit"],
  // ONE object of the machinery, by its id (wave eb60e1fd): what a cell that
  // draws a single playbook, automation, run or capability reads. By id,
  // whatever the lens, floored to the viewer like `sessions.get`; each through
  // its own allowlist (`playbookGetAnswer`, `automationGetAnswer`,
  // `automationRunAnswer`, `capabilityGetAnswer`). A playbook's RUN is a
  // session: it reads through `sessions.get`.
  "playbooks.get": ["id"],
  "automations.get": ["id"],
  "automations.run": ["id"],
  "capabilities.get": ["id"],
  // A space's HEALTH (frame contract 10): the space design rules as findings,
  // the one judgement `synap_diagnose` (workspace mode) and orient read
  // (`readSpaceHealth`, `services/space-contract`). A map draws the server's
  // findings instead of judging the space a second way. Lean
  // (`spaceHealthAnswer`); a failed read is an error, never "no issues".
  "space.health": [],
  // What the pod FORECASTS (frame contract 14): each measured trend the pod
  // fits (today its disks: used space, growth a day, days until full), with
  // the history the fit read. The ONE forecast the pod-health tick alerts on
  // (`diskForecast`, `services/pod-health`) and the owner's disk card quotes:
  // a cell draws it, never fits a second one. Pod-wide (no space); a pod
  // admin's read only. Lean (`podForecastsAnswer`); a failed read is an
  // error, never "nothing to forecast".
  "pod.forecasts": [],
  // The pod's HEALTH by section (frame contract 28, pod health W3): with no
  // `section`, the index (each section's key and name, no metric read); with
  // `section`, that section as `synap_diagnose type:<section>` and the verb
  // `pod_health.read_section` read it (`readHealthSection`, the ONE read):
  // its mark, reason, how many metrics were measured, its 14-day mark strip
  // and its metrics. A cell reads each section on its own, so a slow one
  // never holds the others. Pod-wide (no space); a pod admin's read only; a
  // key the grant fences gets `withheld`. Lean (`podHealthAnswer`); a failed
  // read is an error, never "all good".
  "pod.health": ["section"],
  // The pod's MAPS (frame contract 17, graph consolidation step 7): lean
  // networks a graph cell draws (`graph-maps.ts`). `kinds.map`: the kinds and
  // roles the viewer reads, the relations declared between kinds and the
  // kinds each role applies to, with a count per kind. `data.map`: the
  // System Map's bounded entity graph (`graph.getSystemMapEntityGraph`),
  // narrowed to one `kind` when asked, one page of at most 250 things.
  // `engine.map`: the playbooks, automations and tools, an automation linked
  // to each playbook it runs and a playbook to each tool it is granted. In
  // the host's space when it names one, else the viewer's whole floor;
  // `engine.map` on a project: one map of its spaces
  // (`CELL_BRIDGE_PROJECT_MERGED_OPS`).
  "kinds.map": [],
  // `space` (frame contract 40): narrows a pod-wide frame's read to ONE space
  // the caller reads (`CELL_BRIDGE_SPACE_NARROW_OPS`), never another lens.
  "data.map": ["kind", "limit", "offset", "space"],
  "engine.map": [],
  // What the pod holds, BY KIND (frame contract 19): each kind's count and
  // how the things of two kinds link, with how many links
  // (`graph.getSystemMapOverview`, folded by `dataKindsAnswer`). In the
  // host's space when it names one, else the viewer's whole floor; on a
  // project, what is filed in it (`CELL_BRIDGE_PROJECT_MERGED_OPS`).
  "data.kinds": ["space"],
  // What the pod holds BY SPACE (frame contract 40, the Data map's bubbles,
  // founder 17 Dec 2026): every space the caller reads (the empty ones too)
  // with its kinds and their counts, and how many links join the things of
  // two spaces (`graph-maps.ts`, `dataSpacesAnswer`). In the host's space
  // when it names one (that space alone), else the caller's whole floor (a
  // key granted some spaces: those, no pod-wide things); on a project, what
  // is filed in it in the project's spaces the caller reads, read once
  // (`CELL_BRIDGE_PROJECT_MERGED_OPS`).
  "data.spaces": [],
  // The WHOLE GRAPH (frame contract 20, decision 2329f2e0): every thing the
  // viewer reads in the lens as a columnar skeleton (id, kind, title cut
  // short) and the relations between two of them (`graph-skeleton.ts`), up
  // to `GRAPH_SKELETON_MAX_NODES`, cut and said above it. `version`: the
  // digest the host holds; unchanged, the pod answers `{ unchanged: true }`
  // instead of the data. In the host's space when it names one, else the
  // viewer's whole floor; on a project, what is filed in it, read once
  // (`CELL_BRIDGE_PROJECT_MERGED_OPS`); under a project filter, what the
  // space holds of the project.
  "graph.skeleton": ["version"],
  // The WORK GRAPH (frame contract 21): the goals, the sessions and
  // the links between them, folded for a map (`work-graph.ts`,
  // `workGraphFrameAnswer`) from the pod's one work graph read
  // (`focusSessions.graph`): each goal with the goal it sits under, each
  // session with its goal and parent, the `serves`, `blocked_by` and
  // `spawned_from` edges between two of them, each part's read state and what
  // the window left out. In the host's space when it names one, else the
  // viewer's whole floor; on a project, the project's sessions and every goal
  // of it, read once (`CELL_BRIDGE_PROJECT_MERGED_OPS`). `trackId` narrows it
  // to one goal's sessions, settled ones of any age.
  "work.graph": ["trackId"],
  // What the COMMAND BAR reads (frame contract 22, `command-bar.ts`): a bar
  // drawn by a renderer cell asks the doors the console's own bar and the
  // desktop's palette already ask, never a second search.
  // `find.things`: THE find door (`knowledge.find`, `findForCaller`): the
  // runnable verbs, intents, playbooks, spaces, libraries and every object
  // that opens, by its words, each row with its door. `catalogs` narrows it
  // (a list of the door's own catalogs; an unknown name is dropped).
  // `search.records`: the records by their words (`typesense.search`, the
  // index the palette's instant hits read), lean (`searchRecordsAnswer`).
  // `entities.recent`: the things last changed on the viewer's floor in the
  // lens (`entities.list` by `updatedAt`, newest first), lean
  // (`entitiesRecentAnswer`). `commands.list`: the actions runnable here
  // (`projectRunnableActions` over the registry, the projection Hub
  // `GET /capabilities/actions` and MCP answer), lean
  // (`commandsListAnswer`). A playbook's params ride `playbooks.list` with
  // `params: true`. Frame contract 39 (the palette brain, wave 6f5b924c):
  // `search.records` narrows the views it reads by their type (`viewTypes`,
  // a list of view types, as `entityTypes` narrows the entities).
  "find.things": ["query", "catalogs", "limit"],
  "search.records": [
    "query",
    "collections",
    "entityTypes",
    "viewTypes",
    "limit",
    "prefix",
  ],
  "entities.recent": ["profileSlug", "limit"],
  "commands.list": ["limit"],
  // What the pod UNDERSTANDS of some words (frame contract 39): the query
  // understanding `knowledge.search` answers with `parseOnly` (the kinds the
  // words name, how sure it is, and the words left once the kind words are
  // taken out), no retrieval, lean (`queryUnderstandAnswer`). The bar routes
  // "people at acme" to the people with it; it never parses words itself.
  "query.understand": ["query"],
  // THE palette door (frame contract 51, search plan f3ddf5ae): one read per
  // keystroke. The index and the database finds run together on the viewer's
  // floor; each row has one 0..1 score and its kind; `kinds` / `viewTypes`
  // (list params) narrow it, and when they are absent the pod reads them out
  // of the words (`parseKindWords`). Lean (`paletteSearchAnswer`). The lens is
  // the host's: the page's space, a project, or pod-wide (command bar only).
  "palette.search": ["query", "kinds", "viewTypes", "limit"],
  // WHERE a typed line could be sent (frame contract 69): at most three of
  // the viewer's live work sessions that line fits, each with a reason a
  // person can read (`PaletteRouteAnswer`). `anchorKind` / `anchorId` name
  // what the page shows (its anchor), so a session about it or linked to it
  // is offered. It only suggests: nothing is sent. The line may run to
  // `PALETTE_ROUTE_QUERY_MAX_CHARS` (a sentence, not a search word); the lens
  // is the host's, as `palette.search`'s.
  "palette.route": ["query", "anchorKind", "anchorId"],
  // The acts of the viewer's OWN tools that fit what was typed (frame
  // contract 82, design 0d156604): at most three rows (`PaletteActsAnswer`),
  // only when the text is one link, site or email address. Its own read, so a
  // slow or failed tool lookup never delays or empties `palette.search`; a
  // failed read throws. NOTHING is run or sent, and `text` is not logged. The
  // lens is the host's. Synap-only: which tools a person installed is theirs.
  "palette.acts": ["text"],
  // WHO RUNS the conversation a line would go to, and whether a question waits
  // in it (frame contract 72, `SendLinePreview`): the viewer's own
  // `sendLine.preview`, answered as the pod gives it. The target is the frame's
  // to name (`targetKind`: one of `SEND_LINE_TARGET_KINDS`; `targetId`: its id,
  // checked as an id by the door), and the pod reads it on the VIEWER'S floor:
  // a target the viewer may not read is NOT_FOUND, never "nobody there". It
  // writes nothing and makes no room. Synap-only (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`):
  // who is in charge of a conversation is the person's, never a third-party
  // cell's.
  "sendLine.preview": ["targetKind", "targetId"],
  // The person's AI commands (frame contract 39): `intelligence.listCommands`
  // (the commands the viewer may see in the lens, newest first), lean
  // (`intelligenceCommandsAnswer`: each its id, title, a short preview and
  // the inputs it asks for, never its whole prompt or its permissions). A
  // bar runs one with the write `run_command`.
  "intelligence.commands": ["limit"],
  // ONE ANSWER from the pod (frame contract 24): the recall door
  // (`knowledge.answer`, what `synap_ask` answers), brief, with the sources it
  // drew from (`askAnswerAnswer`). It runs a model: a bar asks it when the
  // person asks, never per keystroke. No stream: one answer, the frame draws
  // its pending state while it waits.
  "ask.answer": ["query", "limit"],
  // The links LEAVING some things (frame contract 32): a graph view's frame
  // asks the relations among its rows, one bounded read per list of up to
  // `CELL_BRIDGE_BATCH_MAX` things (`sourceIds`, a list param answered as ONE
  // page of edges, not per key), never one read per row. The relations floor
  // of `relations.list` narrowed by `sourceIds`, folded by
  // `relationsFromAnswer`: id, both ends and the relation type, nothing else.
  // At most `RELATIONS_FROM_PAGE_MAX` edges a page (`limit`, `offset`); the
  // answer's `hasMore` says when a page was full. The host's space lens.
  "relations.from": ["sourceIds", "type", "limit", "offset"],
  // The relation types a link may carry (frame contract 61): the answer of
  // `relations.listTypes` (the space's definitions and the pod-wide ones),
  // what a frame's board offers when an arrow between two records is saved as
  // a relation. No params. The host's space lens.
  "relations.types": [],
  // The MEMBERS of one record, in the order a service lists them (frame
  // contract 71: a playlist's songs): `relations.members`' answer, one page of
  // at most `RELATIONS_MEMBERS_PAGE_MAX` rows (`limit`, `offset`; each row
  // carries up to three of its own fields), the total counting only what the
  // viewer may read. `id`: the record. The host's space lens. `type` (frame
  // contract 74): the link type the page means, read beside the types found,
  // so a list a person made by hand has members; absent, nothing changes.
  "relations.members": ["id", "type", "limit", "offset"],
  // TIME (frame contract 33, `time-reads.ts`): both windows are `[from, to)`,
  // required, at most their scope's cap wide (`TIME_READ_CAPS`, the founder's
  // ladder), so a read of time is always bounded. `events.window`: what happened, newest first, through the events
  // door's floor (`events.window`, the `events.search` floor: the events
  // visibility rule, a session's events only to who reads the session, the
  // subject named when the viewer reads it), lean (`eventsWindowAnswer`:
  // never a payload), one keyset page at a time (`cursor`, `limit` up to
  // `EVENTS_WINDOW_MAX_LIMIT`). Narrowed by `subjectIds` (an object's events,
  // a list param, one page), `sessionId`, `types` (exact) and `subjectTypes`;
  // intent phases (`*.requested`, `*.validated`) are left out unless `types`
  // names them. The host's space (its rows and the pod-wide ones); refused
  // under a project (events carry no project). `entities.window`: what is
  // dated in the window across kinds (`entities.window`, `readTimeWindow`),
  // lean (`entitiesWindowAnswer`), narrowed by `statusCategories`; in the
  // host's space, under a project filter the project inside it, on a
  // project read once (`CELL_BRIDGE_PROJECT_MERGED_OPS`).
  "events.window": [
    "from",
    "to",
    "subjectIds",
    "sessionId",
    "types",
    "subjectTypes",
    "cursor",
    "limit",
  ],
  "entities.window": ["from", "to", "statusCategories", "timeZone", "limit"],
  // A CHANNEL (frame contract 34, `chat-turn.ts`): the room a page shows,
  // read as its own page reads it, so the app's room (`RoomView`) runs in a
  // frame on its own tRPC hooks. `chat.channel` is `chat.getChannel` (the
  // channel, its linked object and its type, which say whether the person may
  // write; its context items when `includeContext` is true); `chat.messages` is `chat.getMessages`, one
  // keyset page, newest first (`cursor`: the last id of the previous page),
  // at most `CHAT_MESSAGES_FRAME_MAX_LIMIT` a page; `chat.members` is
  // `chat.listRoomMembers` (who is in the room: the authors' names and kinds).
  // All on the viewer's floor (the channel visibility rule), one object by
  // its id: no lens.
  // Frame contract 37 (`chat-room.ts`, the channel wave): `chat.channel`
  // answers the room's `place` when `includePlace` is true (its space and
  // project, named on the viewer's floor); `chat.mentionables` is
  // `chat.listMentionables` (the composer's `@` and `#`: `query` ranks,
  // `kinds` narrows to some of `CHAT_MENTIONABLE_KINDS`, `limit` at most
  // `CHAT_MENTIONABLES_MAX_LIMIT` a list; with no `channelId`, the command
  // bar's: the people, agents and things of the door's lens, its space, or a
  // project's spaces, `CELL_BRIDGE_PROJECT_MERGED_OPS`); `chat.search` is
  // `chat.searchMessages` in that one channel (`query` required, `limit` at
  // most `CHAT_SEARCH_FRAME_MAX_LIMIT`).
  // Frame contract 50 (`room-doors.ts`): `includeBranches` answers the
  // channel's `branchTree` too, as the app's own room reads it.
  "chat.channel": [
    "channelId",
    "includeContext",
    "includePlace",
    "includeBranches",
  ],
  "chat.messages": ["channelId", "cursor", "limit"],
  "chat.members": ["channelId"],
  "chat.mentionables": ["channelId", "query", "kinds", "limit"],
  "chat.search": ["channelId", "query", "limit"],
  // A SESSION'S ROOM (frame contract 49, `session-room-read.ts`, lane E of
  // the channel wave, founder 16 Dec 2026): `sessions.room` is
  // `focusSessions.room`, the cards the room of a session draws from the
  // session's state (`roomCards`: a plan to approve, the child work, the
  // results, the other proposals), for the session the ONE channel it names
  // belongs to. On the viewer's floor (the channel visibility rule, then the
  // session's), one object by its id: no lens.
  "sessions.room": ["channelId"],
  // THE ROOM'S DOORS (frame contract 50, `room-doors.ts`, lane R1 of the
  // room wave, founder 18 Dec 2026): what the app's one `RoomView` reads
  // beyond contracts 34 and 37, each the procedure its own room reads, as
  // the viewer, one object (a channel, the viewer, a file) by its id: no
  // lens. `chat.reactions` is `chat.getChannelReactions` (`messageIds`, a
  // list param: the reactions on those messages, only of channels the viewer
  // reads); `chat.branches` is `chat.getBranchTree` (`channelId`: the threads
  // started off that room); `chat.pins` is `chat.listPinnedMessages`
  // (`channelId`: the room's pinned messages, oldest first); `chat.proposals` is `proposals.list` narrowed to
  // the requests filed from that ONE channel (`status`: `pending`,
  // `validated` or `all`; `limit` at most `CHAT_PROPOSALS_FRAME_MAX_LIMIT`);
  // `chat.slashables` is the composer's `/` menu in one read
  // (`chatSlashablesAnswer`: the commands, playbooks, skills and tools the
  // viewer may launch, in the host's space); `users.me` is who the viewer
  // is (`usersMeAnswer`: never their email); `files.image` is ONE stored
  // image's bytes (`id`: a file the viewer reads; `fileImageAnswer`), so a
  // frame draws it as a blob and its policy never widens.
  "chat.reactions": ["messageIds"],
  "chat.branches": ["channelId"],
  "chat.pins": ["channelId"],
  "chat.proposals": ["channelId", "status", "limit"],
  "chat.slashables": ["limit"],
  "users.me": [],
  // `large` (frame contract 73): one up to `FILE_IMAGE_FRAME_LARGE_MAX_BYTES`,
  // for a frame that makes it smaller itself.
  "files.image": ["id", "large"],
  // What a session's room made (`focusSessions.outputs`: its deliverables
  // and their outcomes, on the viewer's floor of the session) and who may
  // join a room (`chat.listRoomMemberCandidates`: the room's space members
  // and agents not in it yet), both one object by its id.
  "sessions.outputs": ["id"],
  "chat.memberCandidates": ["channelId"],
  // The command bar AT REST (frame contract 58): the PERSON's own, never the
  // page's space. `attention.needsYouCount`: how much waits on them and the
  // first of it (`CellBridgeNeedsYouCountAnswer`); `resources.recentOpened`:
  // what they OPENED last, not what changed (`user_resource_state`: entities
  // and views; `CellBridgeRecentOpenedAnswer`); `launcher.get`: their pins
  // and apps (`CellBridgeLauncherAnswer`).
  "attention.needsYouCount": [],
  "resources.recentOpened": ["limit", "kinds"],
  "launcher.get": [],
  // What a board places (frame contract 60). `cellInstances.get` is ONE
  // placed cell by its id (`cellInstanceAnswer`: its type, config, name and
  // page), on the viewer's own floor. `page.read` is one read of an HTML
  // page drawn inside a Synap frame: `op` with `params` (a JSON object, always
  // sent) answered AS the page `documentId`, by the frame read door itself:
  // the page's own declaration, space and log, never the outer frame's.
  "cellInstances.get": ["id"],
  "page.read": ["documentId", "op", "params"],
  // A LIVE source of the viewer (frame contract 62; `source-reads.ts`): the
  // list of a service that may only be shown live (`mode: "live"`), or with
  // `parentId` the items of one of its records, and the picture of one listed
  // item. The page names the service (`provider`) and the `kind`, never a
  // connection and never an address. A signed-in PERSON only
  // (`CELL_BRIDGE_PERSON_ONLY_READ_OPS`); nothing of it is kept.
  "source.live": ["provider", "kind", "parentId", "cursor"],
  "source.image": ["provider", "kind", "parentId", "id"],
  // A deck a person edits by hand (frame contract 66; `documents.slides`):
  // `{ state: "ready", deck, revision }`, or why it only reads as a page.
  // Answered to who may EDIT the document alone: it holds the notes its page
  // does not print. `revision` goes back in `save_slides`.
  "slides.get": ["documentId"],
  // The picture of an HTML page (frame contract 67; `page-picture.ts`): what
  // the pod drew of the version the viewer reads now, by the document's id,
  // on the document's own read floor. `theme`: `light` or `dark`, the
  // reader's mode (absent: dark, the console's default).
  "documents.picture": ["documentId", "theme"],
  // A page a person edits by hand (frame contract 73; `documents.pageLayout`):
  // `{ state: "ready", page, revision }`, or why it only reads. Answered to
  // who may EDIT the document alone. `revision` goes back in `save_page`.
  "pageLayout.get": ["documentId"],
  // One image of a markdown document (frame contract 75; `document-image.ts`)
  // by the address its text holds (`src`): the bytes of one the pod stores, on
  // the viewer's own rights; another site's is named and only fetched, by the
  // pod, when the person asks (`load`) and the stored document
  // (`documentId`) holds that address.
  "documents.image": ["src", "documentId", "load"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/**
 * The longest `params` a `page.read` carries (JSON characters): room for a
 * list param of `CELL_BRIDGE_BATCH_MAX` ids. Longer is dropped, and the pod
 * refuses a `page.read` with no `params` (never a read with none).
 */
export const PAGE_READ_PARAMS_MAX_CHARS = 4_000;

/** The longest `cursor` a `source.live` carries: a service writes its own. */
export const SOURCE_LIVE_CURSOR_MAX_CHARS = 2_000;

/** The longest `src` a `documents.image` carries (a signed link is about 600). */
export const DOCUMENT_IMAGE_SRC_MAX_CHARS = 4_000;

/**
 * The longest `query` a `palette.route` carries (frame contract 69): the line
 * a person typed, a sentence that may name a session's work, not a search
 * word. Longer is dropped, as any param over its cap.
 */
export const PALETTE_ROUTE_QUERY_MAX_CHARS = 2_000;

/** `cellInstances.get`' answer: what draws one placed cell, nothing of who made it. */
export interface CellInstanceAnswer {
  id: string;
  cellType: string;
  config: Record<string, unknown>;
  name: string | null;
  /** The HTML page an html cell places, else null. */
  sourceDocumentId: string | null;
}

/** One `cell_instances` row, lean: never its owner, provenance or trust. */
export function cellInstanceAnswer(row: {
  id: string;
  cellType: string;
  config?: Record<string, unknown> | null;
  name?: string | null;
  sourceDocumentId?: string | null;
}): CellInstanceAnswer {
  return {
    id: row.id,
    cellType: row.cellType,
    config: row.config ?? {},
    name: row.name ?? null,
    sourceDocumentId: row.sourceDocumentId ?? null,
  };
}

/** The most messages one `chat.messages` page carries. */
export const CHAT_MESSAGES_FRAME_MAX_LIMIT = 50;

export type CellBridgeReadOp = keyof typeof CELL_BRIDGE_READ_OPS;

/**
 * What `entities.aggregate` makes of the numbers it reads (frame contract
 * 65): their sum, their mean, the least, the most, or the one of the record
 * dated last (`dateField`, else when it was made). `count` reads no number:
 * how many records match (its statuses, filters, and the dates read), each
 * once, so `field` is not needed with it.
 */
export const ENTITY_AGGREGATE_FNS = [
  "sum",
  "avg",
  "min",
  "max",
  "latest",
  "count",
] as const;
export type EntityAggregateFn = (typeof ENTITY_AGGREGATE_FNS)[number];

/** `entities.aggregate`'s answer: `value` is null when nothing was counted. */
export interface EntityAggregateAnswer {
  value: number | null;
  /** The records whose number went into `value`. */
  counted: number;
  /** The records read that hold no number in the field (or no date read). */
  skipped: number;
}

/** Every allowed read op, in table order. */
export const CELL_BRIDGE_READ_OP_NAMES = Object.freeze(
  Object.keys(CELL_BRIDGE_READ_OPS)
) as readonly CellBridgeReadOp[];

/** True only for an op in the table (own keys only: `toString` is not one). */
export function isCellBridgeReadOp(op: unknown): op is CellBridgeReadOp {
  return (
    typeof op === "string" &&
    Object.prototype.hasOwnProperty.call(CELL_BRIDGE_READ_OPS, op)
  );
}

/**
 * Reads only a renderer bundle from Synap may make (`FRAME_ROOM_SOURCE`), the
 * same fence as `chat.send` (founder default of the renderers wave review,
 * 15 Dec 2026, open to override): a conversation is the person's, so a
 * third-party pack, an HTML page or a generated cell never reads every
 * channel the viewer sees. Refused when a bundle from any other source
 * declares one (the install door) and when any surface but a Synap bundle's
 * installed cell, or the person's own draft (a local pack on their own
 * computer), asks (the frame read door). `proposals.get` (frame contract
 * 35) is fenced the same way (default of the proposal-card lane, open to
 * override): what an AI asks to change is review material, read only by
 * Synap's own card, whose Approve and Reject (`act`) are Synap-only too.
 * The room's `chat.mentionables` and `chat.search` (frame contract 37, the
 * channel wave) too: who and what the viewer may name, and what was said,
 * are the person's. So is `sessions.room` (frame contract 49): the plans,
 * child work and results of a session are the person's work, read only by
 * Synap's own room.
 */
export const CELL_BRIDGE_SYNAP_ONLY_READ_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "chat.channel",
    "chat.messages",
    "chat.members",
    // Frame contract 37: the room's `@` / `#` and its search.
    "chat.mentionables",
    "chat.search",
    "proposals.get",
    // Frame contract 49: what a session's room shows of its work.
    "sessions.room",
    // Frame contract 50: the room's doors (`room-doors.ts`). Who the viewer
    // is, what was said and reacted, the requests of a conversation, what
    // the viewer may launch and the files they read are the person's.
    "chat.reactions",
    "chat.branches",
    "chat.pins",
    "chat.proposals",
    "chat.slashables",
    "users.me",
    "files.image",
    "sessions.outputs",
    "chat.memberCandidates",
    // Frame contract 58: what the person opened, pinned and connected is
    // theirs. A third-party pack or a generated cell never reads it.
    "resources.recentOpened",
    "launcher.get",
    // Frame contract 60: a placed cell's config is the space's, and only a
    // frame of ours may ask as a page it draws. A page or a third-party cell
    // that could ask as another page would read past its own declaration.
    "cellInstances.get",
    "page.read",
    // Frame contract 63: the questions waiting on the person are their work,
    // listed only by Synap's own cells (each drawn by the ask card).
    "sessions.openAsks",
    // Frame contract 66: a deck's structure and its notes, for the editor.
    "slides.get",
    // Frame contract 68: what was said about a document is the person's
    // conversation, read only by Synap's own document page.
    "comments.threads",
    // Frame contract 82: which of the person's tools fit what they typed.
    // Only the command bar of ours asks it.
    "palette.acts",
    // Frame contract 72: who runs a conversation, and the question waiting in
    // it, is the person's. Only the command bar of ours asks it, before it
    // sends the person's line there (`send_line`).
    "sendLine.preview",
    // Frame contract 73: a page's structure, for the editor.
    "pageLayout.get",
    // Frame contract 75: any stored image the viewer reads, and a fetch of
    // another site's: never a third-party pack's or a generated cell's.
    "documents.image",
  ]);

/** True only for a read a Synap bundle alone may make. */
export function isCellBridgeSynapOnlyReadOp(op: unknown): boolean {
  return (CELL_BRIDGE_SYNAP_ONLY_READ_OPS as ReadonlySet<unknown>).has(op);
}

/**
 * Reads only a signed-in PERSON makes (frame contract 62): what a service
 * lets the pod SHOW and forbids it to keep or give to an AI. The frame read
 * door refuses an agent, any key (Hub REST included) and a surface that does
 * not declare the read; a published page never carries one
 * (`CELL_BRIDGE_PUBLISHABLE_READ_OPS`); a host keeps no answer of one.
 */
export const CELL_BRIDGE_PERSON_ONLY_READ_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["source.live", "source.image"]);

/** True only for a read a signed-in person alone may make. */
export function isCellBridgePersonOnlyReadOp(op: unknown): boolean {
  return (CELL_BRIDGE_PERSON_ONLY_READ_OPS as ReadonlySet<unknown>).has(op);
}

/**
 * Ops that read ONE space's own page. A host with no space to stamp (a
 * personal or pod-wide page) refuses them: unstamped, the pod would answer
 * for every space, drawn in a frame that claims to be one space's.
 */
export const CELL_BRIDGE_SPACE_READ_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["lens.page", "connections.list", "space.health"]);

/**
 * Ops a cell on a PROJECT reads once per space of the project (the host names
 * the project as its lens, `projectId` beside `workspaceId`): what one space
 * holds, runs or connects to. The pod runs each in every space the project
 * uses that the caller can read (never more: a scoped key stays in its grant)
 * and answers a {@link CellBridgeProjectAnswer}. Every other op reads in the
 * host's `workspaceId` lens, project or not.
 *
 * Not here: `profiles.list` (kinds are pod-wide or a space's own, read once),
 * `lens.page` (one space's page by definition), and the reads of one object
 * by its id (`entities.get`, `views.get`...), which the pod floors as is.
 * `playbook.process` is one of those: it reads the playbook by its id, the
 * caller's whole floor, and each part of it in the space that HOLDS the
 * playbook (never the host's lens), so on a project it already reads a
 * playbook of any space the caller reads, once.
 * `automations.runs` and `surfaces.of` are here because their procedures
 * narrow to the space: a space where the object is not answers nothing for
 * it (left out of `spaces`, never "unavailable").
 */
export const CELL_BRIDGE_PROJECT_SPACE_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "entities.list",
    "views.list",
    "flow.of",
    // What waits on the person, per space (frame contract 8): a kind's
    // needs-you in every space of the project, as its flow is.
    "attention.needsYou",
    "automations.list",
    "automations.runs",
    "playbooks.list",
    "surfaces.of",
    "connections.list",
    "capabilities.list",
    "space.health",
  ]);

/**
 * The pod's maps a project lens answers as ONE map of the op's own shape
 * (decision 573c6a88: a project's Data and Engine), never per space, so a
 * map cell draws a project as it draws a space. `data.kinds`: what is filed
 * in the project, read once over the caller's floor (a thing counted once,
 * a link between two of its spaces kept). `engine.map`: run in every space
 * of the project the caller reads, merged (`mergeEngineMaps`); a space
 * whose read fails fails the read. `graph.skeleton` (frame contract 20): as
 * `data.kinds`, what is filed in the project, read once. `work.graph` (frame
 * contract 21): the project's sessions and goals, read once. `entities.count`
 * (frame contract 29): what is filed in the project over the caller's floor,
 * counted once (a per-space sum would count a pod-wide thing per space).
 *
 * The command bar on a project's page (wave 6f5b924c), in the same shape as
 * on a space's page: `search.records` reads the index once and keeps a
 * record filed in the project and any other hit of one of the project's
 * spaces the caller reads; `find.things` keeps its objects by the same
 * scope (its runnables are what the project's home space runs; founder,
 * 18 Dec 2026: "like when on a space we show only for the space"; on a
 * space's page its objects are that space's); `ask.answer` is one answer
 * from the recall door with its project lens. `chat.mentionables` WITHOUT a
 * channel (the bar has no room) is read the same way, once over the project
 * (the people and agents of its spaces, records filed in it); with a
 * channel the room scopes it, project or not.
 */
export const CELL_BRIDGE_PROJECT_MERGED_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "data.kinds",
    // The Data map's bubbles of a project (frame contract 40): the project's
    // spaces the caller reads, what is filed in the project, read once.
    "data.spaces",
    "entities.count",
    // One number over what is filed in the project (frame contract 65): read
    // once over the caller's floor; a per-space sum, mean or latest would be
    // another number, and count a pod-wide thing once per space.
    "entities.aggregate",
    "engine.map",
    "graph.skeleton",
    "work.graph",
    // What is dated in the project, read once over the caller's floor
    // (frame contract 33).
    "entities.window",
    // The command bar on a project's page (wave 6f5b924c).
    "find.things",
    "search.records",
    "palette.search",
    // The sessions a typed line could go to, on a project's page (contract 69).
    "palette.route",
    "ask.answer",
    // The questions waiting on the viewer in the project's sessions (frame
    // contract 63): read once by the sessions' own project, never per space.
    "sessions.openAsks",
  ]);

/**
 * Ops a host on a PROJECT (its lens, or a project filter) cannot answer: the
 * records they read carry no project, so the pod cannot narrow them, and an
 * answer for the whole floor under a project's heading would be wrong. The
 * door refuses them (400), never answers the unnarrowed set. `events.window`
 * (frame contract 33): events carry a space and a session, not a project; a
 * project's dated things are `entities.window`, an object's events
 * `subjectIds`.
 */
export const CELL_BRIDGE_PROJECT_REFUSED_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["events.window"]);

/**
 * The reads a host may stamp POD-WIDE (frame contract 39, the palette brain:
 * the browser's "Elsewhere in your pod"), on the frame read door's
 * `podWide: true` beside `workspaceId`: the viewer's whole floor instead of
 * the page's space. A frame never picks its lens (founder default): only
 * the HOST of the command bar slot (`COMMAND_BAR_SLOT`) stamps it, and the
 * pod refuses it for any other surface, any other op, a project lens or
 * filter, and a key bound to one space (`FRAME_POD_LENS_REFUSED`). One of
 * them is lent to Synap's page and slides editors too
 * (`CELL_BRIDGE_EDITOR_POD_LENS_OPS`).
 */
export const CELL_BRIDGE_POD_LENS_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>([
    "find.things",
    "search.records",
    "palette.search",
    "palette.route",
    "palette.acts",
  ]);

/**
 * The reads the cells that edit a page or slides by hand
 * (`cellEditsByHand`) may make pod-wide (frame contract 78): the palette
 * search, from which a person places anything of the pod on what they edit.
 * On the viewer's own floor, as the command bar's; each row says its space.
 */
export const CELL_BRIDGE_EDITOR_POD_LENS_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["palette.search"]);

/** True only for a read a command bar's host may stamp pod-wide. */
export function isCellBridgePodLensOp(op: unknown): boolean {
  return (CELL_BRIDGE_POD_LENS_OPS as ReadonlySet<unknown>).has(op);
}

/**
 * How a frame ASKS for the pod-wide lens (frame contract 39): the param
 * `lens: "pod"` on a read of `CELL_BRIDGE_POD_LENS_OPS`. It is no door param
 * (in no op's list, so `pickBridgeParams` never forwards it): the frame host
 * reads it, and only a host of the command bar slot or of an editor
 * (`CellFrameHostOptions.podLens`) turns it into the door's `podWide`; any
 * other host drops it. The frame asks; the host stamps; the pod checks.
 */
export const CELL_BRIDGE_POD_LENS_PARAM = "lens" as const;
export const CELL_BRIDGE_POD_LENS_VALUE = "pod" as const;

/** Whether a frame's read asks for the pod-wide lens (the host may refuse it). */
export function frameAsksPodLens(op: unknown, params: unknown): boolean {
  return (
    isCellBridgePodLensOp(op) &&
    !!params &&
    typeof params === "object" &&
    !Array.isArray(params) &&
    (params as Record<string, unknown>)[CELL_BRIDGE_POD_LENS_PARAM] ===
      CELL_BRIDGE_POD_LENS_VALUE
  );
}

/**
 * The reads a frame may NARROW to one space with the param `space` (frame
 * contract 40, the Data map's bubbles: a space opened in place on the
 * pod-wide map reads its kinds and its records). Only from a pod-wide lens,
 * and only to a space the CALLER reads (the key's binding and grant, then
 * the person's membership): a narrowing, never a widening. The door refuses
 * it with a project lens or filter, and in a host-named space other than
 * the one it names (`FRAME_SPACE_NARROW_REFUSED`); a space the caller cannot
 * read is `FRAME_SPACE_FORBIDDEN`. In the host's own space it changes
 * nothing.
 */
export const CELL_BRIDGE_SPACE_NARROW_OPS: ReadonlySet<CellBridgeReadOp> =
  new Set<CellBridgeReadOp>(["data.kinds", "data.map"]);

/** The param a frame narrows a read of `CELL_BRIDGE_SPACE_NARROW_OPS` with. */
export const CELL_BRIDGE_SPACE_NARROW_PARAM = "space" as const;

/** The most spaces one project read runs in; the rest are counted in `omitted`. */
export const CELL_BRIDGE_PROJECT_MAX_SPACES = 20;

/**
 * How an op answers under the host's PROJECT FILTER (frame contract 18,
 * `projectFilter` beside `workspaceId`; founder, 7 Dec 2026): "this space,
 * only what is filed in this project". Distinct from the project LENS above
 * (`projectId`, which runs an op in every space of a project).
 *
 *   - `filters`: the op's answer is a set of the space's records and the pod
 *     narrows it to the project INSIDE the space (the intersection of the
 *     space and the project, never the project across spaces).
 *   - `unaffected`: not a set of the space's records (one object by its id,
 *     the vocabulary, or what the space runs): the project does not apply and
 *     the answer is the one a read without the filter gives.
 *   - `refused`: a set of records the pod cannot yet prove it narrows to the
 *     intersection: the door answers 400 `FRAME_PROJECT_FILTER_UNSUPPORTED`,
 *     never the whole space dressed as the project's.
 *
 * One entry per op (`Record<CellBridgeReadOp, …>`): a new op does not build
 * until it is classified.
 */
export type CellBridgeProjectFilterMode = "filters" | "unaffected" | "refused";

export const CELL_BRIDGE_PROJECT_FILTER_OPS: Readonly<
  Record<CellBridgeReadOp, CellBridgeProjectFilterMode>
> = {
  "entities.list": "filters",
  // The list's own WHERE, counted (frame contract 29): narrows as it does.
  "entities.count": "filters",
  // The count door's WHERE, aggregated (frame contract 65): narrows as it does.
  "entities.aggregate": "filters",
  // A KIND's board; a ROLE's board reads the project across spaces
  // (`roleVisibilityConditions` drops the space lens), so the door refuses it.
  "lifecycle.board": "filters",
  "entities.get": "unaffected",
  "profiles.list": "unaffected",
  "documents.get": "unaffected",
  // One document's threads, by the surface's document (frame contract 68).
  "comments.threads": "unaffected",
  "sessions.get": "unaffected",
  // One question of one session by its id (frame contract 23).
  "sessions.ask": "unaffected",
  // The questions waiting on the viewer (frame contract 63): the owed read
  // ANDs the space and the session's own project (`sessionScopeConditions`),
  // so it answers their intersection, never the whole space.
  "sessions.openAsks": "filters",
  // One request by its id (frame contract 36).
  "proposals.get": "unaffected",
  "playbook.process": "unaffected",
  "playbook.scorecard": "unaffected",
  "project.pillars": "unaffected",
  "views.get": "unaffected",
  "profiles.get": "unaffected",
  "propertyDefs.list": "unaffected",
  "lifecycle.get": "unaffected",
  "graph.of": "unaffected",
  "automations.list": "unaffected",
  "automations.runs": "unaffected",
  "playbooks.list": "unaffected",
  "surfaces.of": "unaffected",
  "connections.list": "unaffected",
  "capabilities.list": "unaffected",
  "space.health": "unaffected",
  "pod.forecasts": "unaffected",
  "pod.health": "unaffected",
  // One object of the machinery by its id (frame contract 15): not a set of records.
  "playbooks.get": "unaffected",
  "automations.get": "unaffected",
  "automations.run": "unaffected",
  "capabilities.get": "unaffected",
  // Not proven to intersect: `flow.of` also counts the space's open runs per
  // flow, `attention.*` / `sessions.list` / `lifecycle.home|moving` / `lens.page`
  // fold halves some of which follow no project, `views.*` run a stored query.
  "views.list": "refused",
  "views.execute": "refused",
  "flow.of": "refused",
  "lifecycle.throughput": "refused",
  "attention.needsYou": "refused",
  "attention.count": "refused",
  "sessions.list": "refused",
  "lifecycle.home": "refused",
  "lifecycle.moving": "refused",
  "lens.page": "refused",
  // The pod's maps (frame contract 17): counts and neighbours over the whole
  // pod or space, not proven to narrow to a project.
  "kinds.map": "refused",
  "data.map": "refused",
  "engine.map": "refused",
  // What the pod holds by kind (frame contract 19): the same whole-pod or
  // whole-space overview, not proven to narrow to a project.
  "data.kinds": "refused",
  // What the pod holds by space (frame contract 40): a space's own bubble is
  // its `data.kinds`; under a filter it is not proven to narrow.
  "data.spaces": "refused",
  // The whole graph (frame contract 20): the space's things narrowed to the
  // ones filed in the project (the System Map's project narrow, ANDed with
  // the space's floor), the relations kept only between two of them.
  "graph.skeleton": "filters",
  // The work graph (frame contract 21): a project's goals belong to
  // no one space, so "this space, only this project" is not proven to
  // narrow; a project's graph is read through the project lens.
  "work.graph": "refused",
  // The command bar's reads (frame contract 22). The recents are
  // `entities.list` and narrow as it does; the actions runnable here are
  // what the space runs; the two searches answer the whole space, not
  // proven to narrow to a project.
  "entities.recent": "filters",
  "commands.list": "unaffected",
  "find.things": "refused",
  "search.records": "refused",
  "palette.search": "refused",
  // The viewer's live sessions a line could go to: not proven to narrow to a
  // project inside a space, so refused like the search (contract 69).
  "palette.route": "refused",
  // Frame contract 82: the same bar, the same answer as its search.
  "palette.acts": "refused",
  // Frame contract 72: ONE object by its id, read on the viewer's floor like
  // `sessions.get`: the id names the target, so a project filter narrows nothing.
  "sendLine.preview": "unaffected",
  // Frame contract 39: what the words name is the vocabulary's, not a set of
  // records; the AI commands are what the space runs.
  "query.understand": "unaffected",
  "intelligence.commands": "unaffected",
  // One answer over the whole space's recall (frame contract 24).
  "ask.answer": "refused",
  // The links leaving things the frame names by id (frame contract 32): not
  // a set of the space's records, like `graph.of`.
  "relations.from": "unaffected",
  // Frame contract 61: the vocabulary of links, not a set of records.
  "relations.types": "unaffected",
  // Frame contract 71: one record's members, not a set of the space's records.
  "relations.members": "unaffected",
  // Frame contract 33: events carry no project (`CELL_BRIDGE_PROJECT_REFUSED_OPS`);
  // what is dated narrows to the project inside the space, as the list does.
  "events.window": "refused",
  "entities.window": "filters",
  // One channel by its id, and its messages (frame contract 34).
  "chat.channel": "unaffected",
  "chat.messages": "unaffected",
  "chat.members": "unaffected",
  // The room's `@` / `#` and its search (frame contract 37): scoped by the
  // ONE channel they name (its space, pod-wide when it has none), never by
  // the frame's lens. With no channel (the command bar), `@` / `#` read the
  // space; the project filter does not narrow them.
  "chat.mentionables": "unaffected",
  "chat.search": "unaffected",
  // A session's room cards (frame contract 49): the session of the ONE
  // channel it names, never the frame's lens.
  "sessions.room": "unaffected",
  // The room's doors (frame contract 50): scoped by the ONE channel,
  // message, file or viewer they name, never the frame's lens.
  // `chat.slashables` reads in the host's space; a project filter does not
  // narrow what the person may launch.
  "chat.reactions": "unaffected",
  "chat.branches": "unaffected",
  "chat.pins": "unaffected",
  "chat.proposals": "unaffected",
  "chat.slashables": "unaffected",
  "users.me": "unaffected",
  "files.image": "unaffected",
  "sessions.outputs": "unaffected",
  "chat.memberCandidates": "unaffected",
  // The person's own (frame contract 58): never a set of the page's records.
  "attention.needsYouCount": "unaffected",
  "resources.recentOpened": "unaffected",
  "launcher.get": "unaffected",
  // One placed cell by its id; a page reads in its own space (frame contract
  // 60): neither is a set of the space's records.
  "cellInstances.get": "unaffected",
  "page.read": "unaffected",
  // The viewer's own service, live (frame contract 62): no pod record.
  "source.live": "unaffected",
  "source.image": "unaffected",
  // One deck by its document's id.
  "slides.get": "unaffected",
  // One document by its id (frame contract 67), like `documents.get`.
  "documents.picture": "unaffected",
  "pageLayout.get": "unaffected",
  // One image by its address (frame contract 75), like `files.image`.
  "documents.image": "unaffected",
};

/** The most records one `resources.recentOpened` answers, and its default. */
export const RECENT_OPENED_MAX = 8;
export const RECENT_OPENED_DEFAULT = 5;
/** The kinds whose opens the pod records today (`resourceState.open`). */
export const RECENT_OPENED_KINDS = ["entity", "view"] as const;
/** The most apps one `launcher.get` answers. */
export const LAUNCHER_APPS_MAX = 30;

/** `attention.needsYouCount`: the badge's own number and its first row. */
export interface CellBridgeNeedsYouCountAnswer {
  count: number;
  top?: { id: string; kind: string; title: string };
  /** `count` is a floor: a part of the read hit its scan cap. */
  truncated?: true;
  /** Parts this key's grant does not let it read: `count` leaves them out. */
  withheld?: string[];
}

export interface CellBridgeRecentOpenedItem {
  kind: (typeof RECENT_OPENED_KINDS)[number];
  id: string;
  title: string;
  /** An entity's kind slug. */
  profileSlug?: string;
  lastOpenedAt: string;
}

export interface CellBridgeRecentOpenedAnswer {
  items: CellBridgeRecentOpenedItem[];
}

export interface CellBridgeLauncherPin {
  /** A kind's surface (`id` = its slug), a saved view of it, or a document. */
  kind: "kind" | "view" | "document";
  id: string;
  title: string;
}

export interface CellBridgeLauncherApp {
  kind: "app" | "website";
  /** An app's public id, or a website's entity id. */
  id: string;
  title: string;
  url: string;
}

export interface CellBridgeLauncherAnswer {
  /** In the person's own rail order. */
  pins: CellBridgeLauncherPin[];
  apps: CellBridgeLauncherApp[];
  /** `apps` is not all of them. */
  truncated?: true;
}

/**
 * One space's part of a project read: the op's own one-space answer, or the
 * reason that space could not be read. A failed space is said, never folded
 * into an empty answer. `name` is the space's name (frame contract 8), read
 * once per project read on the viewer's floor; null when it could not be
 * named.
 */
export type CellBridgeProjectSpaceAnswer =
  | { workspaceId: string; name: string | null; status: "ok"; answer: unknown }
  | {
      workspaceId: string;
      name: string | null;
      status: "unavailable";
      error: string;
    };

/**
 * The answer to a {@link CELL_BRIDGE_PROJECT_SPACE_OPS} op read on a project:
 * one entry per space the caller can read, in the project's order (its home
 * space first, then the spaces it uses, oldest first). A space the caller
 * cannot read is not listed. `omitted` counts readable spaces past
 * {@link CELL_BRIDGE_PROJECT_MAX_SPACES}, not read.
 */
export interface CellBridgeProjectAnswer {
  projectId: string;
  spaces: CellBridgeProjectSpaceAnswer[];
  omitted: number;
}

/** Why a host refuses `op` under this lens, or null when it may answer. */
export function cellBridgeReadRefusal(
  op: CellBridgeReadOp,
  lens: { workspaceId: string | null }
): string | null {
  if (!CELL_BRIDGE_SPACE_READ_OPS.has(op) || lens.workspaceId) return null;
  return `"${op}" reads one space, and this page is not in a space`;
}

/**
 * The `project.pillars` answer: the three pillar fields of a `projects.get`
 * read made with `include: ["pillars"]` (`mainGoal`, `pillars`, `rootHealth`;
 * a part that failed is `{ status: "unavailable" }`). An ALLOWLIST: the
 * project row itself is not part of this op. Every host answers through it.
 * An answer without the three fields was not a pillars read: it throws, so the
 * page gets an error, never an empty project.
 */
export function projectPillarsAnswer(answer: unknown): {
  mainGoal: unknown;
  pillars: unknown;
  rootHealth: unknown;
} {
  const read = answer as Record<string, unknown> | null;
  if (
    !read ||
    typeof read !== "object" ||
    !("mainGoal" in read) ||
    !("pillars" in read) ||
    !("rootHealth" in read)
  ) {
    throw new Error("The project's pillars could not be read.");
  }
  return {
    mainGoal: read.mainGoal,
    pillars: read.pillars,
    rootHealth: read.rootHealth,
  };
}

// ── What a space runs: lean answers (the machinery reads) ───────────────────
// Each is an ALLOWLIST over the row its procedure returns, like
// `projectPillarsAnswer`: a column added to the table later reaches no frame
// until it is named here. An answer without its list was not that read: it
// throws, so the page gets an error, never an empty space.

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;
const numberOr0 = (v: unknown): number =>
  typeof v === "number" && Number.isFinite(v) ? v : 0;
const isoOrNull = (v: unknown): string | null =>
  v instanceof Date
    ? v.toISOString()
    : typeof v === "string" && v.length > 0
      ? v
      : null;
function listOf(answer: unknown, key: string, what: string): unknown[] {
  const list = recordOf(answer)[key];
  if (!Array.isArray(list)) throw new Error(`${what} could not be read.`);
  return list;
}

/**
 * When an automation fires, said without its settings: the event pattern of
 * an event trigger, the schedule of a cron trigger, nothing of a webhook's
 * (its configuration can hold the address that calls it) or a manual one.
 * An event rule may keep its pattern on the flow (`flowDefinition.triggerConfig`).
 */
export function automationTriggerSummary(
  triggerType: unknown,
  triggerConfig: unknown,
  flowDefinition: unknown
): { eventPattern?: string; expression?: string; timezone?: string } {
  const config = recordOf(triggerConfig);
  if (triggerType === "event") {
    const pattern =
      textOrNull(config.eventPattern, 200) ??
      textOrNull(
        recordOf(recordOf(flowDefinition).triggerConfig).eventPattern,
        200
      );
    return pattern ? { eventPattern: pattern } : {};
  }
  if (triggerType === "cron") {
    const expression = textOrNull(config.expression, 100);
    const timezone = textOrNull(config.timezone, 64);
    return {
      ...(expression ? { expression } : {}),
      ...(timezone ? { timezone } : {}),
    };
  }
  return {};
}

/** The playbooks an automation starts: its `playbook_run` steps. */
function playbooksRunBy(
  flowDefinition: unknown
): Array<{ playbookId: string | null; playbookName: string | null }> {
  const nodes = recordOf(flowDefinition).nodes;
  if (!Array.isArray(nodes)) return [];
  return nodes
    .map(recordOf)
    .filter((n) => n.type === "playbook_run")
    .map((n) => {
      const data = recordOf(n.data);
      return {
        playbookId: textOrNull(data.playbookId, 64),
        playbookName: textOrNull(data.playbookName, 200),
      };
    });
}

export interface AutomationFrameRow {
  id: string;
  name: string;
  description: string | null;
  status: string | null;
  triggerType: string | null;
  trigger: ReturnType<typeof automationTriggerSummary>;
  /** How many steps its flow has (its trigger is not a step). */
  steps: number;
  runsPlaybooks: Array<{
    playbookId: string | null;
    playbookName: string | null;
  }>;
  runs: { total: number; succeeded: number; failed: number };
  lastRunAt: string | null;
  nextRunAt: string | null;
  errorMessage: string | null;
  workspaceId: string | null;
}

/**
 * The `automations.list` answer: the space's automations, lean. Inside a
 * space, the automations it USES (`reactionUsedIn`, `../automations`) and
 * `hiddenPodLevel`: how many pod-level automations it read and does not use
 * (the pod view lists them). Absent = no space, a pod older than it, or the
 * count cannot be told (the key withholds the space's playbooks).
 * `truncated`: more candidates existed than the read's cap, so the list and
 * the count cover the most recently updated ones; present only when true.
 */
export function automationsListAnswer(answer: unknown): {
  automations: AutomationFrameRow[];
  hiddenPodLevel?: number;
  truncated?: boolean;
} {
  const rows = listOf(answer, "automations", "The space's automations");
  const hidden = recordOf(answer).hiddenPodLevel;
  return {
    ...(typeof hidden === "number" && Number.isFinite(hidden)
      ? { hiddenPodLevel: hidden }
      : {}),
    ...(recordOf(answer).truncated === true ? { truncated: true } : {}),
    automations: rows.map(recordOf).map((a) => {
      const nodes = recordOf(a.flowDefinition).nodes;
      return {
        id: String(a.id),
        name: textOrNull(a.name, 200) ?? "",
        description: textOrNull(a.description, 500),
        status: textOrNull(a.status, 32),
        triggerType: textOrNull(a.triggerType, 32),
        trigger: automationTriggerSummary(
          a.triggerType,
          a.triggerConfig,
          a.flowDefinition
        ),
        steps: Array.isArray(nodes) ? nodes.length : 0,
        runsPlaybooks: playbooksRunBy(a.flowDefinition),
        runs: {
          total: numberOr0(a.runCount),
          succeeded: numberOr0(a.successCount),
          failed: numberOr0(a.failureCount),
        },
        lastRunAt: isoOrNull(a.lastRunAt),
        nextRunAt: isoOrNull(a.nextRunAt),
        errorMessage: textOrNull(a.errorMessage, 280),
        workspaceId: textOrNull(a.workspaceId, 64),
      };
    }),
  };
}

/** The `automations.runs` answer: one automation's recent runs, lean. */
export function automationRunsAnswer(answer: unknown): {
  runs: Array<{
    id: string;
    status: string | null;
    startedAt: string | null;
    completedAt: string | null;
    subjectEntityId: string | null;
    triggeredBy: string | null;
    stopReason: string | null;
    errorMessage: string | null;
    stepsCompleted: number;
    stepsFailed: number;
  }>;
} {
  const rows = listOf(answer, "runs", "The automation's runs");
  return {
    runs: rows.map(recordOf).map((r) => ({
      id: String(r.id),
      status: textOrNull(r.status, 32),
      startedAt: isoOrNull(r.startedAt),
      completedAt: isoOrNull(r.completedAt),
      subjectEntityId: textOrNull(r.subjectEntityId, 64),
      triggeredBy: textOrNull(r.triggeredBy, 64),
      stopReason: textOrNull(r.stopReason, 280),
      errorMessage: textOrNull(r.errorMessage, 280),
      stepsCompleted: numberOr0(r.stepsCompleted),
      stepsFailed: numberOr0(r.stepsFailed),
    })),
  };
}

/** The `playbooks.list` answer: the playbooks usable in the space, lean. */
export function playbooksListAnswer(
  answer: unknown,
  opts: { params?: boolean } = {}
): {
  playbooks: Array<{
    id: string;
    name: string;
    description: string | null;
    status: string | null;
    scope: string | null;
    subjectProfile: string | null;
    executor: string | null;
    /** The automation that runs it as a flow, when it has one. */
    flowAutomationId: string | null;
    stages: number;
    /**
     * The kinds of output it declares it makes (`playbookOutputKinds`); empty
     * when it declares none. Optional: a pod older than this field leaves it
     * out, which means "this pod does not say", never "none".
     */
    outputKinds?: string[];
    workspaceId: string | null;
    updatedAt: string | null;
    /**
     * Its declared params (`playbookParamsAnswer`), only when the read asked
     * `params: true` (frame contract 22); absent otherwise.
     */
    params?: PlaybookParamFrame[];
  }>;
  nextCursor: string | null;
} {
  const rows = listOf(answer, "playbooks", "The space's playbooks");
  const withParams = opts.params === true;
  return {
    playbooks: rows.map(recordOf).map((p) => ({
      id: String(p.id),
      name: textOrNull(p.name, 200) ?? "",
      description: textOrNull(p.description, 500),
      status: textOrNull(p.status, 32),
      scope: textOrNull(p.scope, 32),
      subjectProfile: textOrNull(p.subjectProfile, 120),
      executor: textOrNull(p.executor, 64),
      flowAutomationId: textOrNull(p.flowAutomationId, 64),
      stages: Array.isArray(p.stages) ? p.stages.length : 0,
      outputKinds: playbookOutputKinds(p),
      workspaceId: textOrNull(p.workspaceId, 64),
      updatedAt: isoOrNull(p.updatedAt),
      ...(withParams ? { params: playbookParamsAnswer(p.params) } : {}),
    })),
    nextCursor: textOrNull(recordOf(answer).nextCursor, 500),
  };
}

/** The param types a playbook declares (`PlaybookParamType`, `@synap/playbooks`). */
const PLAYBOOK_PARAM_FRAME_TYPES = new Set([
  "text",
  "number",
  "entity",
  "choice",
  "boolean",
]);

/** One declared param of a playbook, as a run's form asks it. */
export interface PlaybookParamFrame {
  name: string;
  label: string | null;
  /** `text` | `number` | `entity` | `choice` | `boolean`; an unknown type reads as `text`. */
  type: string;
  required: boolean;
  /** A `choice`'s options; empty otherwise. */
  options: string[];
  description: string | null;
}

/** The most params, and options per param, one playbook carries in an answer. */
export const PLAYBOOK_FRAME_MAX_PARAMS = 50;
export const PLAYBOOK_FRAME_MAX_OPTIONS = 50;

/**
 * A playbook's declared params (`playbooks.params`), lean: name, label,
 * type, required, a choice's options and the description, each trimmed. A
 * param without a name is dropped; an unknown type reads as `text`, as both
 * readers of a run's form do (`playbookParamFieldType`).
 */
export function playbookParamsAnswer(params: unknown): PlaybookParamFrame[] {
  if (!Array.isArray(params)) return [];
  return params
    .slice(0, PLAYBOOK_FRAME_MAX_PARAMS)
    .map(recordOf)
    .filter((d) => typeof d.name === "string" && d.name.length > 0)
    .map((d) => ({
      name: String(d.name).slice(0, 120),
      label: textOrNull(d.label, 200),
      type:
        typeof d.type === "string" && PLAYBOOK_PARAM_FRAME_TYPES.has(d.type)
          ? d.type
          : "text",
      required: d.required === true,
      options: Array.isArray(d.options)
        ? d.options
            .filter((o): o is string => typeof o === "string" && o.length > 0)
            .slice(0, PLAYBOOK_FRAME_MAX_OPTIONS)
            .map((o) => o.slice(0, 200))
        : [],
      description: textOrNull(d.description, 280),
    }));
}

// ── The command bar's reads (frame contract 22) ─────────────────────────────

/** The most rows one command bar read answers. */
export const COMMAND_BAR_MAX_ROWS = 50;

/** One record a search found, lean: what a bar draws as a row and opens. */
export interface SearchRecordFrame {
  id: string;
  /** `entities` | `documents` | `views` | `channels`. */
  collection: string;
  title: string;
  /** The record's kind: an entity's kind, a view's type, a document's type. */
  kind: string | null;
  workspaceId: string | null;
  /** The best highlighted passage, plain text, cut short. */
  snippet: string | null;
  /** A Library item opens in the Library (`SearchResult.libraryItem`). */
  libraryItem?: { groupId?: string };
}

/** The collections a record search may read. */
export const SEARCH_RECORDS_COLLECTIONS = [
  "entities",
  "documents",
  "views",
  "channels",
] as const;

function snippetOf(highlights: unknown): string | null {
  if (!Array.isArray(highlights)) return null;
  for (const h of highlights) {
    const r = recordOf(h);
    const text =
      typeof r.snippet === "string"
        ? r.snippet
        : Array.isArray(r.snippets) && typeof r.snippets[0] === "string"
          ? r.snippets[0]
          : null;
    // Typesense marks a match with <mark>; the bar draws plain text.
    if (text) return text.replace(/<\/?mark>/g, "").slice(0, 200);
  }
  return null;
}

/**
 * The `search.records` answer: each hit as a row (id, collection, title,
 * kind, space, a plain snippet), never the indexed document itself. An
 * answer without its `results` was not a search: it throws.
 */
export function searchRecordsAnswer(answer: unknown): {
  hits: SearchRecordFrame[];
  found: number;
} {
  const rows = listOf(answer, "results", "The search");
  return {
    hits: rows
      .slice(0, COMMAND_BAR_MAX_ROWS)
      .map(recordOf)
      .filter((r) => typeof r.id === "string")
      .map((r) => {
        const doc = recordOf(r.document);
        const library = recordOf(r.libraryItem);
        return {
          id: String(r.id),
          collection: textOrNull(r.collection, 32) ?? "",
          title: textOrNull(doc.title, 200) ?? textOrNull(doc.name, 200) ?? "",
          kind:
            textOrNull(doc.entityType, 120) ??
            textOrNull(doc.viewType, 64) ??
            textOrNull(doc.type, 64),
          workspaceId: textOrNull(doc.workspaceId, 64),
          snippet: snippetOf(r.highlights),
          ...(r.libraryItem !== undefined
            ? {
                libraryItem:
                  typeof library.groupId === "string"
                    ? { groupId: library.groupId }
                    : {},
              }
            : {}),
        };
      }),
    found: numberOr0(recordOf(answer).found),
  };
}

/** One thing last changed, lean. */
export interface RecentEntityFrame {
  id: string;
  title: string;
  profileSlug: string | null;
  workspaceId: string | null;
  updatedAt: string | null;
}

/**
 * The `entities.recent` answer: the things of an `entities.list` read in
 * its order (newest change first), each its id, title, kind, space and when
 * it changed; never its properties or preview. An answer without its list
 * was not that read: it throws.
 */
export function entitiesRecentAnswer(answer: unknown): {
  items: RecentEntityFrame[];
} {
  const items = recordOf(answer).items;
  const rows = Array.isArray(items)
    ? items
    : listOf(answer, "entities", "The recent things");
  return {
    items: rows
      .slice(0, COMMAND_BAR_MAX_ROWS)
      .map(recordOf)
      .filter((e) => typeof e.id === "string")
      .map((e) => ({
        id: String(e.id),
        title: textOrNull(e.title, 200) ?? "",
        profileSlug: textOrNull(e.profileSlug, 120) ?? textOrNull(e.type, 120),
        workspaceId: textOrNull(e.workspaceId, 64),
        updatedAt: isoOrNull(e.updatedAt),
      })),
  };
}

/** One action runnable here (`RunnableCapabilityAction`), lean. */
export interface CommandFrame {
  verbId?: string;
  skillId?: string;
  label: string;
  description: string | null;
  tool: string | null;
  /** `auto` runs now; `propose` files a request for review. */
  governance: "auto" | "propose";
  /** `read` | `write` | `action`; absent when the action does not say. */
  kind?: string;
  /** Its vendor-independent intent; absent when it declares none. */
  intent?: string;
  /** Its declared parameter schema, never a made-up form. */
  parameters: Record<string, unknown>;
  /**
   * The page it opens on (frame contract 24), through `synap:surface:open`:
   * its tool's page for a tool verb, its skill's page for a skill. Absent
   * when the pod could not name one.
   */
  opens?: { kind: "tool" | "skill"; id: string };
}

const OPENS_KINDS = new Set(["tool", "skill"]);
/** An action's page, as the door named it (`opens`), checked. */
function opensOf(v: unknown): {
  opens?: { kind: "tool" | "skill"; id: string };
} {
  const o = recordOf(v);
  return typeof o.kind === "string" &&
    OPENS_KINDS.has(o.kind) &&
    typeof o.id === "string" &&
    o.id.length > 0 &&
    o.id.length <= 64
    ? { opens: { kind: o.kind as "tool" | "skill", id: o.id } }
    : {};
}

/** The most actions one `commands.list` answers. */
export const COMMANDS_FRAME_MAX = 200;

/**
 * The `commands.list` answer: the runnable actions (each its ids, label,
 * description, tool, how running it is governed, its kind and intent and its
 * parameter schema), never its connection or execution mode; and the lens it
 * was read in (`podOnly`: no space, so a space's own tools are not there).
 */
export function commandsListAnswer(
  actions: unknown,
  lens: { workspaceId: string | null },
  limit: number = COMMANDS_FRAME_MAX
): {
  actions: CommandFrame[];
  lens: { workspaceId: string | null; podOnly: boolean };
} {
  if (!Array.isArray(actions))
    throw new Error("The actions could not be read.");
  const cap = Math.max(1, Math.min(COMMANDS_FRAME_MAX, Math.floor(limit)));
  return {
    actions: actions
      .slice(0, cap)
      .map(recordOf)
      .filter((a) => typeof a.label === "string")
      .map((a): CommandFrame => {
        const params = recordOf(a.parameters);
        return {
          ...(typeof a.verbId === "string" ? { verbId: a.verbId } : {}),
          ...(typeof a.skillId === "string" ? { skillId: a.skillId } : {}),
          label: textOrNull(a.label, 200) ?? "",
          description: textOrNull(a.description, 500),
          tool: textOrNull(a.tool, 200),
          governance: a.governance === "auto" ? "auto" : "propose",
          ...(typeof a.kind === "string" ? { kind: a.kind } : {}),
          ...(typeof a.intent === "string" ? { intent: a.intent } : {}),
          parameters: params,
          ...opensOf(a.opens),
        };
      }),
    lens: { workspaceId: lens.workspaceId, podOnly: lens.workspaceId === null },
  };
}

// ── The palette brain's reads (frame contract 39) ───────────────────────────

/** What the pod understands of some words (`query.understand`). */
export interface QueryUnderstandingFrame {
  /** The kinds the words name, most likely first (may be empty). */
  profileTypes: string[];
  /** 0..1: how sure the pod is of `profileTypes`. */
  confidence: number;
  /** The words left once the kind words are taken out ("" when none are). */
  cleanedQuery: string;
}

/** The most kinds one understanding names. */
export const QUERY_UNDERSTAND_MAX_TYPES = 10;

/**
 * The `query.understand` answer: the words asked and what the pod
 * understood of them (`knowledge.search` with `parseOnly`): the kinds they
 * name, how sure it is, and the words left. Never its routing, its property
 * hints or its lens. An answer with no `understanding` was not that read: it
 * throws.
 */
export function queryUnderstandAnswer(answer: unknown): {
  query: string;
  understanding: QueryUnderstandingFrame;
} {
  const read = recordOf(answer);
  const u = read.understanding;
  if (!u || typeof u !== "object" || Array.isArray(u)) {
    throw new Error("The understanding could not be read.");
  }
  const understanding = recordOf(u);
  const confidence = numberOr0(understanding.confidence);
  return {
    query: textOrNull(read.query, 2000) ?? "",
    understanding: {
      profileTypes: Array.isArray(understanding.profileTypes)
        ? understanding.profileTypes
            .filter(
              (t): t is string =>
                typeof t === "string" && t.length > 0 && t.length <= 120
            )
            .slice(0, QUERY_UNDERSTAND_MAX_TYPES)
        : [],
      confidence: Math.min(1, Math.max(0, confidence)),
      cleanedQuery:
        typeof understanding.cleanedQuery === "string"
          ? understanding.cleanedQuery.slice(0, 2000)
          : "",
    },
  };
}

/** One input an AI command asks for when it runs (`DerivedInput`), lean. */
export interface IntelligenceCommandInputFrame {
  name: string;
  label: string | null;
  /** `text` | `number` | `entity` | `view` | `choice`; null when it does not say. */
  type: string | null;
  options: string[];
  default: string | null;
}

/** One AI command the viewer may run, lean. */
export interface IntelligenceCommandFrame {
  id: string;
  title: string;
  /** The start of its prompt, as a row's subtitle; never the whole prompt. */
  preview: string | null;
  /** The inputs it asks for; none: it runs as is (`run_command`). */
  inputs: IntelligenceCommandInputFrame[];
  /** `text` | `proposal` | `view`. */
  outputMode: string | null;
  workspaceId: string | null;
  updatedAt: string | null;
}

/** The most commands one `intelligence.commands` answers (its door's own cap). */
export const INTELLIGENCE_COMMANDS_FRAME_MAX = 100;
/** How much of a command's prompt its row previews. */
export const INTELLIGENCE_COMMAND_PREVIEW_CHARS = 80;
const COMMAND_INPUT_TYPES = new Set([
  "text",
  "number",
  "entity",
  "view",
  "choice",
]);

/**
 * The `intelligence.commands` answer: each command its id, title, the start
 * of its prompt, the inputs it asks for, its output mode, its space and when
 * it changed; never its whole prompt, its allowed tools or its permissions.
 * An answer with no `commands` list was not that read: it throws.
 */
export function intelligenceCommandsAnswer(answer: unknown): {
  commands: IntelligenceCommandFrame[];
} {
  return {
    commands: listOf(answer, "commands", "The commands")
      .slice(0, INTELLIGENCE_COMMANDS_FRAME_MAX)
      .map(recordOf)
      .filter((c) => typeof c.id === "string")
      .map((c) => ({
        id: String(c.id),
        title: textOrNull(c.title, 200) ?? "",
        preview: textOrNull(
          c.promptTemplate,
          INTELLIGENCE_COMMAND_PREVIEW_CHARS
        ),
        inputs: (Array.isArray(c.derivedInputs) ? c.derivedInputs : [])
          .slice(0, 50)
          .map(recordOf)
          .filter((i) => typeof i.name === "string" && i.name.length > 0)
          .map((i) => ({
            name: String(i.name).slice(0, 120),
            label: textOrNull(i.label, 200),
            type:
              typeof i.type === "string" && COMMAND_INPUT_TYPES.has(i.type)
                ? i.type
                : null,
            options: Array.isArray(i.options)
              ? i.options
                  .filter((o): o is string => typeof o === "string")
                  .slice(0, 50)
                  .map((o) => o.slice(0, 200))
              : [],
            default: textOrNull(i.default, 500),
          })),
        outputMode: textOrNull(c.outputMode, 32),
        workspaceId: textOrNull(c.workspaceId, 64),
        updatedAt: isoOrNull(c.updatedAt),
      })),
  };
}

/**
 * The kinds of output a playbook declares it makes: the distinct `kind` of
 * each slot of its own `expectedOutputs`, then of each stage's
 * `expectedOutputs` in stage order, first seen first. A slot with no kind
 * names none. A kind is the slot's own word (a record kind such as `post`,
 * or an artifact such as `document`, `pull_request`), unmapped: the reader
 * decides which of them are kinds of its space. At most 30. THE rule: the
 * Home's "made" read (`lifecycle.home`) reads a space's playbooks through it,
 * and so do the space health check `produced-vs-declared`
 * (`services/space-contract/space-health-sources.ts`) and the space-relevance
 * facts (`services/automations/space-relevance.ts`).
 */
export function playbookOutputKinds(p: Record<string, unknown>): string[] {
  const slots = [
    ...(Array.isArray(p.expectedOutputs) ? p.expectedOutputs : []),
    ...(Array.isArray(p.stages) ? p.stages : [])
      .slice(0, MAX_STAGES)
      .flatMap((s) => {
        const outputs = recordOf(s).expectedOutputs;
        return Array.isArray(outputs) ? outputs : [];
      }),
  ];
  const kinds = new Set<string>();
  for (const slot of slots) {
    const kind = textOrNull(recordOf(slot).kind, 64);
    if (kind) kinds.add(kind);
    if (kinds.size >= 30) break;
  }
  return [...kinds];
}

/**
 * The `surfaces.of` answer: the surfaces one object carries, without their
 * address (a page knows no pod URL; it opens an object by kind and id) or the
 * store that answered. A store that could not be read stays listed, and
 * `homeHidden` says a Home is set that the reader cannot open: neither is
 * "nothing there".
 */
export function surfacesOfAnswer(answer: unknown): {
  rows: Array<{
    id: string;
    body: string | null;
    relation: string | null;
    anchor: { kind: string; id: string } | null;
    title: string;
    viewType: string | null;
    cellKey: string | null;
    slot: string | null;
    readOnly: boolean;
  }>;
  unavailable: Array<{ source: string; error: string }>;
  homeHidden?: true;
} {
  const rows = listOf(answer, "rows", "The object's surfaces");
  const unavailable = recordOf(answer).unavailable;
  return {
    rows: rows.map(recordOf).map((s) => {
      const anchor = recordOf(s.anchor);
      return {
        id: String(s.id),
        body: textOrNull(s.body, 32),
        relation: textOrNull(s.relation, 32),
        anchor:
          typeof anchor.kind === "string" && typeof anchor.id === "string"
            ? { kind: anchor.kind, id: anchor.id }
            : null,
        title: textOrNull(s.title, 200) ?? "",
        viewType: textOrNull(s.viewType, 32),
        cellKey: textOrNull(s.cellKey, 200),
        slot: textOrNull(s.slot, 32),
        readOnly: s.readOnly === true,
      };
    }),
    unavailable: Array.isArray(unavailable)
      ? unavailable.map(recordOf).map((u) => ({
          source: textOrNull(u.source, 64) ?? "",
          error: textOrNull(u.error, 280) ?? "",
        }))
      : [],
    ...(recordOf(answer).homeHidden === true
      ? { homeHidden: true as const }
      : {}),
  };
}

// ── One object of the machinery: lean answers (the per-object engine reads) ──
// A cell that draws ONE playbook, automation, run or capability reads these
// (wave eb60e1fd; the flow-map adapters `fromPlaybook`, `fromAutomation`).
// Each is an ALLOWLIST over the row its procedure returns, shaped so the
// adapters read it as they read the procedure's own row: a column added to a
// table later reaches no frame until it is named here.

/** The most steps / edges of a flow one frame read carries (the rest is cut, `flowCut` says so). */
export const AUTOMATION_FRAME_MAX_NODES = 200;
export const AUTOMATION_FRAME_MAX_EDGES = 400;
/** How many recent runs `automations.get` carries (constant: one bounded read). */
export const AUTOMATION_FRAME_RECENT_RUNS = 5;

const MAX_STAGES = 60;

/**
 * Who runs a playbook or one of its steps, as the author declared it: the run's
 * own agent (`self`), Synap AI, a persona, an agent by id, a role on a
 * computer, an engine on a computer. Names and ids only (never a credential);
 * a list is the ordered fallbacks.
 */
export type PlaybookRunnerRefFrame =
  | "self"
  | "synap_ai"
  | { synapAi: { persona?: string } }
  | { agentId: string }
  | { role: string; computer?: string }
  | { engine: string; computer?: string };
export type PlaybookRunnerFrame =
  PlaybookRunnerRefFrame | PlaybookRunnerRefFrame[];

function runnerRefOf(v: unknown): PlaybookRunnerRefFrame | null {
  if (v === "self" || v === "synap_ai") return v;
  const r = recordOf(v);
  const computer = textOrNull(r.computer, 200);
  if ("synapAi" in r) {
    const persona = textOrNull(recordOf(r.synapAi).persona, 120);
    return { synapAi: persona ? { persona } : {} };
  }
  const agentId = textOrNull(r.agentId, 200);
  if (agentId) return { agentId };
  const role = textOrNull(r.role, 120);
  if (role) return { role, ...(computer ? { computer } : {}) };
  const engine = textOrNull(r.engine, 120);
  if (engine) return { engine, ...(computer ? { computer } : {}) };
  return null;
}

function runnerOf(v: unknown): PlaybookRunnerFrame | null {
  if (Array.isArray(v)) {
    const refs = v
      .slice(0, 8)
      .map(runnerRefOf)
      .filter((x): x is PlaybookRunnerRefFrame => x !== null);
    return refs.length > 0 ? refs : null;
  }
  return runnerRefOf(v);
}

/** One declared activator (what starts a playbook), without anything a person typed as data. */
export interface PlaybookActivatorFrame {
  on: string;
  status: string | string[] | null;
  cron: string | null;
  timezone: string | null;
  startsPaused: boolean;
  handToAgentId: string | null;
  min: number | null;
  playbook: string | null;
  outcome: string | null;
  size: string | null;
  mode: string | null;
  maxPendingApprovals: number | null;
  /** Leave out a thing that carries this property. */
  unless: { property: string } | null;
  /** Keep a thing whose property holds one of these status values. */
  only: { property: string; in: string[] } | null;
}

function activatorsOf(subjectProfile: unknown, row: unknown) {
  const list = recordOf(subjectProfile).activators ?? recordOf(row).activators;
  return (Array.isArray(list) ? list : [])
    .slice(0, 12)
    .map(recordOf)
    .filter((a) => typeof a.on === "string")
    .map((a): PlaybookActivatorFrame => {
      const unless = recordOf(a.unless);
      const only = recordOf(a.only);
      return {
        on: String(a.on).slice(0, 32),
        status: Array.isArray(a.status)
          ? a.status
              .filter((x): x is string => typeof x === "string")
              .slice(0, 20)
              .map((x) => x.slice(0, 200))
          : textOrNull(a.status, 200),
        cron: textOrNull(a.cron, 120),
        timezone: textOrNull(a.timezone, 64),
        startsPaused: a.startsPaused === true,
        handToAgentId: textOrNull(a.handToAgentId, 64),
        min: typeof a.min === "number" ? a.min : null,
        playbook: textOrNull(a.playbook, 200),
        outcome: textOrNull(a.outcome, 32),
        size: textOrNull(a.size, 32),
        mode: textOrNull(a.mode, 32),
        maxPendingApprovals:
          typeof a.maxPendingApprovals === "number"
            ? a.maxPendingApprovals
            : null,
        unless: textOrNull(unless.property, 120)
          ? { property: textOrNull(unless.property, 120)! }
          : null,
        only: textOrNull(only.property, 120)
          ? {
              property: textOrNull(only.property, 120)!,
              in: Array.isArray(only.in)
                ? only.in
                    .filter((x): x is string => typeof x === "string")
                    .slice(0, 50)
                    .map((x) => x.slice(0, 200))
                : [],
            }
          : null,
      };
    });
}

/** One step of a playbook, or of the process a run follows, as a frame reads it (`playbookStagesFrame`). */
export type PlaybookStageFrame = {
  key: string;
  name: string;
  goal: string;
  description: string | null;
  category: string | null;
  /** The subject status this step works in, and the one its approved work reaches. */
  subjectStatus: string | null;
  onApproved: string | null;
  /** What the step waits for: a person, a check, or a named proposal. */
  gate: { kind: string; proposalType: string | null } | null;
  runner: PlaybookRunnerFrame | null;
  criteria: Array<{
    key: string;
    label: string | null;
    statement: string;
    check: string | null;
  }>;
  expectedOutputs: Array<{
    key: string | null;
    kind: string;
    label: string;
    owner: "human" | "agent" | null;
  }>;
};

/**
 * A playbook's or a run's stages as a frame reads them (`playbooks.get`,
 * `sessions.get` `process`): each with its gate, runner, criteria and
 * expected outputs, trimmed; never its tools, guidance or prompts. At most
 * `MAX_STAGES`.
 */
export function playbookStagesFrame(stages: unknown): PlaybookStageFrame[] {
  return (Array.isArray(stages) ? stages : [])
    .slice(0, MAX_STAGES)
    .map(recordOf)
    .filter((s) => typeof s.key === "string" || typeof s.name === "string")
    .map((s) => ({
      key: textOrNull(s.key, 120) ?? textOrNull(s.name, 120) ?? "",
      name: textOrNull(s.name, 200) ?? textOrNull(s.key, 200) ?? "",
      goal: textOrNull(s.goal, 1000) ?? "",
      description: textOrNull(s.description, 500),
      category: textOrNull(s.category, 32),
      subjectStatus: textOrNull(s.subjectStatus, 200),
      onApproved: textOrNull(s.onApproved, 200),
      gate: textOrNull(recordOf(s.gate).kind, 32)
        ? {
            kind: textOrNull(recordOf(s.gate).kind, 32)!,
            proposalType: textOrNull(recordOf(s.gate).proposalType, 64),
          }
        : typeof recordOf(s.gate).proposalType === "string"
          ? {
              // an awaited gate: no `kind`, only the proposal it waits for
              kind: "awaits",
              proposalType: textOrNull(recordOf(s.gate).proposalType, 64),
            }
          : null,
      runner: runnerOf(s.runner),
      criteria: (Array.isArray(s.criteria) ? s.criteria : [])
        .slice(0, 30)
        .map(recordOf)
        .filter(
          (c) => typeof c.key === "string" && typeof c.statement === "string"
        )
        .map((c) => ({
          key: String(c.key).slice(0, 120),
          label: textOrNull(c.label, 200),
          statement: String(c.statement).slice(0, 500),
          check:
            typeof c.check === "string"
              ? textOrNull(c.check, 64)
              : textOrNull(recordOf(c.check).kind, 64),
        })),
      expectedOutputs: (Array.isArray(s.expectedOutputs)
        ? s.expectedOutputs
        : []
      )
        .slice(0, 30)
        .map(recordOf)
        .filter((o) => typeof o.label === "string" || typeof o.key === "string")
        .map((o) => ({
          key: textOrNull(o.key, 120),
          kind: textOrNull(o.kind, 64) ?? "output",
          label: textOrNull(o.label, 200) ?? textOrNull(o.key, 200) ?? "",
          owner:
            o.owner === "human"
              ? "human"
              : o.owner === "agent"
                ? "agent"
                : null,
        })),
    }));
}

/**
 * The `playbooks.get` answer: ONE playbook as the flow-map adapter reads a
 * playbook row (`fromPlaybook`): its definition with the stages (criteria and
 * expected outputs, each trimmed), its params (names only), its schedule and
 * the subject kind. Never the goal template, the tool and guidance lists, the
 * runner or the input strategy. An answer without an id and a name was not a
 * playbook read: it throws.
 */
export function playbookGetAnswer(answer: unknown): {
  id: string;
  name: string;
  description: string | null;
  status: string | null;
  scope: string | null;
  executor: string | null;
  version: number | null;
  subjectProfile: string | null;
  flowAutomationId: string | null;
  /** Who runs it, as declared (a step may name its own). */
  runner: PlaybookRunnerFrame | null;
  /** What starts it (`subjectProfile.activators`). */
  activators: PlaybookActivatorFrame[];
  params: Array<{
    name: string;
    required: boolean;
    description: string | null;
  }>;
  schedule: { cron: string; timezone: string | null; on: boolean } | null;
  stages: PlaybookStageFrame[];
  workspaceId: string | null;
  updatedAt: string | null;
} {
  const p = recordOf(answer);
  if (typeof p.id !== "string" || typeof p.name !== "string") {
    throw new Error("The playbook could not be read.");
  }
  const subject = recordOf(p.subjectProfile);
  const schedule = recordOf(p.schedule);
  const params = Array.isArray(p.params) ? p.params : [];
  return {
    id: p.id,
    name: textOrNull(p.name, 200) ?? "",
    description: textOrNull(p.description, 1000),
    status: textOrNull(p.status, 32),
    scope: textOrNull(p.scope, 32),
    executor: textOrNull(p.executor, 64),
    version: typeof p.version === "number" ? p.version : null,
    subjectProfile:
      typeof p.subjectProfile === "string"
        ? textOrNull(p.subjectProfile, 120)
        : (textOrNull(subject.profileSlug, 120) ??
          textOrNull(subject.slug, 120)),
    flowAutomationId: textOrNull(p.flowAutomationId, 64),
    runner: runnerOf(p.runner),
    activators: activatorsOf(p.subjectProfile, p),
    params: params
      .slice(0, 50)
      .map(recordOf)
      .filter((d) => typeof d.name === "string")
      .map((d) => ({
        name: String(d.name).slice(0, 120),
        required: d.required === true,
        description: textOrNull(d.description, 280),
      })),
    schedule:
      typeof schedule.cron === "string"
        ? {
            cron: schedule.cron.slice(0, 100),
            timezone: textOrNull(schedule.timezone, 64),
            on: schedule.on === true,
          }
        : null,
    stages: playbookStagesFrame(p.stages),
    workspaceId: textOrNull(p.workspaceId, 64),
    updatedAt: isoOrNull(p.updatedAt),
  };
}

/** A step's `data` keys a map reads; every other key (prompts, URLs, headers, credentials) stays on the pod. */
const STEP_DATA_TEXT_KEYS = [
  "label",
  "name",
  "triggerType",
  "playbookId",
  "playbookName",
  "automationId",
  "skillId",
  "verbId",
  "capabilityId",
  "profileSlug",
  // The labels the automation registry's summaries read (wave eb60e1fd,
  // lane E): a step's title and its kind, never its configuration.
  "commandTitle",
  "skillTitle",
  "automationName",
  "verbLabel",
  "capabilityName",
  "cellKind",
  "stepType",
  "outputType",
  "eventType",
  "eventPattern",
  "schedule",
  "cronExpression",
  "status",
] as const;

/** A condition's field and operator: structure. Its literal value can carry data and stays on the pod. */
const CONDITION_FIELD_KEYS = ["field", "property", "key", "path"] as const;
const CONDITION_OPERATOR_KEYS = ["operator", "op"] as const;

function conditionRows(
  v: unknown
): Array<{ field: string | null; operator: string | null }> {
  if (!Array.isArray(v)) return [];
  return v
    .slice(0, 20)
    .map(recordOf)
    .map((c) => ({
      field:
        CONDITION_FIELD_KEYS.map((k) => textOrNull(c[k], 120)).find(Boolean) ??
        null,
      operator:
        CONDITION_OPERATOR_KEYS.map((k) => textOrNull(c[k], 32)).find(
          Boolean
        ) ?? null,
    }))
    .filter((c) => c.field !== null || c.operator !== null);
}

function stepData(data: unknown): Record<string, unknown> {
  const d = recordOf(data);
  const out: Record<string, unknown> = {};
  for (const key of STEP_DATA_TEXT_KEYS) {
    const v = textOrNull(d[key], 200);
    if (v) out[key] = v;
  }
  // A wait's duration ("5m", or a number of seconds).
  if (typeof d.duration === "number" && Number.isFinite(d.duration)) {
    out.duration = d.duration;
  } else {
    const duration = textOrNull(d.duration, 64);
    if (duration) out.duration = duration;
  }
  // A condition's rows: the field and the operator, never the value compared
  // with (a literal can be a person's data). A bare expression string is not
  // kept for the same reason.
  const conditions = conditionRows(d.conditions);
  if (conditions.length > 0) out.conditions = conditions;
  // A switch's cases: the handle and its label.
  if (Array.isArray(d.cases)) {
    out.cases = d.cases
      .slice(0, 50)
      .map(recordOf)
      .filter((c) => typeof c.value === "string")
      .map((c) => ({
        value: String(c.value).slice(0, 120),
        label: textOrNull(c.label, 200),
      }));
  }
  // A trigger's event pattern, schedule and the kind it watches (not its
  // other settings: a webhook's can hold the address that calls it).
  const config = recordOf(d.config);
  const slug = textOrNull(recordOf(config.filters).profileSlug, 120);
  const kept: Record<string, unknown> = {};
  const eventPattern = textOrNull(config.eventPattern, 200);
  const expression = textOrNull(config.expression, 100);
  const timezone = textOrNull(config.timezone, 64);
  if (eventPattern) kept.eventPattern = eventPattern;
  if (expression) kept.expression = expression;
  if (timezone) kept.timezone = timezone;
  if (slug) kept.filters = { profileSlug: slug };
  if (Object.keys(kept).length > 0) out.config = kept;
  return out;
}

/** One run of an automation, lean. `nodeStatus`: step id → its status in that run (`fromAutomation`'s `runNodeStatus`). */
export interface AutomationRunFrameRow {
  id: string;
  status: string | null;
  startedAt: string | null;
  completedAt: string | null;
  subjectEntityId: string | null;
  triggeredBy: string | null;
  stopReason: string | null;
  errorMessage: string | null;
  stepsCompleted: number;
  stepsFailed: number;
  nodeStatus: Record<string, string>;
}

function automationRunRow(
  r: Record<string, unknown>,
  nodeStatus: Record<string, string>
): AutomationRunFrameRow {
  return {
    id: String(r.id),
    status: textOrNull(r.status, 32),
    startedAt: isoOrNull(r.startedAt),
    completedAt: isoOrNull(r.completedAt),
    subjectEntityId: textOrNull(r.subjectEntityId, 64),
    triggeredBy: textOrNull(r.triggeredBy, 64),
    stopReason: textOrNull(r.stopReason, 280),
    errorMessage: textOrNull(r.errorMessage, 280),
    stepsCompleted: numberOr0(r.stepsCompleted),
    stepsFailed: numberOr0(r.stepsFailed),
    nodeStatus,
  };
}

/** Step runs `{ nodeId, status }` → step id → status (the first row of a node wins). */
export function nodeStatusOf(steps: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(steps)) return out;
  for (const s of steps
    .slice(0, AUTOMATION_FRAME_MAX_NODES * 2)
    .map(recordOf)) {
    const node = textOrNull(s.nodeId, 120);
    const status = textOrNull(s.status, 32);
    if (node && status && !(node in out)) out[node] = status;
  }
  return out;
}

/**
 * The `automations.get` answer: ONE automation with its flow and its most
 * recent runs. The flow is `fromAutomation`'s input (`flowDefinition`: nodes
 * `{ id, type, data }`, edges `{ id, source, target, sourceHandle, label }`),
 * with each step's `data` cut to the keys a map reads (`stepData`: never a
 * prompt, an address or a header), no positions, and at most
 * `AUTOMATION_FRAME_MAX_NODES` steps (`flowCut` is true when it was cut).
 * `runs` are the last `AUTOMATION_FRAME_RECENT_RUNS`, newest first, each with
 * its per-step status. The trigger is said without its settings
 * (`automationTriggerSummary`). An answer without an id was not an
 * automation read: it throws.
 */
export function automationGetAnswer(
  automation: unknown,
  runs: ReadonlyArray<{ run: unknown; steps: unknown }>
): {
  id: string;
  name: string;
  description: string | null;
  status: string | null;
  triggerType: string | null;
  trigger: ReturnType<typeof automationTriggerSummary>;
  flowDefinition: {
    nodes: Array<{
      id: string;
      type: string;
      data: Record<string, unknown>;
    }>;
    edges: Array<{
      id: string;
      source: string;
      target: string;
      sourceHandle: string | null;
      label: string | null;
    }>;
  };
  flowCut: boolean;
  runs: AutomationRunFrameRow[];
  runCounts: { total: number; succeeded: number; failed: number };
  lastRunAt: string | null;
  nextRunAt: string | null;
  errorMessage: string | null;
  workspaceId: string | null;
} {
  const a = recordOf(automation);
  if (typeof a.id !== "string") {
    throw new Error("The automation could not be read.");
  }
  const flow = recordOf(a.flowDefinition);
  const nodes = (Array.isArray(flow.nodes) ? flow.nodes : [])
    .map(recordOf)
    .filter((n) => typeof n.id === "string");
  const kept = nodes.slice(0, AUTOMATION_FRAME_MAX_NODES);
  const ids = new Set(kept.map((n) => String(n.id)));
  const allEdges = (Array.isArray(flow.edges) ? flow.edges : [])
    .map(recordOf)
    .filter(
      (e) =>
        typeof e.id === "string" &&
        typeof e.source === "string" &&
        typeof e.target === "string" &&
        ids.has(e.source) &&
        ids.has(e.target)
    );
  return {
    id: a.id,
    name: textOrNull(a.name, 200) ?? "",
    description: textOrNull(a.description, 500),
    status: textOrNull(a.status, 32),
    triggerType: textOrNull(a.triggerType, 32),
    trigger: automationTriggerSummary(
      a.triggerType,
      a.triggerConfig,
      a.flowDefinition
    ),
    flowDefinition: {
      nodes: kept.map((n) => ({
        id: String(n.id).slice(0, 120),
        type: textOrNull(n.type, 64) ?? "command",
        data: stepData(n.data),
      })),
      edges: allEdges.slice(0, AUTOMATION_FRAME_MAX_EDGES).map((e) => ({
        id: String(e.id).slice(0, 120),
        source: String(e.source).slice(0, 120),
        target: String(e.target).slice(0, 120),
        sourceHandle: textOrNull(e.sourceHandle, 120),
        label: textOrNull(e.label, 200),
      })),
    },
    flowCut:
      nodes.length > AUTOMATION_FRAME_MAX_NODES ||
      allEdges.length > AUTOMATION_FRAME_MAX_EDGES,
    runs: runs
      .slice(0, AUTOMATION_FRAME_RECENT_RUNS)
      .map(({ run, steps }) =>
        automationRunRow(recordOf(run), nodeStatusOf(steps))
      ),
    runCounts: {
      total: numberOr0(a.runCount),
      succeeded: numberOr0(a.successCount),
      failed: numberOr0(a.failureCount),
    },
    lastRunAt: isoOrNull(a.lastRunAt),
    nextRunAt: isoOrNull(a.nextRunAt),
    errorMessage: textOrNull(a.errorMessage, 280),
    workspaceId: textOrNull(a.workspaceId, 64),
  };
}

/**
 * The `automations.run` answer: ONE automation run (`automations.getRun`, as
 * pod admin's `runs.get` reads it) with each step's status, and no trigger
 * payload, definition snapshot, step inputs or outputs. `automationId` names
 * the automation it ran, so a cell can read its flow (`automations.get`). An
 * answer without a run was not that read: it throws.
 */
export function automationRunAnswer(answer: unknown): AutomationRunFrameRow & {
  automationId: string | null;
  steps: Array<{
    nodeId: string;
    status: string | null;
    errorMessage: string | null;
    startedAt: string | null;
    completedAt: string | null;
  }>;
  workspaceId: string | null;
} {
  const read = recordOf(answer);
  const run = recordOf(read.run);
  if (typeof run.id !== "string" || !Array.isArray(read.steps)) {
    throw new Error("The automation run could not be read.");
  }
  const steps = read.steps
    .slice(0, AUTOMATION_FRAME_MAX_NODES * 2)
    .map(recordOf)
    .filter((s) => typeof s.nodeId === "string");
  return {
    ...automationRunRow(run, nodeStatusOf(steps)),
    automationId: textOrNull(run.automationId, 64),
    steps: steps.map((s) => ({
      nodeId: String(s.nodeId).slice(0, 120),
      status: textOrNull(s.status, 32),
      errorMessage: textOrNull(s.errorMessage, 280),
      startedAt: isoOrNull(s.startedAt),
      completedAt: isoOrNull(s.completedAt),
    })),
    workspaceId: textOrNull(run.workspaceId, 64),
  };
}

/**
 * The process a playbook's run follows, as `sessions.get` carries it (frame
 * contract 43): its playbook and its stages in order, as a person reads them:
 * the session's own stages (seeded from its playbook at instantiate), else
 * the run's frozen definition, else its playbook's; never a later edit of the
 * playbook. `stages: []` = the session follows no process (a true state); a
 * failed read is `unavailable`, never an empty process.
 */
export type SessionProcessFrame =
  | {
      status: "ok";
      playbookId: string | null;
      stages: PlaybookStageFrame[];
    }
  | { status: "unavailable"; reason: string };

/**
 * The `sessions.get` answer: the session's lean read
 * (`focusSessions.getLean`, unchanged) and the `process` its run follows
 * (`SessionProcessFrame`), which the lean read does not carry: a run cell
 * draws its steps from it. `process` is what the pod read (`{ playbookId,
 * stages }`, the stages trimmed by `playbookStagesFrame`), or `null` when that
 * read failed. An answer without a session was not that read: it throws.
 */
export function sessionGetAnswer<T extends object>(
  lean: T,
  process: { playbookId: string | null; stages: unknown } | null
): T & { process: SessionProcessFrame } {
  const session = recordOf(recordOf(recordOf(lean).continuation).session);
  if (typeof session.id !== "string") {
    throw new Error("The session could not be read.");
  }
  return {
    ...lean,
    process: process
      ? {
          status: "ok",
          playbookId: textOrNull(process.playbookId, 64),
          stages: playbookStagesFrame(process.stages),
        }
      : {
          status: "unavailable",
          reason: "The steps of this run could not be read.",
        },
  };
}

/** One part (a connection, a built-in, a skill) of a capability. */
interface CapabilityPartFrameRow {
  id: string;
  name: string;
  kind: string | null;
  approved: boolean;
}

/**
 * The `capabilities.get` answer: ONE capability (a named bundle,
 * `capabilities.containers.get`) with its parts grouped, the base it extends
 * and its add-ons. Names, kinds and the approved flag; never the container's
 * metadata, its creator or an agent id. An answer without a capability was
 * not that read: it throws.
 */
export function capabilityGetAnswer(answer: unknown): {
  id: string;
  name: string;
  description: string | null;
  approved: boolean;
  templateKey: string | null;
  workspaceId: string | null;
  updatedAt: string | null;
  extends: { id: string; name: string } | null;
  addOns: Array<{ id: string; name: string; description: string | null }>;
  parts: {
    connections: CapabilityPartFrameRow[];
    builtins: CapabilityPartFrameRow[];
    skills: CapabilityPartFrameRow[];
  };
} {
  const read = recordOf(answer);
  const cap = recordOf(read.capability);
  if (typeof cap.id !== "string") {
    throw new Error("The capability could not be read.");
  }
  const parts = recordOf(read.parts);
  const partList = (v: unknown): CapabilityPartFrameRow[] =>
    (Array.isArray(v) ? v : [])
      .slice(0, 100)
      .map(recordOf)
      .filter((x) => typeof x.id === "string")
      .map((x) => ({
        id: String(x.id),
        name: textOrNull(x.name, 200) ?? "",
        kind: textOrNull(x.kind, 32),
        approved: x.approved === true,
      }));
  const base = recordOf(read.extends);
  return {
    id: cap.id,
    name: textOrNull(cap.name, 200) ?? "",
    description: textOrNull(cap.description, 500),
    approved: cap.approved === true,
    templateKey: textOrNull(cap.templateKey, 200),
    workspaceId: textOrNull(cap.workspaceId, 64),
    updatedAt: isoOrNull(cap.updatedAt),
    extends:
      typeof base.id === "string"
        ? { id: base.id, name: textOrNull(base.name, 200) ?? "" }
        : null,
    addOns: (Array.isArray(read.addOns) ? read.addOns : [])
      .slice(0, 50)
      .map(recordOf)
      .filter((x) => typeof x.id === "string")
      .map((x) => ({
        id: String(x.id),
        name: textOrNull(x.name, 200) ?? "",
        description: textOrNull(x.description, 280),
      })),
    parts: {
      connections: partList(parts.connections),
      builtins: partList(parts.builtins),
      skills: partList(parts.skills),
    },
  };
}

// ── What a space connects to: lean answers (the outside layer) ──────────────

/** One part of `connections.list` that could not be read. */
export interface ConnectionsListUnavailable {
  part: "sources" | "webhooks";
  error: string;
}

/** What `connections.list` reads, each part as it settled. */
export interface ConnectionsListParts {
  /** `workspaces.get` of the space (its settings and `usedByProjectIds`). */
  workspace: PromiseSettledResult<unknown>;
  /** `webhooks.listForWorkspace`: the active outbound webhooks the viewer may see. */
  webhooks: PromiseSettledResult<unknown>;
}

export interface ConnectionsListAnswer {
  /**
   * The space's declared data edges, one per domain (`settings.sourceRoles`
   * and `settings.defaultSources`): the role it plays for that domain and
   * the space it reads the domain from. Empty when it declares none.
   */
  sources: Array<{
    domain: string;
    role: string | null;
    sourceWorkspaceId: string | null;
    label: string | null;
  }>;
  /** The projects that run through the space (that the viewer sees). */
  usedByProjectIds: string[];
  /**
   * Its active outbound webhooks: where its events go, WITHOUT the address
   * (a frame knows no URL) or the secret. Somebody who does not manage the
   * space gets their own alone.
   */
  webhooks: Array<{
    id: string;
    name: string;
    eventTypes: string[];
    active: boolean;
    lastTriggeredAt: string | null;
  }>;
  /** A part that could not be read: listed, never an empty list. */
  unavailable: ConnectionsListUnavailable[];
}

const errorText = (reason: unknown): string =>
  (reason instanceof Error ? reason.message : String(reason)).slice(0, 280) ||
  "Could not be read.";

/**
 * The `connections.list` answer, an ALLOWLIST over its two reads. A part that
 * failed is named in `unavailable` and its lists stay empty; when every part
 * failed the read throws (the frame gets an error, never an empty space).
 */
export function connectionsListAnswer(
  parts: ConnectionsListParts
): ConnectionsListAnswer {
  const unavailable: ConnectionsListUnavailable[] = [];
  let sources: ConnectionsListAnswer["sources"] = [];
  let usedByProjectIds: string[] = [];
  let webhooks: ConnectionsListAnswer["webhooks"] = [];

  if (parts.workspace.status === "fulfilled") {
    const ws = recordOf(parts.workspace.value);
    const settings = recordOf(ws.settings);
    const roles = recordOf(settings.sourceRoles);
    const defaults = recordOf(settings.defaultSources);
    const domains = [
      ...new Set([...Object.keys(roles), ...Object.keys(defaults)]),
    ]
      .sort()
      .slice(0, 100);
    sources = domains.map((domain) => {
      const source = recordOf(defaults[domain]);
      return {
        domain: domain.slice(0, 120),
        role: textOrNull(roles[domain], 32),
        sourceWorkspaceId: textOrNull(source.workspaceId, 64),
        label: textOrNull(source.label, 200),
      };
    });
    usedByProjectIds = Array.isArray(ws.usedByProjectIds)
      ? ws.usedByProjectIds
          .filter((id): id is string => typeof id === "string")
          .slice(0, 100)
      : [];
  } else {
    unavailable.push({
      part: "sources",
      error: errorText(parts.workspace.reason),
    });
  }

  if (parts.webhooks.status === "fulfilled") {
    const rows = parts.webhooks.value;
    if (Array.isArray(rows)) {
      webhooks = rows.map(recordOf).map((w) => ({
        id: String(w.id),
        name: textOrNull(w.name, 200) ?? "",
        eventTypes: Array.isArray(w.eventTypes)
          ? w.eventTypes
              .filter((t): t is string => typeof t === "string")
              .slice(0, 50)
              .map((t) => t.slice(0, 120))
          : [],
        active: w.active === true,
        lastTriggeredAt: isoOrNull(w.lastTriggeredAt),
      }));
    } else {
      unavailable.push({
        part: "webhooks",
        error: "The space's webhooks could not be read.",
      });
    }
  } else {
    unavailable.push({
      part: "webhooks",
      error: errorText(parts.webhooks.reason),
    });
  }

  if (unavailable.length === 2) {
    throw new Error(
      `What the space connects to could not be read: ${unavailable
        .map((u) => u.error)
        .join("; ")}`
    );
  }
  return { sources, usedByProjectIds, webhooks, unavailable };
}

export interface CapabilitiesListAnswer {
  /** Connected services and API/MCP tools, one per name, verbs counted. */
  integrations: Array<{
    id: string;
    name: string;
    kind: string | null;
    description: string | null;
    /** Switched on by the person (any copy). */
    enabled: boolean;
    /** null: the integration needs no account. */
    connected: boolean | null;
    provider: string | null;
    verbs: number;
    containerName: string | null;
  }>;
  /** Standalone runnable skills. */
  skills: Array<{
    id: string;
    name: string;
    description: string | null;
    enabled: boolean;
  }>;
  /** Built-in bricks every space has: counted, not listed. */
  builtins: number;
  commands: number;
}

/**
 * The `capabilities.list` answer: an ALLOWLIST over the sectioned registry
 * read (`capabilities.registry.sections`), with no verb ids, settings,
 * reach or links. An answer without its lists was not that read: it throws.
 */
export function capabilitiesListAnswer(
  answer: unknown
): CapabilitiesListAnswer {
  const integrations = listOf(answer, "integrations", "The capabilities");
  const skills = listOf(answer, "skills", "The capabilities");
  const read = recordOf(answer);
  return {
    integrations: integrations.map(recordOf).map((i) => {
      const connection = recordOf(i.connection);
      const hasConnection = typeof connection.connected === "boolean";
      return {
        id: String(i.id),
        name: textOrNull(i.name, 200) ?? "",
        kind: textOrNull(i.kind, 32),
        description: textOrNull(i.description, 280),
        enabled: i.enabled === true,
        connected: hasConnection ? connection.connected === true : null,
        provider: textOrNull(connection.provider, 120),
        verbs: Array.isArray(i.verbs) ? i.verbs.length : 0,
        containerName: textOrNull(i.containerName, 200),
      };
    }),
    skills: skills.map(recordOf).map((s) => ({
      id: String(s.id),
      name: textOrNull(s.name, 200) ?? "",
      description: textOrNull(s.description, 280),
      enabled: s.enabled === true,
    })),
    builtins: Array.isArray(read.builtins) ? read.builtins.length : 0,
    commands: Array.isArray(read.commands) ? read.commands.length : 0,
  };
}

// ── One answer from the pod (frame contract 24) ─────────────────────────────

/** One source an answer drew from. */
export interface AskSourceFrame {
  substrate: string;
  id: string;
  title: string | null;
  /** The document it lives in, when it is one. */
  documentId: string | null;
}

/** The most sources one `ask.answer` carries. */
export const ASK_ANSWER_MAX_SOURCES = 12;

/**
 * The `ask.answer` answer: the sentence (null when the model did not answer:
 * `synthesisFailed`, with `failureClass` saying why; the sources still come,
 * so a bar shows them instead of "nothing found"), the sources it drew from
 * (substrate, id, title, document), and what retrieval said of itself
 * (`degraded`, `verdict`). An answer with no `sources` list was not that
 * read: it throws.
 */
export function askAnswerAnswer(answer: unknown): {
  answer: string | null;
  sources: AskSourceFrame[];
  synthesisFailed: boolean;
  failureClass: string | null;
  degraded: string[];
  verdict: string | null;
} {
  const read = recordOf(answer);
  const sources = listOf(answer, "sources", "The answer");
  return {
    answer: typeof read.answer === "string" ? read.answer.slice(0, 8000) : null,
    sources: sources
      .slice(0, ASK_ANSWER_MAX_SOURCES)
      .map(recordOf)
      .filter((x) => typeof x.id === "string")
      .map((x) => ({
        substrate: textOrNull(x.substrate, 32) ?? "",
        id: String(x.id),
        title: textOrNull(x.title, 200),
        documentId: textOrNull(x.documentId, 64),
      })),
    synthesisFailed: read.synthesisFailed === true,
    failureClass: textOrNull(read.failureClass, 64),
    degraded: Array.isArray(read.degraded)
      ? read.degraded
          .filter((d): d is string => typeof d === "string")
          .slice(0, 20)
      : [],
    verdict:
      typeof read.verdict === "string"
        ? textOrNull(read.verdict, 64)
        : textOrNull(recordOf(read.verdict).verdict, 64),
  };
}

// ── A space's health (frame contract 10) ────────────────────────────────────

/** A finding's tier: `error` makes the machinery wrong, `warn` drifts, `info` is worth a look. */
export type SpaceHealthTier = "error" | "warn" | "info";

/** One thing a finding rests on (a playbook, a rule, a property, a status...). */
export interface SpaceHealthEvidence {
  kind: string;
  id: string | null;
  name: string;
  note: string | null;
}

/** One finding of a check: its stable key, tier, sentence, evidence and one-line fix. */
export interface SpaceHealthFinding {
  /** Stable: the key an ignore names, and the key `synap_diagnose` lists. */
  key: string;
  tier: SpaceHealthTier;
  what: string;
  evidence: SpaceHealthEvidence[];
  /** All the evidence there was (`evidence` may be cut to fit). */
  evidenceTotal: number;
  fix: string;
  /** Rests on a definition touched in the last days. */
  recent: boolean;
}

/**
 * One check, where it stands: `ok` (read, nothing deviates), `findings`,
 * `missing` (the space declares nothing for it), `cannot_tell` (capped or
 * withheld: NOT "none"), `unavailable` (its read failed; `reason` says why).
 */
export interface SpaceHealthCheck {
  id: string;
  status: "ok" | "findings" | "missing" | "cannot_tell" | "unavailable";
  reason: string | null;
  notes: string[];
  findings: SpaceHealthFinding[];
  /** The findings the check produced and not ignored (`findings` may be cut). */
  total: number;
}

/** The `space.health` answer: the space's health as `synap_diagnose` reads it, lean. */
export interface SpaceHealthAnswer {
  workspaceId: string;
  name: string;
  derivedAt: string | null;
  /** Findings per tier, ignored ones not counted. */
  tiers: Record<SpaceHealthTier, number>;
  /** Findings an ignore hides, per tier: an ignored error is never invisible. */
  ignoredTiers: Record<SpaceHealthTier, number>;
  checks: SpaceHealthCheck[];
  /** Findings the space chose to ignore, each with its reason. */
  ignored: Array<{
    key: string;
    check: string;
    tier: SpaceHealthTier;
    what: string;
    reason: string;
  }>;
  ignoredTotal: number;
  /**
   * The checks that could not judge, beside `tiers` (a reader sees "0 warnings,
   * 3 not judged"): `missing` (the space declares nothing for the check) and
   * `cannot_tell` (capped or withheld). Optional: a pod older than this field
   * leaves it out, which means "this pod does not say", never "none".
   */
  unjudged?: { missing: number; cannot_tell: number };
  /** True when entries were cut to fit the report (totals and tiers stay whole). */
  shed: boolean;
}

const HEALTH_STATUSES = new Set([
  "ok",
  "findings",
  "missing",
  "cannot_tell",
  "unavailable",
]);
const tierOf = (v: unknown): SpaceHealthTier =>
  v === "error" || v === "warn" ? v : "info";
const tiersOf = (v: unknown): Record<SpaceHealthTier, number> => {
  const t = recordOf(v);
  return {
    error: numberOr0(t.error),
    warn: numberOr0(t.warn),
    info: numberOr0(t.info),
  };
};

/**
 * The `space.health` answer: an ALLOWLIST over `readSpaceHealth` (the report
 * `synap_diagnose` carries for a space). Each finding keeps the service's key,
 * tier, sentence, evidence and fix; the ignore store's problems and the
 * contract's own stamps stay on the server. An answer without its checks was
 * not a health read: it throws, so the frame gets an error, never "no issues".
 */
export function spaceHealthAnswer(answer: unknown): SpaceHealthAnswer {
  const checks = listOf(answer, "checks", "The space's health");
  const read = recordOf(answer);
  const ignored = Array.isArray(read.ignored) ? read.ignored : [];
  return {
    workspaceId: textOrNull(read.workspaceId, 64) ?? "",
    name: textOrNull(read.name, 200) ?? "",
    derivedAt: isoOrNull(read.derivedAt),
    tiers: tiersOf(read.tiers),
    ignoredTiers: tiersOf(read.ignoredTiers),
    checks: checks.map(recordOf).map((c) => {
      const status = HEALTH_STATUSES.has(c.status as string)
        ? (c.status as SpaceHealthCheck["status"])
        : "unavailable";
      return {
        id: textOrNull(c.id, 64) ?? "",
        status,
        reason: textOrNull(c.reason, 500),
        notes: Array.isArray(c.notes)
          ? c.notes
              .filter((n): n is string => typeof n === "string")
              .map((n) => n.slice(0, 500))
          : [],
        findings: (Array.isArray(c.findings) ? c.findings : [])
          .map(recordOf)
          .map((f) => ({
            key: textOrNull(f.key, 300) ?? "",
            tier: tierOf(f.tier),
            what: textOrNull(f.what, 1000) ?? "",
            evidence: (Array.isArray(f.evidence) ? f.evidence : [])
              .map(recordOf)
              .map((e) => ({
                kind: textOrNull(e.kind, 32) ?? "",
                id: textOrNull(e.id, 64),
                name: textOrNull(e.name, 200) ?? "",
                note: textOrNull(e.note, 500),
              })),
            evidenceTotal: numberOr0(f.evidenceTotal),
            fix: textOrNull(f.fix, 1000) ?? "",
            recent: f.recent === true,
          })),
        total: numberOr0(c.total),
      };
    }),
    ignored: ignored.map(recordOf).map((i) => ({
      key: textOrNull(i.key, 300) ?? "",
      check: textOrNull(i.check, 64) ?? "",
      tier: tierOf(i.tier),
      what: textOrNull(i.what, 1000) ?? "",
      reason: textOrNull(i.reason, 1000) ?? "",
    })),
    ignoredTotal: numberOr0(read.ignoredTotal),
    ...(read.unjudged && typeof read.unjudged === "object"
      ? {
          unjudged: {
            missing: numberOr0(recordOf(read.unjudged).missing),
            cannot_tell: numberOr0(recordOf(read.unjudged).cannot_tell),
          },
        }
      : {}),
    shed: read.shed !== undefined && read.shed !== null,
  };
}

/** The largest page of a view's rows a frame reads at once (`views.execute` `limit`). */
export const CELL_BRIDGE_VIEW_PAGE_MAX = 100;
/** The deepest row a frame pages to (`views.execute` `offset`). */
export const CELL_BRIDGE_VIEW_OFFSET_MAX = 100_000;

/**
 * The page a frame asked `views.execute` for, as every host forwards it:
 * whole numbers CLAMPED into range (`limit` 1 to `CELL_BRIDGE_VIEW_PAGE_MAX`,
 * `offset` 0 to `CELL_BRIDGE_VIEW_OFFSET_MAX`), a missing or non-number one
 * left out so the view's stored pair applies.
 */
export function cellBridgeViewPage(params: Record<string, unknown>): {
  limit?: number;
  offset?: number;
} {
  const clamp = (v: unknown, min: number, max: number): number | undefined =>
    typeof v === "number" && Number.isFinite(v)
      ? Math.min(max, Math.max(min, Math.trunc(v)))
      : undefined;
  const limit = clamp(params.limit, 1, CELL_BRIDGE_VIEW_PAGE_MAX);
  const offset = clamp(params.offset, 0, CELL_BRIDGE_VIEW_OFFSET_MAX);
  return {
    ...(limit !== undefined ? { limit } : {}),
    ...(offset !== undefined ? { offset } : {}),
  };
}

/** A param value a host forwards: a primitive, nothing nested. */
export type CellBridgeParamValue = string | number | boolean;

// ── Batch reads (frame contract 8) ──────────────────────────────────────────
// A map of a project asks a kind's flow and its needs-you per kind, and a
// playbook's process per playbook: tens of reads, against a budget of
// FRAME_READ_LIMIT a minute per surface. A LIST param asks several in one
// read; the answer is one item per key, each its own outcome.

/**
 * The params that carry a LIST of keys (several kinds, several playbooks).
 * A frame sends an array of strings (or one comma-separated string); the
 * host forwards it as ONE comma-separated string, so a list rides every
 * host as a plain param. Slugs and ids hold no comma.
 */
export const CELL_BRIDGE_LIST_PARAMS: ReadonlySet<string> = new Set([
  "profileSlugs",
  "playbookIds",
  // Frame contract 30: records, their neighbours, automations' runs.
  "ids",
  "automationIds",
  // A narrowing list, not a batch (frame contract 22): the catalogs a find
  // searches, the collections and kinds a record search reads.
  "catalogs",
  "collections",
  "entityTypes",
  // Frame contract 39: the view types a record search reads.
  "viewTypes",
  // A narrowing list (frame contract 29): the lifecycle keys or categories
  // `entities.count` counts.
  "statuses",
  "statusCategories",
  // `relations.from` (frame contract 32): the things whose links are read,
  // answered as one page of edges (`RelationsFromAnswer`), not per key.
  "sourceIds",
  // `events.window` (frame contract 33): narrowing lists, one page of events
  // (`EventsWindowAnswer`), not per key: the things whose events are read,
  // the exact event types, the subject types.
  "subjectIds",
  "types",
  "subjectTypes",
  // `chat.mentionables` (frame contract 37): a narrowing list, the kinds
  // the composer's menu names (`CHAT_MENTIONABLE_KINDS`), one answer.
  "kinds",
  // `chat.reactions` (frame contract 50): the messages whose reactions are
  // read, one answer keyed by message (`chat.getChannelReactions`' own).
  "messageIds",
]);

/** The most keys one batch read answers; the rest are refused, never cut. */
export const CELL_BRIDGE_BATCH_MAX = 50;

/**
 * A list param's keys: trimmed, non-empty, each at most 200 characters,
 * duplicates once, in the order given. More than
 * {@link CELL_BRIDGE_BATCH_MAX} keys is null (refused, never cut short).
 */
export function cellBridgeListKeys(value: unknown): string[] | null {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : null;
  if (!raw) return null;
  const keys: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") return null;
    const key = item.trim();
    if (!key) continue;
    if (key.length > 200 || key.includes(",")) return null;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys.length > 0 && keys.length <= CELL_BRIDGE_BATCH_MAX ? keys : null;
}

/**
 * What a host's search box and stage chip say to a view drawn in a frame
 * (frame contract 55): they NARROW the saved view, never replace its stored
 * filters and never widen it (the pod ANDs them inside the same access
 * scope). `search` is free text (at most 200 characters, trimmed);
 * `statuses` are lifecycle keys.
 */
export interface CellFrameViewNarrow {
  search?: string;
  statuses?: string[];
}

/** The longest search a narrow carries (the bridge's string cap). */
export const CELL_FRAME_NARROW_SEARCH_MAX = 200;

/**
 * Read a narrow off anything a frame or host hands over. A bad value is
 * dropped like any bad bridge param; no usable part is `undefined`.
 */
export function parseCellFrameViewNarrow(
  value: unknown
): CellFrameViewNarrow | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const given = value as Record<string, unknown>;
  const out: CellFrameViewNarrow = {};
  if (typeof given.search === "string") {
    const search = given.search.trim();
    if (search.length > 0 && search.length <= CELL_FRAME_NARROW_SEARCH_MAX) {
      out.search = search;
    }
  }
  if (given.statuses !== undefined) {
    const statuses = cellBridgeListKeys(given.statuses);
    if (statuses) out.statuses = statuses;
  }
  return out.search !== undefined || out.statuses !== undefined
    ? out
    : undefined;
}

/** One key's part of a batch read. */
export type CellBridgeBatchItem =
  | { key: string; status: "ok"; answer: unknown }
  /** The object the key names is not there, or not readable by the caller. */
  | { key: string; status: "not_found" }
  /** This key's read failed: its reason and code; the other keys still answer. */
  | { key: string; status: "unavailable"; code: string; error: string };

/**
 * The answer to a read with a list param: one item per key, in the order
 * asked. A failed key is said, never folded into an empty answer or into the
 * other keys. On a project (`CELL_BRIDGE_PROJECT_SPACE_OPS`), each space's
 * answer is one of these.
 */
export interface CellBridgeBatchAnswer {
  items: CellBridgeBatchItem[];
}

/**
 * The frame's params narrowed to the op's own list: unknown names, the lens
 * (`workspaceId`, `projectId`), and every non-primitive value are dropped.
 * Strings are capped at 200 characters (an id, a slug, a cursor; a
 * `source.live` cursor at `SOURCE_LIVE_CURSOR_MAX_CHARS`, a `palette.route`
 * line at `PALETTE_ROUTE_QUERY_MAX_CHARS`, a `palette.acts` text at
 * `LONELY_SHAPE_MAX_CHARS`, a `documents.image` address at
 * `DOCUMENT_IMAGE_SRC_MAX_CHARS`). A list
 * param (`CELL_BRIDGE_LIST_PARAMS`) is forwarded as one comma-separated
 * string of its keys (`cellBridgeListKeys`).
 */
export function pickBridgeParams(
  op: CellBridgeReadOp,
  params: unknown
): Record<string, CellBridgeParamValue> {
  const out: Record<string, CellBridgeParamValue> = {};
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return out;
  }
  const given = params as Record<string, unknown>;
  for (const name of CELL_BRIDGE_READ_OPS[op] as readonly string[]) {
    if (!Object.prototype.hasOwnProperty.call(given, name)) continue;
    const value = given[name];
    if (CELL_BRIDGE_LIST_PARAMS.has(name)) {
      // A list rides as one comma-separated string; a list that is not one
      // (a nested value, too many keys) is dropped like any bad value.
      const keys = cellBridgeListKeys(value);
      if (keys) out[name] = keys.join(",");
      continue;
    }
    if (typeof value === "string") {
      const max =
        op === "page.read" && name === "params"
          ? PAGE_READ_PARAMS_MAX_CHARS
          : op === "source.live" && name === "cursor"
            ? SOURCE_LIVE_CURSOR_MAX_CHARS
            : op === "palette.route" && name === "query"
              ? PALETTE_ROUTE_QUERY_MAX_CHARS
              : // A pasted link is long: cut at 200 it would read as "no act".
                op === "palette.acts" && name === "text"
                ? LONELY_SHAPE_MAX_CHARS
                : op === "documents.image" && name === "src"
                  ? DOCUMENT_IMAGE_SRC_MAX_CHARS
                  : 200;
      if (value.length > 0 && value.length <= max) out[name] = value;
    } else if (typeof value === "number") {
      if (Number.isFinite(value)) out[name] = value;
    } else if (typeof value === "boolean") {
      out[name] = value;
    }
  }
  return out;
}

// ── What the pod forecasts (frame contract 14) ──────────────────────────────

/** Where a forecast stands, as the pod-health tick marks it. */
export type PodForecastLevel = "ok" | "warning" | "critical" | "unavailable";

/**
 * Why a forecast has no days-left figure: too little history to fit a trend
 * (`history`), a trend that is flat or shrinking (`not-growing`), or a value
 * the host did not send this time (`unread`). Null when it has one.
 */
export type PodForecastGap = "history" | "not-growing" | "unread";

/** One point of the history the trend was fitted to. */
export interface PodForecastPoint {
  at: string;
  value: number;
}

/**
 * One step in the history too big and too sudden to be growth (a cleanup, a
 * move, a restore): left out of the growth a day and said as an event
 * ("freed 22 GB on 5 Dec"). `change` < 0 = freed.
 */
export interface PodForecastEvent {
  /** The reading after the step. */
  at: string;
  change: number;
}

/** One measured trend: a value, its limit, its growth and when it reaches the limit. */
export interface PodForecast {
  /** Stable key, the pod-health metric's: `disk:data`, `disk:docker`. */
  subject: string;
  /** What is measured: today only `disk`. */
  kind: "disk";
  /** The measured thing's own name (`data`, `docker`). */
  label: string;
  unit: "bytes";
  level: PodForecastLevel;
  /** When its alert began (null when it is not alerting). */
  since: string | null;
  value: number | null;
  limit: number | null;
  free: number | null;
  /** The value as a share of the limit (0-100), the threshold's measure. */
  percent: number | null;
  /** Growth a day over the history, its `events` left out; negative = shrinking. */
  growthPerDay: number | null;
  /** Whole days until the limit at that rate; null with a `gap`. */
  daysLeft: number | null;
  /** How many days the history spans. */
  historyDays: number | null;
  gap: PodForecastGap | null;
  /** The history the trend was fitted to, oldest first. */
  history: PodForecastPoint[];
  /** The steps the trend left out, oldest first (an older pod sends none). */
  events: PodForecastEvent[];
}

/** The `pod.forecasts` answer. */
export interface PodForecastsAnswer {
  /** When the host last sent its readings (null: never). */
  sampledAt: string | null;
  /** fresh | stale | unreadable | absent: the host's readings, as health reads them. */
  hostState: "fresh" | "stale" | "unreadable" | "absent";
  /** The least history (days) a trend is fitted on. */
  minHistoryDays: number;
  forecasts: PodForecast[];
}

const FORECAST_LEVELS = new Set(["ok", "warning", "critical", "unavailable"]);
const FORECAST_GAPS = new Set(["history", "not-growing", "unread"]);
const HOST_STATES = new Set(["fresh", "stale", "unreadable", "absent"]);
const numberOrNull = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
/** The most history points one forecast carries (14 days at 6 h = 57). */
export const POD_FORECAST_MAX_POINTS = 120;
/** The most events one forecast carries. */
export const POD_FORECAST_MAX_EVENTS = 12;

/**
 * The `pod.forecasts` answer: an ALLOWLIST over the pod-health forecasts
 * read (`podHealth.forecasts`). An answer without its list was not a
 * forecast read: it throws, so the frame gets an error, never "nothing to
 * forecast".
 */
export function podForecastsAnswer(answer: unknown): PodForecastsAnswer {
  const forecasts = listOf(answer, "forecasts", "The pod's forecasts");
  const read = recordOf(answer);
  return {
    sampledAt: isoOrNull(read.sampledAt),
    hostState: HOST_STATES.has(read.hostState as string)
      ? (read.hostState as PodForecastsAnswer["hostState"])
      : "unreadable",
    minHistoryDays: numberOr0(read.minHistoryDays),
    forecasts: forecasts.map(recordOf).map((f) => ({
      subject: textOrNull(f.subject, 64) ?? "",
      kind: "disk" as const,
      label: textOrNull(f.label, 64) ?? "",
      unit: "bytes" as const,
      level: FORECAST_LEVELS.has(f.level as string)
        ? (f.level as PodForecastLevel)
        : "unavailable",
      since: isoOrNull(f.since),
      value: numberOrNull(f.value),
      limit: numberOrNull(f.limit),
      free: numberOrNull(f.free),
      percent: numberOrNull(f.percent),
      growthPerDay: numberOrNull(f.growthPerDay),
      daysLeft: numberOrNull(f.daysLeft),
      historyDays: numberOrNull(f.historyDays),
      gap: FORECAST_GAPS.has(f.gap as string)
        ? (f.gap as PodForecastGap)
        : null,
      history: (Array.isArray(f.history) ? f.history : [])
        .map(recordOf)
        .flatMap((p) => {
          const at = isoOrNull(p.at);
          const value = numberOrNull(p.value);
          return at && value !== null ? [{ at, value }] : [];
        })
        .slice(-POD_FORECAST_MAX_POINTS),
      events: (Array.isArray(f.events) ? f.events : [])
        .map(recordOf)
        .flatMap((e) => {
          const at = isoOrNull(e.at);
          const change = numberOrNull(e.change);
          // An event is said with its day: one that has none is dropped.
          return at &&
            !Number.isNaN(Date.parse(at)) &&
            change !== null &&
            change !== 0
            ? [{ at, change }]
            : [];
        })
        .slice(-POD_FORECAST_MAX_EVENTS),
    })),
  };
}

// ── The pod's health by section (frame contract 28) ─────────────────────────

/** A section's mark: All good / Worth a look / Act now. */
export type PodHealthMark = "ok" | "attention" | "degraded";
/** A metric's mark: a judged mark, or `neutral` (shown, never judged). */
export type PodHealthMetricMark = PodHealthMark | "neutral";

/** The `pod.health` answer with no `section`: the sections there are. */
export interface PodHealthIndexAnswer {
  kind: "index";
  sections: Array<{ key: string; name: string }>;
}

/** One object behind a metric's number (a door when the host opens its kind). */
export interface PodHealthSample {
  kind: string;
  id: string;
  label: string;
  note: string | null;
}

/** One metric of a section, as the pod read it. */
export interface PodHealthMetric {
  key: string;
  label: string;
  unit: "rate" | "count" | "hours";
  windowDays: number;
  /** Null = not measured (no population, a failed read), never 0. */
  value: number | null;
  numerator: number | null;
  denominator: number | null;
  /** False when the read was capped and the value is a floor ("100+"). */
  exact: boolean;
  mark: PodHealthMetricMark;
  reason: string;
  at: string;
  /** Set when the read failed: the value is null and the mark attention. */
  error: string | null;
  breakdown: Record<string, number>;
  /** At most {@link POD_HEALTH_MAX_SAMPLE}, worst first. */
  sample: PodHealthSample[];
  /** The last reading of each UTC day, oldest first, at most {@link POD_HEALTH_TREND_DAYS}. */
  trend: Array<{
    day: string;
    value: number | null;
    mark: PodHealthMetricMark;
  }>;
}

/** The `pod.health` answer for one `section`. */
export type PodHealthSectionAnswer =
  | {
      kind: "section";
      status: "ok";
      section: string;
      name: string;
      mark: PodHealthMark;
      reason: string;
      /** The newest reading's time; null when nothing was ever measured. */
      checkedAt: string | null;
      /** `live`: at least one metric had no fresh stored reading and was read now. */
      source: "stored" | "live";
      /** How many metrics have a value (non-null). 0 = nothing measured, never "all good". */
      measured: number;
      /**
       * The section's mark per UTC day, oldest first, the last
       * {@link POD_HEALTH_TREND_DAYS} days: the pod's own rule (`sectionMark`)
       * over that day's readings; null when the day has none.
       */
      trend: Array<{ day: string; mark: PodHealthMark | null }>;
      metrics: PodHealthMetric[];
    }
  | {
      kind: "section";
      /** This caller may not read the section (a key the grant fences): never "all good". */
      status: "withheld";
      section: string;
      name: string;
      reason: string;
    };

export type PodHealthAnswer = PodHealthIndexAnswer | PodHealthSectionAnswer;

/** The most sample objects one metric carries. */
export const POD_HEALTH_MAX_SAMPLE = 10;
/** The most days a trend carries (a metric's and a section's). */
export const POD_HEALTH_TREND_DAYS = 14;
/** The most metrics one section carries. */
export const POD_HEALTH_MAX_METRICS = 50;

const HEALTH_MARKS = new Set(["ok", "attention", "degraded"]);
const HEALTH_UNITS = new Set(["rate", "count", "hours"]);
const healthMark = (v: unknown): PodHealthMark =>
  HEALTH_MARKS.has(v as string) ? (v as PodHealthMark) : "attention";
const metricMark = (v: unknown): PodHealthMetricMark =>
  v === "neutral" ? "neutral" : healthMark(v);

/**
 * The `pod.health` answer: an ALLOWLIST over the health section read
 * (`readHealthSection`) or the section index. An index without `sections`, or
 * a read section without `metrics`, was not a health read: it throws, so the
 * frame gets an error, never "all good". An unknown mark reads as attention,
 * never ok.
 */
export function podHealthAnswer(answer: unknown): PodHealthAnswer {
  const read = recordOf(answer);
  if (read.kind === "index") {
    const sections = listOf(answer, "sections", "The pod's health sections");
    return {
      kind: "index",
      sections: sections.map(recordOf).flatMap((s) => {
        const key = textOrNull(s.key, 64);
        return key ? [{ key, name: textOrNull(s.name, 120) ?? key }] : [];
      }),
    };
  }
  const section = textOrNull(read.section, 64);
  if (read.kind !== "section" || !section) {
    throw new Error("The pod's health could not be read.");
  }
  const name = textOrNull(read.name, 120) ?? section;
  if (read.status === "withheld") {
    return {
      kind: "section",
      status: "withheld",
      section,
      name,
      reason: textOrNull(read.reason, 1000) ?? "This section is withheld.",
    };
  }
  const metrics = listOf(answer, "metrics", "The pod's health section");
  return {
    kind: "section",
    status: "ok",
    section,
    name,
    mark: healthMark(read.mark),
    reason: textOrNull(read.reason, 1000) ?? "",
    checkedAt: isoOrNull(read.checkedAt),
    source: read.source === "stored" ? "stored" : "live",
    measured: numberOr0(read.measured),
    trend: (Array.isArray(read.trend) ? read.trend : [])
      .map(recordOf)
      .flatMap((d) => {
        const day = textOrNull(d.day, 10);
        return day
          ? [{ day, mark: d.mark === null ? null : healthMark(d.mark) }]
          : [];
      })
      .slice(-POD_HEALTH_TREND_DAYS),
    metrics: metrics
      .map(recordOf)
      .slice(0, POD_HEALTH_MAX_METRICS)
      .map((m) => ({
        key: textOrNull(m.key, 120) ?? "",
        label: textOrNull(m.label, 200) ?? "",
        unit: HEALTH_UNITS.has(m.unit as string)
          ? (m.unit as PodHealthMetric["unit"])
          : "count",
        windowDays: numberOr0(m.windowDays),
        value: numberOrNull(m.value),
        numerator: numberOrNull(m.numerator),
        denominator: numberOrNull(m.denominator),
        exact: m.exact !== false,
        mark: metricMark(m.mark),
        reason: textOrNull(m.reason, 1000) ?? "",
        at: isoOrNull(m.at) ?? "",
        error: textOrNull(m.error, 300),
        breakdown: Object.fromEntries(
          Object.entries(recordOf(m.breakdown))
            .filter(
              (e): e is [string, number] =>
                typeof e[1] === "number" && Number.isFinite(e[1])
            )
            .slice(0, 20)
            .map(([k, v]) => [k.slice(0, 64), v])
        ),
        sample: (Array.isArray(m.sample) ? m.sample : [])
          .map(recordOf)
          .flatMap((o) => {
            const kind = textOrNull(o.kind, 32);
            const id = textOrNull(o.id, 64);
            return kind && id
              ? [
                  {
                    kind,
                    id,
                    label: textOrNull(o.label, 200) ?? "",
                    note: textOrNull(o.note, 300),
                  },
                ]
              : [];
          })
          .slice(0, POD_HEALTH_MAX_SAMPLE),
        trend: (Array.isArray(m.trend) ? m.trend : [])
          .map(recordOf)
          .flatMap((d) => {
            const day = textOrNull(d.day, 10);
            return day
              ? [
                  {
                    day,
                    value: numberOrNull(d.value),
                    mark: metricMark(d.mark),
                  },
                ]
              : [];
          })
          .slice(-POD_HEALTH_TREND_DAYS),
      })),
  };
}
