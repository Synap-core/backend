/**
 * The DATA of the tool labels: the verb rows and the whole-name rows
 * (`tool-labels.ts` reads them; `index.ts` hands them to the catalog, which
 * keys them `toolVerb.<verb>.<mood>` and `toolLabel.<tool>.<mood>` so a
 * locale's catalog can translate each). A leaf: it imports nothing, so the
 * catalog can take its rows without an import cycle.
 */

export interface ToolLabelMoods {
  progressive: string;
  past: string;
  imperative: string;
}

export type ToolLabelMood = keyof ToolLabelMoods;

/**
 * The leading verb of a `<verb>_<object>` tool name, in all three moods.
 * `get` reads as "Read": the person cares that the agent looked, not how.
 */
export const TOOL_VERB_ROWS = {
  advance: {
    progressive: "Advancing",
    past: "Advanced",
    imperative: "Advance",
  },
  arrange: {
    progressive: "Arranging",
    past: "Arranged",
    imperative: "Arrange",
  },
  attach: { progressive: "Attaching", past: "Attached", imperative: "Attach" },
  classify: {
    progressive: "Classifying",
    past: "Classified",
    imperative: "Classify",
  },
  connect: {
    progressive: "Connecting",
    past: "Connected",
    imperative: "Connect",
  },
  consolidate: {
    progressive: "Consolidating",
    past: "Consolidated",
    imperative: "Consolidate",
  },
  create: { progressive: "Creating", past: "Created", imperative: "Create" },
  delete: { progressive: "Deleting", past: "Deleted", imperative: "Delete" },
  detach: { progressive: "Detaching", past: "Detached", imperative: "Detach" },
  generate: {
    progressive: "Generating",
    past: "Generated",
    imperative: "Generate",
  },
  get: { progressive: "Reading", past: "Read", imperative: "Read" },
  link: { progressive: "Linking", past: "Linked", imperative: "Link" },
  list: { progressive: "Listing", past: "Listed", imperative: "List" },
  load: { progressive: "Loading", past: "Loaded", imperative: "Load" },
  manage: { progressive: "Managing", past: "Managed", imperative: "Manage" },
  pin: { progressive: "Pinning", past: "Pinned", imperative: "Pin" },
  place: { progressive: "Placing", past: "Placed", imperative: "Place" },
  promote: {
    progressive: "Promoting",
    past: "Promoted",
    imperative: "Promote",
  },
  propose: {
    progressive: "Proposing",
    past: "Proposed",
    imperative: "Propose",
  },
  record: { progressive: "Recording", past: "Recorded", imperative: "Record" },
  rename: { progressive: "Renaming", past: "Renamed", imperative: "Rename" },
  request: {
    progressive: "Requesting",
    past: "Requested",
    imperative: "Request",
  },
  resolve: {
    progressive: "Resolving",
    past: "Resolved",
    imperative: "Resolve",
  },
  run: { progressive: "Running", past: "Ran", imperative: "Run" },
  save: { progressive: "Saving", past: "Saved", imperative: "Save" },
  set: { progressive: "Setting", past: "Set", imperative: "Set" },
  start: { progressive: "Starting", past: "Started", imperative: "Start" },
  suggest: {
    progressive: "Suggesting",
    past: "Suggested",
    imperative: "Suggest",
  },
  trigger: {
    progressive: "Triggering",
    past: "Triggered",
    imperative: "Trigger",
  },
  update: { progressive: "Updating", past: "Updated", imperative: "Update" },
} as const satisfies Record<string, ToolLabelMoods>;

/** One row per mood, from the three stems — keeps the override table legible. */
function moods(
  progressive: string,
  past: string,
  imperative: string
): ToolLabelMoods {
  return { progressive, past, imperative };
}

/**
 * Whole-name rows: tools that are not `<verb>_<object>`, or whose composed
 * label would mislead ("Searching unified"). Seeded from the four merged tables.
 */
