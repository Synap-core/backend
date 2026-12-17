/**
 * cell-bridge — the ONE contract between a stored HTML page running in an
 * isolated frame and the surface that hosts it (the pod console first; the
 * desktop's ViewFrame speaks the same messages for reads). Pure and dependency-free: no
 * React, no DOM, no fetch — a host imports the rules and does the I/O.
 *
 * SECURITY MODEL
 *   1. Isolation. The page runs in `<iframe sandbox="allow-scripts" srcdoc>`
 *      (`CELL_FRAME_SANDBOX`): an OPAQUE origin, so it cannot read the host's
 *      cookies, storage or DOM, cannot open windows, submit forms, show
 *      dialogs or navigate the host.
 *   2. No network of its own. A CSP `<meta>` written before any byte of the
 *      page (`wrapHtmlForFrame`) is THE frame policy (decision R3, the
 *      desktop's): `connect-src 'none'`, `form-action 'none'`, `base-uri
 *      'none'`, `frame-src 'none'`, scripts and styles inline only, images from `data:`/`blob:`,
 *      fonts from `data:`. No remote origin for anything: no CDN. A module
 *      cell's frame (`buildCellModuleFrameCsp`) adds only `blob:` and the
 *      cell's approved hosts. A page that loads code from a URL cannot run,
 *      and says so (`frameNetworkCodeRefusal`).
 *   3. One data path: the bridge. The page asks `window.synap.query(op,
 *      params)` (`CELL_BRIDGE_SDK`); the host answers ONLY a message whose
 *      source is that frame's window, ONLY an op in `CELL_BRIDGE_READ_OPS`,
 *      with ONLY that op's params (`pickBridgeParams`), and with the
 *      viewer's OWN session — the pod floors every read to what this viewer
 *      may see. The host stamps the lens (the page's space); the page never
 *      chooses it.
 *      A surface may DECLARE the reads it makes (`declared-reads.ts`, a
 *      subset of the table): the pod's one frame read door
 *      (`surfaces.frameRead`, Hub `POST /frame/read`) refuses a read outside
 *      it (`FRAME_READ_UNDECLARED`) whatever the host checked, and logs
 *      every call. Undeclared surfaces still read the whole table, logged.
 *      The host loop that applies these rules is here too, written once
 *      (`createCellBridgeHost`, `host.ts`): pod admin's and the desktop's
 *      HTML pages both run it, each with its own frame and read door.
 *      Each host is one LOAD of its frame (`read-load.ts`): every read it
 *      forwards carries the load's id and the read's depth, which the door
 *      logs; past `CELL_BRIDGE_DEFAULT_READ_BUDGET` the host warns once per
 *      load (observe only, nothing refused).
 *   4. Read-only for a PAGE. A host of a stored HTML page (pod admin's and
 *      the desktop's) refuses every `synap:mutate` (`CELL_BRIDGE_WRITE_REFUSED`).
 *      A MODULE frame (`module-frame.ts`, its host `frame-host.ts`) may ask
 *      the typed writes of `write-ops.ts` (create / update / delete an
 *      entity, create a relation); the host checks the payload, stamps the
 *      frame's identity and its own lens, and sends it to the pod's governed
 *      door, which decides (applied, proposed or denied).
 *   5. Nothing secret crosses: no token, no pod URL, no key is sent into the
 *      frame — only the answer to what the page asked.
 *   6. Opening an object: `window.synap.open(kind, id)` posts
 *      `synap:surface:open` with the object's kind and id only
 *      (`parseFrameOpen`, `frame-links.ts`); the host opens it through its own
 *      route table. No address crosses, in either direction.
 *   7. Tokens, when a host hands them in (the `tokens` option of
 *      `wrapHtmlForFrame`, built by `frameTokensCss`): the host's `--synap-*`
 *      values in the reader's theme, as the frame's first style; then the
 *      project's brand (the `brand` option, `frameTokensWithBrand`). A page
 *      that draws with the tokens also gets the themed base
 *      (`CELL_FRAME_THEMED_BASE`: the reader's surface, text colour and body
 *      font, at zero specificity so the author's own styles win).
 *   8. Context, when the host gives it (`window.synap.context()`,
 *      `surface-context.ts`, contract v3): the anchor, its space, project and
 *      goal, the host's filters, the brand, the locale and the theme. Plain
 *      contract data only (`parseSurfaceContext`): never a token or an address.
 *   9. Links, when a host asks (the `links` option of `wrapHtmlForFrame`,
 *      `frame-links.ts`). A clicked http(s) link does NOT navigate the frame:
 *      the frame posts `synap:navigate` and the host decides (`resolveFrameLink`):
 *      a console `/open/…` link in the reader's own tab, anything else in a new
 *      tab with `noopener`, nothing without a recent user activation. OFF by
 *      default: a host that does not handle the message keeps its frame as it
 *      was.
 *  10. Slides, when a host presents the page (`slides.ts`): the host posts
 *      `synap:slide:goto` with a slide's id, the SDK shows that `data-slide`
 *      element alone and answers `synap:slide:changed` (`parseFrameSlideChanged`).
 *      Only a position and an id cross.
 *
 * WHAT IT DOES NOT COVER (measured limits, not wishes)
 *   - A page can still LEAK what it read, through a URL: by navigating its
 *     OWN frame to an outside address (CSP has no navigation directive; the
 *     sandbox only stops navigating the host). A host can detect the frame
 *     leaving (a second `load`) and tear it down — after the request left.
 *     The link door (6) stops a CLICKED link from doing this; a script that
 *     assigns `location` itself still can.
 *     DNS prefetch and WebRTC are outside CSP in some browsers too.
 *   - What the page SHOWS is the author's: a page can present data falsely.
 *   - Writes from a page on this contract: none. The module-cell hosts
 *     above write through the pod's governed doors, never around them.
 */