export const TOOL_LABEL_ROWS = {
  // Search — the three old tables said "your notes" / "entities" / "your
  // workspace" for the same call. One answer: it searches the person's pod.
  search: moods("Searching your pod", "Searched your pod", "Search your pod"),
  search_unified: moods(
    "Searching your pod",
    "Searched your pod",
    "Search your pod"
  ),
  search_entities: moods(
    "Searching your pod",
    "Searched your pod",
    "Search your pod"
  ),
  search_documents: moods(
    "Searching documents",
    "Searched documents",
    "Search documents"
  ),
  vector_search: moods(
    "Searching by meaning",
    "Searched by meaning",
    "Search by meaning"
  ),
  memory_search: moods(
    "Recalling memories",
    "Recalled memories",
    "Recall memories"
  ),
  remember_fact: moods("Saving to memory", "Saved to memory", "Save to memory"),
  web_search: moods("Searching the web", "Searched the web", "Search the web"),
  web_fetch: moods("Reading a web page", "Read a web page", "Read a web page"),
  batch_web_fetch: moods(
    "Reading web pages",
    "Read web pages",
    "Read web pages"
  ),
  graph_traverse: moods(
    "Exploring connections",
    "Explored connections",
    "Explore connections"
  ),
  link_context: moods("Linking context", "Linked context", "Link context"),
  // Delegation — the agent hands work to another agent.
  dispatch_agent: moods(
    "Delegating to a teammate",
    "Delegated to a teammate",
    "Delegate to a teammate"
  ),
  query_agent: moods("Asking a teammate", "Asked a teammate", "Ask a teammate"),
  discover_tools: moods(
    "Activating tools",
    "Activated tools",
    "Activate tools"
  ),
  run_command: moods("Running a command", "Ran a command", "Run a command"),
  // A skill FILE is instructions the agent reads, not the runnable "Tool" the
  // `skill` kind names — composing would say "Loading tool".
  load_skill: moods(
    "Loading instructions",
    "Loaded instructions",
    "Load instructions"
  ),
  // Reads whose object is not a kind.
  get_bento_schema: moods(
    "Reading the dashboard layout",
    "Read the dashboard layout",
    "Read the dashboard layout"
  ),
  get_workflow_place: moods(
    "Checking the workflow",
    "Checked the workflow",
    "Check the workflow"
  ),
  get_whiteboard_state: moods(
    "Reading the whiteboard",
    "Read the whiteboard",
    "Read the whiteboard"
  ),
  get_feed_preferences: moods(
    "Reading feed preferences",
    "Read feed preferences",
    "Read feed preferences"
  ),
  set_track_params: moods(
    "Setting goal parameters",
    "Set goal parameters",
    "Set goal parameters"
  ),
  focus_surface: moods(
    "Opening a surface",
    "Opened a surface",
    "Open a surface"
  ),
  // Messaging / channels.
  proactive_post: moods(
    "Posting an update",
    "Posted an update",
    "Post an update"
  ),
  send_message_external: moods(
    "Sending a message",
    "Sent a message",
    "Send a message"
  ),
  route_to_channel: moods(
    "Routing to a channel",
    "Routed to a channel",
    "Route to a channel"
  ),
  // Inbox.
  inbox_list_threads: moods(
    "Listing inbox threads",
    "Listed inbox threads",
    "List inbox threads"
  ),
  inbox_get_thread: moods(
    "Reading an inbox thread",
    "Read an inbox thread",
    "Read an inbox thread"
  ),
  inbox_enrich_thread: moods(
    "Enriching an inbox thread",
    "Enriched an inbox thread",
    "Enrich an inbox thread"
  ),
  inbox_suggest_snippet: moods(
    "Suggesting a reply",
    "Suggested a reply",
    "Suggest a reply"
  ),
  // Feeds / signals.
  fetch_and_classify_signals: moods(
    "Fetching signals",
    "Fetched signals",
    "Fetch signals"
  ),
  personalize_feed_content: moods(
    "Personalizing your feed",
    "Personalized your feed",
    "Personalize your feed"
  ),
  // Rows whose composed French would be jargon ("Je parcours vos vues",
  // "l’élément") or a bare "Je m’en occupe": the English is exactly what
  // composing the name gives, so only French changes.
  get_knowledge: moods("Reading knowledge", "Read knowledge", "Read knowledge"),
  list_knowledge: moods(
    "Listing knowledge",
    "Listed knowledge",
    "List knowledge"
  ),
  update_knowledge: moods(
    "Updating knowledge",
    "Updated knowledge",
    "Update knowledge"
  ),
  delete_knowledge: moods(
    "Deleting knowledge",
    "Deleted knowledge",
    "Delete knowledge"
  ),
  save_research: moods("Saving research", "Saved research", "Save research"),
  record_observation: moods(
    "Recording observation",
    "Recorded observation",
    "Record observation"
  ),
  request_permanent_delete: moods(
    "Requesting permanent delete",
    "Requested permanent delete",
    "Request permanent delete"
  ),
  generate_deck: moods("Generating deck", "Generated deck", "Generate deck"),
  link_document_to_thread: moods(
    "Linking document to thread",
    "Linked document to thread",
    "Link document to thread"
  ),
  link_entity_to_thread: moods(
    "Linking entity to thread",
    "Linked entity to thread",
    "Link entity to thread"
  ),
  get_entity: moods("Reading entity", "Read entity", "Read entity"),
  list_entities: moods("Listing entities", "Listed entities", "List entities"),
  list_views: moods("Listing views", "Listed views", "List views"),
} as const satisfies Record<string, ToolLabelMoods>;