export { CELL_BRIDGE_CONTRACT_VERSION } from "./contract-version.js";
export {
  COMMAND_BAR_SLOT,
  COMMAND_BAR_CONTEXT_FIELDS,
  COMMAND_BAR_MESSAGE_FIELDS,
  COMMAND_BAR_QUERY_MAX,
  FRAME_COMMAND_BAR_TYPE,
  FRAME_COMMAND_BAR_DISMISS_TYPE,
  FRAME_COMMAND_BAR_MESSAGE_TYPES,
  commandBarMessage,
  isCommandBarDismiss,
  isCommandBarMessage,
  parseCommandBarMessage,
  type CommandBarContext,
  type FrameCommandBarMessage,
  type FrameCommandBarDismissMessage,
} from "./command-bar.js";
export {
  POD_BRIDGE_CONTRACT,
  unmetRendererBundleRequirements,
} from "./bundle-requirements.js";
export {
  CELL_BRIDGE_BATCH_MAX,
  CELL_BRIDGE_LIST_PARAMS,
  CHAT_MESSAGES_FRAME_MAX_LIMIT,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_READ_OP_NAMES,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_MAX_SPACES,
  CELL_BRIDGE_PROJECT_MERGED_OPS,
  CELL_BRIDGE_PROJECT_REFUSED_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_POD_LENS_OPS,
  CELL_BRIDGE_POD_LENS_PARAM,
  CELL_BRIDGE_POD_LENS_VALUE,
  frameAsksPodLens,
  isCellBridgePodLensOp,
  CELL_BRIDGE_SPACE_READ_OPS,
  CELL_BRIDGE_VIEW_OFFSET_MAX,
  CELL_BRIDGE_VIEW_PAGE_MAX,
  cellBridgeListKeys,
  cellBridgeReadRefusal,
  cellBridgeViewPage,
  isCellBridgeReadOp,
  pickBridgeParams,
  projectPillarsAnswer,
  automationsListAnswer,
  automationRunsAnswer,
  automationTriggerSummary,
  automationGetAnswer,
  automationRunAnswer,
  playbookGetAnswer,
  capabilityGetAnswer,
  AUTOMATION_FRAME_MAX_NODES,
  AUTOMATION_FRAME_MAX_EDGES,
  AUTOMATION_FRAME_RECENT_RUNS,
  type AutomationRunFrameRow,
  playbooksListAnswer,
  playbookOutputKinds,
  playbookParamsAnswer,
  PLAYBOOK_FRAME_MAX_PARAMS,
  PLAYBOOK_FRAME_MAX_OPTIONS,
  type PlaybookParamFrame,
  searchRecordsAnswer,
  entitiesRecentAnswer,
  commandsListAnswer,
  queryUnderstandAnswer,
  QUERY_UNDERSTAND_MAX_TYPES,
  type QueryUnderstandingFrame,
  intelligenceCommandsAnswer,
  INTELLIGENCE_COMMANDS_FRAME_MAX,
  INTELLIGENCE_COMMAND_PREVIEW_CHARS,
  type IntelligenceCommandFrame,
  type IntelligenceCommandInputFrame,
  askAnswerAnswer,
  ASK_ANSWER_MAX_SOURCES,
  type AskSourceFrame,
  COMMAND_BAR_MAX_ROWS,
  COMMANDS_FRAME_MAX,
  SEARCH_RECORDS_COLLECTIONS,
  type SearchRecordFrame,
  type RecentEntityFrame,
  type CommandFrame,
  surfacesOfAnswer,
  connectionsListAnswer,
  capabilitiesListAnswer,
  spaceHealthAnswer,
  podForecastsAnswer,
  POD_FORECAST_MAX_POINTS,
  POD_FORECAST_MAX_EVENTS,
  type PodForecast,
  type PodForecastGap,
  type PodForecastLevel,
  type PodForecastPoint,
  type PodForecastEvent,
  type PodForecastsAnswer,
  podHealthAnswer,
  POD_HEALTH_MAX_SAMPLE,
  POD_HEALTH_TREND_DAYS,
  POD_HEALTH_MAX_METRICS,
  type PodHealthAnswer,
  type PodHealthIndexAnswer,
  type PodHealthSectionAnswer,
  type PodHealthMetric,
  type PodHealthSample,
  type PodHealthMark,
  type PodHealthMetricMark,
  type AutomationFrameRow,
  type CapabilitiesListAnswer,
  type CellBridgeBatchAnswer,
  type CellBridgeBatchItem,
  type CellBridgeProjectAnswer,
  type CellBridgeProjectFilterMode,
  type CellBridgeProjectSpaceAnswer,
  type ConnectionsListAnswer,
  type ConnectionsListParts,
  type ConnectionsListUnavailable,
  type SpaceHealthAnswer,
  type SpaceHealthCheck,
  type SpaceHealthEvidence,
  type SpaceHealthFinding,
  type SpaceHealthTier,
  type CellBridgeParamValue,
  type CellBridgeReadOp,
  CELL_BRIDGE_SYNAP_ONLY_READ_OPS,
  isCellBridgeSynapOnlyReadOp,
} from "./read-ops.js";
export {
  CELL_BRIDGE_ANY_VALUE,
  CELL_BRIDGE_DECLARED_MAX,
  CELL_BRIDGE_PUBLISHABLE_READ_OPS,
  FRAME_READ_UNDECLARED,
  describeDeclaredRead,
  isReadDeclared,
  parseDeclaredReads,
  parseDeclaredWrites,
  publishedReadRefusal,
  storedDeclaredReads,
  type CellBridgeDeclaredRead,
  type CellBridgeDeclaredReads,
  type CellBridgeDeclaredWrite,
  type CellBridgeDeclaredWrites,
} from "./declared-reads.js";
export {
  DATA_KINDS_AT_REST,
  DATA_KINDS_MAX_KINDS,
  DATA_KINDS_MAX_LINKS,
  DATA_MAP_MAX_NODES,
  ENGINE_MAP_EVERY,
  ENGINE_MAP_FAMILY_HUE,
  ENGINE_MAP_MAX_EDGES,
  ENGINE_MAP_MAX_PER_TYPE,
  ENGINE_MAP_MAX_STAGES,
  ENGINE_MAP_MAX_STEPS,
  ENGINE_MAP_MAX_TOOLS,
  ENGINE_MAP_MAX_WRITES,
  ENGINE_MAP_PERSON_EVENT,
  KINDS_MAP_MAX_KINDS,
  KINDS_MAP_MAX_LINKS,
  MAP_HOST_SELECTS,
  MAP_SELECTION_META_KEY,
  MAP_SELECTION_TYPES,
  dataKindsAnswer,
  dataKindsDrawn,
  dataMapAnswer,
  engineMapAnswer,
  engineMapEventId,
  engineMapFamilyColor,
  engineMapEveryOf,
  engineMapTriggerOf,
  engineMapWhenWords,
  hostShowsMapSelection,
  kindsMapAnswer,
  mapSelectionMeta,
  mergeEngineMaps,
  parseMapSelection,
  RELATIONS_FROM_PAGE_MAX,
  relationsFromAnswer,
  type RelationsFromAnswer,
  type RelationsFromEdge,
  type DataKindsAnswer,
  type DataKindsKind,
  type DataKindsLink,
  type DataMapAnswer,
  type DataMapEdge,
  type DataMapNode,
  type EngineMapAnswer,
  type EngineMapEdge,
  type EngineMapEvery,
  type EngineMapNode,
  type EngineMapNodeType,
  type EngineMapParts,
  type EngineMapRuns,
  type EngineMapStage,
  type EngineMapStep,
  type EngineMapTrigger,
  type EngineMapTriggerType,
  type KindsMapAnswer,
  type KindsMapKind,
  type KindsMapLink,
  type KindsMapParts,
  type MapSelection,
  type MapSelectionType,
} from "./graph-maps.js";
export {
  ENGINE_AUTONOMY,
  ENGINE_FAILS_OFTEN_MIN,
  ENGINE_FAILS_OFTEN_SHARE,
  ENGINE_MAX_CREATES,
  ENGINE_PRODUCES,
  ENGINE_RIVER_WHEN,
  classifyEngineFlow,
  engineAttentionOf,
  engineRiverBoxWords,
  engineRiverColumnWords,
  engineRiverCreatedKinds,
  engineRiverFoldCopies,
  engineRiverKeyOf,
  engineRiverMembers,
  engineRiverModel,
  engineRiverPickHoldsPerson,
  engineRiverPickId,
  engineRiverWhenOf,
  parseEngineRiverPick,
  type EngineAutonomy,
  type EngineFlowClass,
  type EngineProduces,
  type EngineRiverBand,
  type EngineRiverBox,
  type EngineRiverColumn,
  type EngineRiverModel,
  type EngineRiverPick,
  type EngineRiverWhen,
} from "./engine-river.js";
export {
  ENTITIES_WINDOW_FRAME_MAX_LIMIT,
  EVENTS_WINDOW_DEFAULT_LIMIT,
  EVENTS_WINDOW_INTENT_PHASES,
  EVENTS_WINDOW_MAX_LIMIT,
  TIME_READ_CAPS,
  TIME_READ_MAX_DAYS,
  happenedDefaultSince,
  happenedWindowMaxDays,
  happenedWiderWith,
  type HappenedWindowScope,
  decodeEventsWindowCursor,
  encodeEventsWindowCursor,
  entitiesWindowAnswer,
  eventsWindowAnswer,
  timeCapRefusal,
  timeWindowProblem,
  type EntitiesWindowAnswer,
  type EntitiesWindowItem,
  type EntitiesWindowMatch,
  type EntitiesWindowSpanEnd,
  type EventsWindowActor,
  type EventsWindowAnswer,
  type EventsWindowItem,
} from "./time-reads.js";
export {
  GRAPH_SKELETON_MAX_LINKS,
  GRAPH_SKELETON_MAX_NODES,
  GRAPH_SKELETON_TITLE_MAX,
  GRAPH_SKELETON_VERSION_MAX,
  GRAPH_SKELETON_ANSWER_MAX_CHARS,
  WHOLE_GRAPH_CELL,
  graphSkeletonAnswer,
  isWholeGraphCellKey,
  graphSkeletonTitle,
  parseGraphSkeleton,
  type GraphSkeletonAnswer,
  type GraphSkeletonEntityRow,
  type GraphSkeletonNodes,
  type GraphSkeletonParts,
  type GraphSkeletonRead,
  type GraphSkeletonRelationRow,
  type GraphSkeletonUnchanged,
} from "./graph-skeleton.js";
export {
  WORK_GRAPH_FRAME_EDGE_KINDS,
  WORK_GRAPH_FRAME_MAX_GOALS,
  WORK_GRAPH_FRAME_MAX_SESSIONS,
  WORK_GRAPH_FRAME_SECTIONS,
  WORK_GRAPH_FRAME_TITLE_MAX,
  workGraphFrameAnswer,
  type WorkGraphFrameAnswer,
  type WorkGraphFrameEdge,
  type WorkGraphFrameEdgeKind,
  type WorkGraphFrameExtras,
  type WorkGraphFrameGoal,
  type WorkGraphFrameSection,
  type WorkGraphFrameSectionKey,
  type WorkGraphFrameSession,
  type WorkGraphFrameWindow,
} from "./work-graph.js";
export { BOARD_FRAME_READS } from "./board-reads.js";
export {
  CELL_BRIDGE_WRITE_REFUSED,
  cellBridgeUnknownOp,
  parseCellBridgeMessage,
  type CellBridgeFrameMessage,
  type CellBridgeHostMessage,
} from "./protocol.js";
export {
  CELL_FRAME_CSP_DIRECTIVES,
  CELL_FRAME_MAX_BYTES,
  CELL_FRAME_SANDBOX,
  CELL_FRAME_THEMED_BASE,
  FRAME_TOKEN_PREFIX,
  buildCellFrameCsp,
  buildCellModuleFrameCsp,
  cellFrameHeadBlock,
  frameTokensCss,
  frameUsesTokens,
  htmlByteLength,
  wrapHtmlForFrame,
  type CellFrameOptions,
} from "./frame.js";
export {
  FRAME_TOKEN_GUESSES,
  FRAME_TOKEN_NAMES,
  MAX_UNKNOWN_FRAME_TOKENS,
  isFrameTokenName,
  nearestFrameToken,
  unknownFrameTokens,
  type UnknownFrameToken,
} from "./frame-token-names.js";
export {
  CELL_FRAME_LINK_DOOR,
  FRAME_NAVIGATE_TYPE,
  FRAME_OPEN_KINDS,
  FRAME_OPEN_SLUG,
  FRAME_OPEN_SLUG_KINDS,
  FRAME_SURFACE_OPEN_TYPE,
  frameExternalLink,
  parseFrameNavigate,
  parseFrameOpen,
  resolveFrameLink,
  type FrameExternalLink,
  type FrameLinkAction,
  type FrameNavigateMessage,
  type FrameOpenKind,
  type FrameOpenMessage,
  type FrameOpenSlugKind,
} from "./frame-links.js";
export {
  FRAME_MODULE_GET_TYPE,
  FRAME_MODULE_MESSAGE_TYPES,
  FRAME_MODULE_TIMEOUT_MS,
  FRAME_MODULE_TYPE,
  parseFrameModuleAnswer,
  parseFrameModuleRequest,
  type FrameModuleAnswer,
  type FrameModuleRequest,
} from "./frame-modules.js";
export {
  CELL_FRAME_HOTKEY_SCRIPT,
  FRAME_HOTKEY_COMMAND_BAR,
  FRAME_HOTKEY_TYPE,
  FRAME_HOTKEYS,
  isCommandBarChord,
  parseFrameHotkey,
  type FrameHotkey,
  type FrameHotkeyMessage,
  type HotkeyEventLike,
} from "./frame-hotkeys.js";
export { frameExternalOrigins } from "./external-origins.js";
export {
  frameEsmShAt,
  frameMarkupLoads,
  frameModuleLoads,
  frameNetworkAssetsNotice,
  frameNetworkCodeRefusal,
  frameNetworkLoads,
  frameUrlHost,
  frameUrlIsInline,
  frameUrlIsNetwork,
  type FrameLoad,
  type FrameLoadKind,
  type FrameNetworkLoads,
} from "./network-loads.js";
export {
  FRAME_CONTEXT_RESULT_TYPE,
  FRAME_CONTEXT_TYPE,
  FRAME_NO_CONTEXT,
  SURFACE_CONTEXT_FIELDS,
  SURFACE_CONTEXT_MAX_BRAND_CHARS,
  SURFACE_CONTEXT_MAX_FILTERS_CHARS,
  SURFACE_CONTEXT_MAX_SPACES,
  brandFrameCss,
  frameTokensWithBrand,
  parseSurfaceContext,
  surfaceContextInitFields,
  type BrandFrameDeclarations,
  type SurfaceContext,
  type SurfaceContextAnchor,
  type SurfaceContextBrand,
} from "./surface-context.js";
export {
  CELL_BRIDGE_MAX_ANSWER_CHARS,
  CELL_BRIDGE_ANSWER_MAX_CHARS_BY_OP,
  cellBridgeAnswerCap,
  CELL_BRIDGE_MAX_IN_FLIGHT,
  cellBridgeAnswer,
  cellBridgeContextAnswer,
  cellBridgeErrorText,
  cellBridgeFailure,
  createCellBridgeHost,
  type CellBridgeEventLike,
  type CellBridgeHostOptions,
  type CellBridgeTarget,
} from "./host.js";
export {
  CELL_BRIDGE_ERROR_CODES,
  cellBridgeErrorCode,
  isCellBridgeErrorCode,
  type CellBridgeErrorCode,
} from "./error-codes.js";
export {
  CELL_BRIDGE_DEFAULT_READ_BUDGET,
  FRAME_READ_LOAD_ID_MAX_CHARS,
  FRAME_READ_MAX_DEPTH,
  createFrameLoadMeter,
  createLoadTracker,
  frameLoadOverBudget,
  mintFrameLoadId,
  sanitizeFrameReadLoad,
  type CellBridgeReadLoad,
  type FrameLoadRead,
  type FrameLoadTracker,
} from "./read-load.js";
export { CELL_BRIDGE_SDK } from "./sdk.js";
export {
  CELL_FRAME_CHANNEL_SCRIPT,
  FRAME_CHANNEL_MAX_QUEUED,
  FRAME_CHANNEL_READY_TYPE,
  FRAME_HELLO_TYPE,
  acceptFrameHello,
  frameReplyTo,
  isFrameHello,
  postToFrame,
  resetFrameChannel,
  type CellBridgePort,
  type FrameHelloEventLike,
} from "./frame-channel.js";
export {
  FRAME_SLIDE_ATTRIBUTE,
  FRAME_SLIDE_CHANGED_TYPE,
  FRAME_SLIDE_GOTO_TYPE,
  frameSlideGoto,
  parseFrameSlideChanged,
  type FrameSlideChangedMessage,
  type FrameSlideGotoMessage,
} from "./slides.js";
export { narrowHomeToSpace } from "./home-lens.js";
export {
  FRAME_BLOB_URLS_SCRIPT,
  FRAME_IMPORT_MAP_SCRIPT,
  FRAME_INIT_QUEUE_SCRIPT,
} from "./frame-scripts.js";
export { SYNAP_VIEW_SDK, SYNAP_WIDGET_SDK } from "./frame-sdks.js";
export {
  CELL_FRAME_MOUNT_TIMEOUT_MS,
  CELL_FRAME_READY_TIMEOUT_MS,
  CELL_MODULE_FRAME_SANDBOX,
  FRAME_KIT_LAYER_EMBEDDING,
  buildCellModuleFrameSrcdoc,
  cellModuleFrameKit,
  cellModuleHostModulesRefusal,
  cellModuleKitLayerSource,
  cellModuleKitLayers,
  cellModuleNeedsJsxDev,
  cellModuleNeedsKit,
  cellModuleNeedsKitWith,
  cellModuleNetworkRefusal,
  utf8ToBase64,
  type CellFrameHostModules,
  type CellFrameInitContext,
  type CellFrameModuleInputs,
  type CellFrameQueryHint,
  type CellFrameWorkspaceScope,
  type CellModuleFrameInput,
  type CellModuleFrameKit,
} from "./module-frame.js";
export {
  CELL_PRESENTATIONS,
  CELL_PRESENTATION_CONFIG_KEY,
  cellPresentation,
  parseCellPresentation,
  type CellPresentation,
} from "./cell-presentation.js";
export {
  CELL_FRAME_HOST_INSET_MAX_PX,
  CELL_FRAME_PAGE_INIT_FIELDS,
  CELL_FRAME_PLACEMENTS,
  pageCellInitFields,
  parseCellFrameHostInset,
  parseCellFramePlacement,
  type CellFrameHostInset,
  type CellFramePlacement,
} from "./page-cell.js";
export {
  CELL_FRAME_INPUTS,
  CELL_FRAME_INPUTS_CONFIG_KEY,
  CELL_FRAME_PROPOSED_CONTENT_FORMATS,
  CELL_FRAME_PROPOSED_OPS,
  CELL_FRAME_PROPOSED_WRITE_REFUSED,
  cellDeclaresInput,
  parseCellFrameInputs,
  proposedDocumentCreate,
  readCellFrameProposed,
  type CellFrameInput,
  type CellFrameProposed,
  type CellFrameProposedContent,
  type CellFrameProposedContentFormat,
  type CellFrameProposedField,
  type CellFrameProposedOp,
} from "./proposed-input.js";
export {
  CELL_FRAME_ERROR_REASONS,
  CELL_FRAME_MAX_ERROR_CHARS,
  CELL_FRAME_MAX_HEIGHT,
  CELL_FRAME_MAX_TOAST_CHARS,
  parseCellFrameMessage,
  type CellFrameErrorReason,
  type CellFrameHostMessage,
  type CellFrameNavigationTarget,
  type CellFrameSurfaceRequest,
} from "./messages.js";
export {
  CELL_BRIDGE_ACT_OP,
  CELL_BRIDGE_MAX_PROPERTIES_CHARS,
  CELL_BRIDGE_MAX_PROPERTY_KEYS,
  CELL_BRIDGE_MAX_WRITE_STRING,
  CELL_BRIDGE_MAX_WRITE_TEXT,
  CELL_BRIDGE_PERSON_WRITE_OPS,
  CELL_BRIDGE_WRITE_NEEDS_TYPE,
  CELL_BRIDGE_WRITE_ONE_OF,
  CELL_BRIDGE_WRITE_OPS,
  CELL_BRIDGE_WRITE_OP_NAMES,
  cellBridgeUnknownWrite,
  cellBridgeWriteRefusal,
  CREATE_RULE_FRAME_SCOPES,
  CREATE_RULE_NEEDS_SPACE,
  createRuleFrameScope,
  commandArgumentValues,
  SESSION_START_PROPOSED,
  RUN_COMMAND_MAX_ARGUMENTS,
  type CreateRuleFrameScopeKind,
  cellMayAct,
  isCellBridgePersonWriteOp,
  isCellBridgeWriteOp,
  pickBridgeFields,
  pickBridgeWritePayload,
  type CellBridgeFieldRule,
  type CellBridgeFieldValue,
  type CellBridgeFieldsOf,
  type CellBridgeJsonValue,
  type CellBridgeMutateResult,
  type CellBridgeWriteOp,
  type CellBridgeWritePayload,
} from "./write-ops.js";
export {
  CELL_FRAME_NO_ACTS,
  CELL_FRAME_NO_READS,
  CELL_FRAME_NO_WRITES,
  createCellFrameHost,
  type CellFrameHostOptions,
  type CellFrameIdentity,
  type CellFrameLens,
  type CellFrameStatus,
  type CellFrameWriteRequest,
} from "./frame-host.js";
export {
  CELL_FRAME_REVIEW_SANDBOX,
  CELL_FRAME_REVIEW_WRITE_REFUSED,
  cellFrameReviewRead,
  cellFrameSandbox,
  type CellFrameReview,
  type CellFrameSampleRead,
} from "./review-mode.js";
export {
  CELL_BRIDGE_LIVE_OPS,
  CELL_BRIDGE_LIVE_OP_NAMES,
  FRAME_ROOM_AWARENESS_TYPE,
  FRAME_ROOM_CLOSE_TYPE,
  FRAME_ROOM_MAX_CLIENT_ID,
  FRAME_ROOM_MAX_HOST_UPDATE_BYTES,
  FRAME_ROOM_MAX_PRESENCE_CHARS,
  FRAME_ROOM_MAX_PRESENCE_PER_SECOND,
  FRAME_ROOM_MAX_UPDATE_BYTES,
  FRAME_ROOM_MAX_WRITEBACK_CHARS,
  FRAME_ROOM_MESSAGE_TYPES,
  FRAME_ROOM_OP,
  FRAME_ROOM_OPEN_TYPE,
  FRAME_ROOM_PRESENCE_TYPE,
  FRAME_ROOM_PROTOCOL_VERSION,
  FRAME_ROOM_READ_REASONS,
  FRAME_ROOM_REFUSALS,
  FRAME_ROOM_SOURCE,
  FRAME_ROOM_STATE_TYPE,
  FRAME_ROOM_UPDATE_TYPE,
  FRAME_ROOM_WRITEBACK_TYPE,
  FRAME_ROOM_WRITE_REFUSALS,
  FRAME_ROOM_WRITTEN_TYPE,
  createFrameRoomPresenceGate,
  declaresFrameRoom,
  isCellBridgeLiveOp,
  parseFrameRoomMessage,
  parseHostRoomMessage,
  type CellBridgeLiveOp,
  type FrameRoomCursor,
  type FrameRoomFrameMessage,
  type FrameRoomHostMessage,
  type FrameRoomJson,
  type FrameRoomParse,
  type FrameRoomReadReason,
  type FrameRoomRefusal,
  type FrameRoomState,
  type FrameRoomWriteRefusal,
} from "./live-room.js";
export {
  FRAME_CHAT_SEND_OP,
  FRAME_TURN_CANCEL_TYPE,
  FRAME_TURN_DONE_TYPE,
  FRAME_TURN_EVENT_KINDS,
  FRAME_TURN_EVENT_TYPE,
  FRAME_TURN_FAILED_TYPE,
  FRAME_TURN_FAILURES,
  FRAME_TURN_MAX_EVENT_CHARS,
  FRAME_TURN_MAX_REQUEST_ID_CHARS,
  FRAME_TURN_MAX_TEXT_CHARS,
  FRAME_TURN_MESSAGE_TYPES,
  FRAME_TURN_PROTOCOL_VERSION,
  FRAME_TURN_SEND_TYPE,
  cellMaySendChat,
  createFrameTurnStreamReader,
  declaresChatSend,
  frameTurnEventOf,
  frameTurnFailureOfStatus,
  parseFrameTurnMessage,
  parseHostTurnMessage,
  type FrameTurnEvent,
  type FrameTurnEventKind,
  type FrameTurnFailure,
  type FrameTurnFrameMessage,
  type FrameTurnHostMessage,
  type FrameTurnParse,
} from "./chat-turn.js";
export {
  CHAT_MENTIONABLES_DEFAULT_LIMIT,
  CHAT_MENTIONABLES_MAX_LIMIT,
  CHAT_MENTIONABLES_MAX_QUERY_CHARS,
  CHAT_MENTIONABLE_KINDS,
  CHAT_MENTION_KINDS,
  CHAT_REFERENCE_KINDS,
  CHAT_SEARCH_FRAME_MAX_LIMIT,
  FRAME_CHAT_MARK_READ_OP,
  FRAME_CHAT_MESSAGE_TYPES,
  FRAME_CHAT_PROTOCOL_VERSION,
  FRAME_CHAT_READ_DONE_TYPE,
  FRAME_CHAT_READ_TYPE,
  cellMayMarkRead,
  declaresChatMarkRead,
  parseFrameChatMessage,
  parseHostChatMessage,
  type ChatChannelPlace,
  type ChatChannelPlacePart,
  type ChatMentionable,
  type ChatMentionableKind,
  type ChatMentionablesAnswer,
  type FrameChatFrameMessage,
  type FrameChatHostMessage,
  type FrameChatParse,
} from "./chat-room.js";
