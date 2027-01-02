/**
 * The contract version moves with the op tables and the frame's context:
 * changing what an op carries, or what `context()` answers, without bumping
 * `CELL_BRIDGE_CONTRACT_VERSION` turns this red, so a bundle that needs the
 * change can say so (and an older pod holds it).
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BLOCK_ACTION_SLUGS } from "../actions/index.js";
import {
  CELL_BRIDGE_CONTRACT_VERSION,
  CELL_BRIDGE_ERROR_CODES,
  CELL_BRIDGE_LIST_PARAMS,
  COMMAND_BAR_CONTEXT_FIELDS,
  COMMAND_BAR_MESSAGE_FIELDS,
  COMMAND_BAR_PAGE_FIELDS,
  COMMAND_BAR_PAGES_MAX,
  COMMAND_BAR_HOST_ITEM_FIELDS,
  COMMAND_BAR_HOST_ITEMS_MAX,
  FRAME_COMMAND_BAR_MESSAGE_TYPES,
  CELL_FRAME_INPUTS,
  CELL_FRAME_PROPOSED_DECISIONS,
  CELL_FRAME_PAGE_INIT_FIELDS,
  CHAT_MENTIONABLE_KINDS,
  FRAME_CHAT_MESSAGE_TYPES,
  FRAME_CHAT_PROTOCOL_VERSION,
  CELL_FRAME_PROPOSED_CONTENT_FORMATS,
  CELL_FRAME_PROPOSED_OPS,
  CELL_BRIDGE_LIVE_OPS,
  CELL_BRIDGE_EDITOR_POD_LENS_OPS,
  CELL_BRIDGE_POD_LENS_OPS,
  CELL_BRIDGE_SPACE_NARROW_OPS,
  MAP_SELECTION_TYPES,
  CELL_BRIDGE_PROJECT_FILTER_OPS,
  CELL_BRIDGE_PROJECT_SPACE_OPS,
  CELL_BRIDGE_READ_OPS,
  CELL_BRIDGE_WRITE_OPS,
  CELL_BRIDGE_WRITE_WAIT_MS,
  SEND_LINE_TARGET_KINDS,
  isCellBridgeSynapOnlyReadOp,
  FRAME_CONTEXT_RESULT_TYPE,
  FRAME_OPEN_KINDS,
  FRAME_OPEN_SLUG_KINDS,
  FRAME_CONTEXT_TYPE,
  FRAME_KIT_LAYER_EMBEDDING,
  FRAME_BASE_KIT_MIN_CONTRACT,
  FRAME_MODULE_BASE_KIT,
  FRAME_MODULE_MESSAGE_TYPES,
  FRAME_ROOM_MESSAGE_TYPES,
  FRAME_DICTATION_MESSAGE_TYPES,
  FRAME_DICTATE_ACTIONS,
  FRAME_DICTATION_STATES,
  FRAME_DICTATED_STATES,
  FRAME_DICTATED_REASONS,
  FRAME_DICTATED_MAX,
  declaresFrameDictation,
  FRAME_ROOM_PROTOCOL_VERSION,
  FRAME_TURN_MESSAGE_TYPES,
  FRAME_TURN_PROTOCOL_VERSION,
  FRAME_TURN_SEND_FIELDS,
  FRAME_ROOM_EVENT_KINDS,
  FRAME_ROOM_EVENT_PROTOCOL_VERSION,
  FRAME_ROOM_EVENT_TYPE,
  SURFACE_CONTEXT_FIELDS,
  CELL_BRIDGE_PERSON_ONLY_READ_OPS,
  ENTITY_AGGREGATE_FNS,
  FRAME_CONNECT_SOURCE_KIND,
  parseFrameOpen,
} from "./index.js";
import {
  ENGINE_PAGE_DEFAULT_SLOTS,
  HOST_SLOT_DEFAULT_SLOTS,
  RENDERER_BUNDLE_KIT_LAYER,
  RENDERER_BUNDLE_MAX_KIT_LAYERS,
  RENDERER_BUNDLE_MAX_PACK_BYTES,
  RENDERER_BUNDLE_MAX_VIEW_BYTES,
} from "../renderables/renderer-bundle.js";

/**
 * sha256 of the contract's shape at each version (only the current one is
 * checked). Up to 2 the shape was the op tables alone; from 3 it is the op
 * tables, the context's fields and the context messages; from 6 also the
 * live ops, the room messages and their version, and the kit layer name;
 * from 8 also the ops read across a project's spaces, the list params and
 * the kinds a frame may open; from 9 also the inputs a cell may declare and
 * the ops of a proposed state; from 11 also the formats of a proposed body;
 * from 12 also the module door's messages; from 13 also the most kit layers
 * a bundle may carry; from 16 also the engine page defaults; 17 adds the
 * pod's maps (`kinds.map`, `data.map`, `engine.map`) to the op table; 18
 * adds the project filter (`CELL_BRIDGE_PROJECT_FILTER_OPS`); 19 adds
 * `data.kinds`; 20 adds `graph.skeleton`; 21 adds `work.graph`; from 22
 * also the host slots, the command bar's messages and its context's fields;
 * 23 adds the block action (`act`) and one question of a session
 * (`sessions.ask`).
 * 24 adds the runs (`run_playbook`, `run_capability`), `ask.answer` and
 * four open kinds; 25 changes `engine.map`'s answer and the map
 * selection's types, not the tables: its shape is 24's.
 * 26 adds how a frame embeds its kit layers (`kitLayerEmbedding`) and a
 * twelve-layer cap. 27 changes `engine.map`'s answer (a trigger's `label`),
 * not the tables: its shape is 26's;
 * 28 adds `pod.health`.
 * 29 adds the count door (`entities.count`) and its list params.
 * 30 adds the id lists (`ids` on `entities.get` and `graph.of`,
 * `automationIds` on `automations.runs`).
 * 31 adds the block actions the host knows (`blockActions`: `answer-ask`,
 * `set-project-icon`, `set-space-icon`) to the shape: a bundle that sends
 * `set-space-icon` needs a pod that has it.
 * 32 adds `relations.from` and its list param `sourceIds`.
 * 33 adds the time reads `events.window` and `entities.window` and the list
 * params `subjectIds`, `types` and `subjectTypes`.
 * 34 adds the channel reads `chat.channel`, `chat.messages` and
 * `chat.members`, the live op
 * `chat.send` and its turn messages (`turn`), and the two size limits
 * (`maxViewBytes`, `maxPackBytes`).
 * 35 was never released (backend#2016 landed as 38).
 * 36 adds `proposals.get`, the block actions `approve-proposal` and
 * `reject-proposal`, and from 36 also the bridge's error codes
 * (`CELL_BRIDGE_ERROR_CODES`).
 * 37 adds `chat.channel`'s `includePlace`, the reads `chat.mentionables`
 * and `chat.search`, the list param `kinds`, the live op `chat.markRead`,
 * and from 37 also the page cell's init fields (`pageInit`), the read-mark
 * messages (`chat`) and the kinds the composer's menus name
 * (`mentionableKinds`).
 * 38 adds the command bar's show message fields (`commandBarMessage`:
 * `open`, `context` and the handed words `query`).
 * 39 adds the palette brain's reads (`search.records` `viewTypes` and its
 * list param, `query.understand`, `intelligence.commands`), its writes
 * (`start_session`, `create_rule`, `run_command`) and the open kinds
 * `channel` and `project`; from 39 also the reads a command bar's host may
 * stamp pod-wide (`podLensOps`) and the kinds a frame opens by slug
 * (`openSlugKinds`).
 * 40 adds `data.spaces` and the `space` param of `data.kinds` and
 * `data.map`; from 40 also the ops a frame narrows to one space
 * (`spaceNarrowOps`) and the map selection's types (`mapSelectionTypes`).
 * 41 adds the show message's `pages` (`commandBarMessage`) and from 41 also a
 * page's fields and the most pages a show carries (`commandBarPage`).
 * 42 changes `engine.map`'s answer (each automation's `autonomy`, `produces`,
 * `creates`) and adds the `river` map selection (`mapSelectionTypes`).
 * 43 changes `sessions.get`'s answer (`process`), not the tables: its
 * shape is 42's.
 * 46 adds the live room's host message (`roomEvent`: its version, its type
 * and its kinds, `room-events.ts`); 44 and 45 were held for lanes E and R1
 * and never released.
 * 48 lets a frame ask the module door for the base kit, and the shared frame
 * host stamps the contract it answers on every init (`baseKit`:
 * the module's name, the first contract that serves it, `hostContract`).
 * 47 was never released (held for lane E, which landed as 49).
 * 49 adds the read `sessions.room` and the block action `stop-session`.
 * 50 adds the room's doors: the reads `chat.reactions` (and its list param
 * `messageIds`), `chat.branches`, `chat.proposals`, `chat.slashables`,
 * `users.me`, `files.image`, `chat.channel`'s `includeBranches`, the room's
 * block actions and `attest-ask`, the write `attach_file` and the open
 * kinds `run` and `agent`.
 * 51 adds the palette door, the read `palette.search` (one of the pod-wide
 * lens ops and of the ops a project's page reads once).
 * 52 adds the command bar's dictation (its messages, `commandBar`, and the
 * show's `dictation`, `commandBarMessage`).
 * 53 adds a send's fields (`turnSend`: `channelId` and `newConversation`,
 * a frame's new conversation).
 * 54 adds the input `proposed-edit` (`inputs`) and, from 54, the decision
 * words an edit's frame posts (`proposedDecisions`).
 * 55 is the view narrow (its params live in the read ops already hashed).
 * 57 adds a microphone for any module frame (`dictation`: the three
 * messages, the actions, states, reasons and the text's limit, and the live
 * op `dictate`, which `live` already carries).
 * 58 adds the reads of the command bar at rest (`attention.needsYouCount`,
 * `resources.recentOpened`, `launcher.get`).
 * 59 adds the show message's `items`, the frame's item message and from 59
 * also an item's fields and the most items a show carries (`commandBarItem`).
 * 60 adds what a board places: the reads `cellInstances.get` and `page.read`,
 * and the error code `ANSWER_TOO_LARGE`.
 * 61 adds the relation types (`relations.types`).
 * 62 adds a live source (`source.live`, `source.image`) and from 62 also the
 * reads a person alone makes and the target "connect a source" (`liveSource`).
 * 63 adds the open questions for the viewer (`sessions.openAsks`).
 * 64 adds the init's `besideKinds` and an open's `placement: "side"`, not the
 * tables: its shape is 63's.
 * 65 adds one number over a kind's records (`entities.aggregate`).
 * 66 adds a deck edited by hand (`slides.get`, `save_slides`).
 * 67 adds the picture of an HTML page (`documents.picture`).
 * 68 adds a document's comment threads (`comments.threads`).
 * 69 adds where a typed line could be sent and what the command bar keeps
 * (`palette.route`, `capture_text`, `keep_link`).
 * 70 adds `entities.aggregate`'s `count`, and from 70 also the aggregate's
 * fns (`aggregateFns`).
 * 71 adds the ordered members of a record (`relations.members`).
 * 72 adds the line the bar sends into a conversation (`sendLine.preview`,
 * `send_line`).
 * 73 adds a page edited by hand (`pageLayout.get`, `save_page`).
 * 74 adds `type` to `relations.members` (a list made by hand).
 * 75 adds one image of a markdown document (`documents.image`).
 * 76 adds what the bar makes (`create_document`, `create_view`).
 * 79 adds the error codes `UNAUTHORIZED`, `TOO_MANY_REQUESTS`, `UNREACHABLE`.
 * 81 adds what a run made, for its playbook's own page (`run.made`).
 */
const RECORDED_SHAPES: Record<number, string> = {
  2: "8e24b5185ac8d9d03739fc7af589ec8801e6f9da758a4125a7fd1c2dcb87b70b",
  3: "bb0cb24f896deb40614855a370d227a32114bfd2b2690a0a90ba4af2ea6f75c4",
  4: "b8670c8df5a85e7e03437e995b314af9346bbd25a1d2675bab86b19d367e9fdf",
  5: "ef43a8dca667fcd23c16fd46ad6ac55387be49a94d9e80cea9388e83076d0332",
  6: "3e303991451ec4f9c24072968a1ab6c8edfa308078cc12256aa17ec3d5025454",
  7: "78caea9c4841c495824574a924f236a78d8665d4134a779639121cf6bcc7f7c7",
  8: "fadd33b7210fbd1d313a9a37b533caf4444da02bc22ada460ace89c8258129ff",
  9: "4e4930fed49a81ebe86ac79af39d66d1e24854520dca9132bf58a88d4baba70e",
  10: "1f5fa27770c02ca9a750ee0a3fe97b12109f45e67c9547304dba2abf58f3b6d6",
  11: "5de02e5f7c861b1dbce6a488a28043e81bff75234a40c7e4e5f4c5a6e8bef71e",
  12: "f56d1e7dcac4ce907b9869923ef238af2419e6a4daf90d17513137e7d88e9c3e",
  13: "f309e5828c4b552782e6c0efc5b393e27eb0af9a679f71bbbe69d7dcda6d01a7",
  14: "623798f004bba8b2bf3876fd02a48a53d8e54ec276e92357a000b7b1d77d95cc",
  15: "0a62a64b8f30a2730867155f73b48897a0a85552f84ed10703e4b27b39e357c6",
  16: "53567ec9649b54c555825de1c5cf5fe51759d18b1354b60e6af4731ad15f3c1f",
  17: "5dd3ca8d681943d1932ddd4b42fa72293b68f5429fb7d932c7222c80c8a542d8",
  18: "6cad8f27b96c6479f13111350b3ca8203f194befeffc9503ccd55ef79a845647",
  19: "6680cd787d12b6ffc19d0f84e6b987e3fa3747ca5999fd47068d90e0bc8ccb95",
  20: "df5e39240433747b6fc4d494d41ce26103818a1aa7ac7dcaecd0965b33185332",
  21: "86eb5d569238d89771de981512fce8aa17be82a9cdd70ebdc60cd2ae780167fe",
  22: "06b6d4dbb9d38cf9c4250ce5fc04540eae50740d1a1e7909dbc95929158c8752",
  23: "dde3e57d6605fd38e3a6027613ab207b1bc1862a8fcdbc1fecd13f3ddbcb4543",
  24: "d46eb4af6ebc15db70dd1d57e7e4a401ebf73038cec6a1ad0ddb30b8d21ca201",
  25: "d46eb4af6ebc15db70dd1d57e7e4a401ebf73038cec6a1ad0ddb30b8d21ca201",
  26: "f65edf98f11ffa3257cb76de5ad1450111dd693a081fb20d364569db770ee6aa",
  27: "f65edf98f11ffa3257cb76de5ad1450111dd693a081fb20d364569db770ee6aa",
  28: "236270d64813ddc7b18027d8604618a677908cb5612d8beff4c5debea7efbe7e",
  29: "63868b6d12d47a6016944362183eb0a6a18781d6cb5486ebef203d397c90c8cf",
  30: "642bd0a1bd45e97d9dd1c36f9ec00867bfb9b1062a9411e9b94ae139784758d9",
  31: "2c0bb570a5f9af28d7b6fad43ad348bd85343c38371fb1f9d831ad09f2963741",
  32: "eb7601d559a471eb92097e8d0c0c8410f6b90b66bb10d5300c2834034c3af314",
  33: "f55b3459365dfe51b6f77c036d7c107b15474fbaa5581b0b38e94e56400626bd",
  34: "fb860971cad9b05a4d2b0ab0df77d6642a1d7158da6e2aa973e29075c7ca0123",
  36: "0934c1b004b9bdc0f7022aecfa57c19bd30b06eb48f670febeab27b9dc42f550",
  37: "cf400c7129077f1515881bb7f2b29282e54c0a295bbb6e0f91107cfd53276b7b",
  38: "d555884fd82f93ef9af8ce8fadf9a5f3ca79a2d68df5f3346daee18653115c29",
  39: "a01d00bf86f69fcf5040a658f7b5007311b8893635f74b8fdc49a4915f2506d4",
  40: "5b5e7db68635696fabe7589a99023f1787761f6a781968a4d705430995c1a303",
  41: "eb94deef8671906c8a84b91d68b0c2267c585877183736a5d3591eeb26a9213f",
  42: "16d972a1ff3b90976e28f53cbb0cfd3d730d6c33ede1ed0f5b49244dd659996d",
  43: "16d972a1ff3b90976e28f53cbb0cfd3d730d6c33ede1ed0f5b49244dd659996d",
  46: "6f34833e0a5ce9866e427c5262b4fd8c67cb15db5ab8f67445b0c58f50f71cf7",
  48: "4595a3daf1e708ef1f0555ce1ebab3e9e991458aa0f5720a0914305cdeedce21",
  49: "119a3d0beea24cb5afba2b5978588bec3805f92a45fc747d217d085d94118795",
  50: "2429a9fd0889b33c9d74d7919e31ee5dcb17020cb19be6161b01e44c629c756f",
  51: "202c857f930a0e591c7b29a097fd68531456620cbf75461aa1ee9b7b369738a8",
  52: "10044fa41d0def44ae5e2d0fb33f968c03cfa1271e0b678975638f89ec30e0be",
  53: "d7b62916e0e03ef121f3b4ec34bbbbf6489d79bf19829b7187d59d432b28a81a",
  // 54: recorded from CI's first run (the Mac runs no tests): replace with the
  // hash the shape test prints.
  54: "363b76b585e3fb98a88686a2355ea0fb1809b1480a88da3cc1b0cacc5d5def8b",
  // 55: recorded from the devbox run (viewnarrow55; the Mac runs no tests).
  55: "35ffcbcd2b6a053e174a1293e0ac4b51fc92ca703ae6a2009326138b16c854b0",
  // 57: recorded from CI's run of this test on 7aaa61b2 (the Mac runs no tests).
  57: "a0bc716625dd153b9c0b37ba74078664990c870b14e10025140556fbd8353438",
  // 58: the test's own shape code run with tsx on the merge (the Mac runs no tests).
  58: "28b16290b6214e4ab7f48db8df6f818d3800cbc32c37e02bd2d05dfcad1f9b1e",
  // 59: the test's own shape code run with tsx on the merge (the Mac runs no tests).
  59: "367bfcf2fd389a3bb411a9d2b0e18a683a8c0fb00ed6f61bcd261e15aeeb73e5",
  // 60: computed from this file's own shape on the Mac; the devbox run checks it.
  60: "7246a22a78163f20a5df0b1c5971e772a56478adefb7f2daa002158f6b790242",
  // 61: the test's own shape code run with node on the Mac (the same script
  // reproduces the recorded 60 hash); the devbox run checks it.
  61: "afedce5ea5c6a3080691863fdba4468adec2a3eb3c7e9ae95a03c717284bf4d7",
  // 62: the test's own shape code run with tsx on the Mac (the same script
  // reproduces the recorded 61 hash); CI checks it.
  62: "2b2d9fdd9135fa3d8846f85134963e5003657cfe025031356b2773423aef3a74",
  // 63: printed by this test on the devbox at 3fe6a665 (the Mac runs no tests).
  63: "14b3bb993da7968bafa424ecf6c8d77a042d0e83c267b585f6fee723c021d689",
  // 64 adds an init field and an open message's placement, neither in the
  // tables hashed here: its shape is 63's.
  64: "14b3bb993da7968bafa424ecf6c8d77a042d0e83c267b585f6fee723c021d689",
  // 65: printed by this test in backend#3076's draft run (the Mac runs no tests).
  65: "5b471040dc16802ec970116509ed5746e4419f59731aac80042037913a1f69b1",
  // 66: this test's own shape code run on the devbox (the same script
  // reproduces the recorded 65 hash); CI checks it.
  66: "ddff970b7e39401c3c980dceafa6ec9b4b631fff8df9db27fbb5228ac558faff",
  // 67: this test's own shape code run in Node (the same script reproduces the
  // recorded 66 hash); CI checks it.
  67: "7ea884f06ce9cc7d1dcab67875ac0c733893dad6e3ac08de0b40bf8ce4f29e88",
  // 68: printed by this test on the devbox at 278996f9 (the Mac runs no tests).
  68: "319c5139f510396198437c688f09c6b30b2a23b5a53e7689de993dc3507d64eb",
  // 69: printed by this test in backend#3136's draft run.
  69: "2d227f9571e23ba4a21bca8f6d1aa1a3c8b81d7dfc9c9b3856d51e8010e524b5",
  // 70 adds the aggregate's fns (`count`): this test's own shape code run with
  // node on the devbox over the built types (the same script reproduces the
  // recorded 69 hash); the devbox run checks it.
  70: "058808cae03388934d9562c5ef5c46a80fc0502c371db1ac6c4f4cc73fd41af0",
  // 71: printed by this test in backend#3187's draft run.
  71: "a42357eaa7cb673ac20e38d6e0b7be3db33e8b33666d3ef56aa306d97cdaf448",
  // 72: printed by this test on the devbox, on top of #3187.
  72: "780f30fbd8eda9b8bb7dd09a17bcc35a7251e0e2dc4bc29f60bbc1d99b281b99",
  // 73: this test's own shape code run in Node (the same script reproduces the
  // recorded 72 hash); CI checks it.
  73: "e33e4b2686c08de782e6917ae492508b3c901f1025a6a6f2d4925465f29f5f08",
  // 74: printed by this test in CI.
  74: "7427d8f26274ab8741197508680f2427f70df734de07a4d9c26f79ab351f6a46",
  // 75: this test's own shape code run in Node (the same script reproduces the
  // recorded 74 hash); CI checks it.
  75: "71021741c14b17a6a2b7d005541b0c32dcaceaabab3a51daa4087ad148d8ee6d",
  // 76: printed by this test in CI, on top of 75.
  76: "a7e81b161fe5e299d2c2bff9f4723d94c06e7734ecdbb60268dcb698c59677c5",
  // 78: this test's own shape code run in Node, on top of 76 (77 is claimed by
  // another open change); without `editorPodLensOps` it gives back 76's hash.
  78: "c7ea9edf1a7026972b7d27d1a625779f3302694507ce590fd0e0bc6da01ea575",
  // 79: this test's own shape code run in Node (the same script reproduces the
  // recorded 78 hash without the three codes); CI checks it.
  79: "6f37a006233f756aec61aede42452f66638b717b5d7aa6baea3e31a2da85138b",
};

describe("the frame contract's version", () => {
  it("is the version whose op tables and context these are: bump it and record the shape when either changes", () => {
    const shape = createHash("sha256")
      .update(
        JSON.stringify({
          read: CELL_BRIDGE_READ_OPS,
          write: CELL_BRIDGE_WRITE_OPS,
          context: SURFACE_CONTEXT_FIELDS,
          messages: [FRAME_CONTEXT_TYPE, FRAME_CONTEXT_RESULT_TYPE],
          live: CELL_BRIDGE_LIVE_OPS,
          room: [FRAME_ROOM_PROTOCOL_VERSION, ...FRAME_ROOM_MESSAGE_TYPES],
          turn: [FRAME_TURN_PROTOCOL_VERSION, ...FRAME_TURN_MESSAGE_TYPES],
          kitLayer: RENDERER_BUNDLE_KIT_LAYER.source,
          projectSpaceOps: [...CELL_BRIDGE_PROJECT_SPACE_OPS].sort(),
          listParams: [...CELL_BRIDGE_LIST_PARAMS].sort(),
          openKinds: FRAME_OPEN_KINDS,
          inputs: CELL_FRAME_INPUTS,
          proposedOps: CELL_FRAME_PROPOSED_OPS,
          proposedDecisions: CELL_FRAME_PROPOSED_DECISIONS,
          kitLayerEmbedding: FRAME_KIT_LAYER_EMBEDDING,
          proposedContent: CELL_FRAME_PROPOSED_CONTENT_FORMATS,
          modules: FRAME_MODULE_MESSAGE_TYPES,
          maxKitLayers: RENDERER_BUNDLE_MAX_KIT_LAYERS,
          maxViewBytes: RENDERER_BUNDLE_MAX_VIEW_BYTES,
          maxPackBytes: RENDERER_BUNDLE_MAX_PACK_BYTES,
          projectFilterOps: CELL_BRIDGE_PROJECT_FILTER_OPS,
          enginePages: ENGINE_PAGE_DEFAULT_SLOTS,
          hostSlots: HOST_SLOT_DEFAULT_SLOTS,
          commandBar: [
            ...FRAME_COMMAND_BAR_MESSAGE_TYPES,
            ...COMMAND_BAR_CONTEXT_FIELDS,
          ],
          blockActions: BLOCK_ACTION_SLUGS,
          errorCodes: CELL_BRIDGE_ERROR_CODES,
          pageInit: CELL_FRAME_PAGE_INIT_FIELDS,
          chat: [FRAME_CHAT_PROTOCOL_VERSION, ...FRAME_CHAT_MESSAGE_TYPES],
          mentionableKinds: CHAT_MENTIONABLE_KINDS,
          commandBarMessage: COMMAND_BAR_MESSAGE_FIELDS,
          podLensOps: [...CELL_BRIDGE_POD_LENS_OPS].sort(),
          editorPodLensOps: [...CELL_BRIDGE_EDITOR_POD_LENS_OPS].sort(),
          openSlugKinds: FRAME_OPEN_SLUG_KINDS,
          spaceNarrowOps: [...CELL_BRIDGE_SPACE_NARROW_OPS].sort(),
          mapSelectionTypes: MAP_SELECTION_TYPES,
          commandBarPage: [...COMMAND_BAR_PAGE_FIELDS, COMMAND_BAR_PAGES_MAX],
          roomEvent: [
            FRAME_ROOM_EVENT_PROTOCOL_VERSION,
            FRAME_ROOM_EVENT_TYPE,
            ...FRAME_ROOM_EVENT_KINDS,
          ],
          baseKit: [
            FRAME_MODULE_BASE_KIT,
            FRAME_BASE_KIT_MIN_CONTRACT,
            "hostContract",
          ],
          turnSend: FRAME_TURN_SEND_FIELDS,
          dictation: [
            ...FRAME_DICTATION_MESSAGE_TYPES,
            ...FRAME_DICTATE_ACTIONS,
            ...FRAME_DICTATION_STATES,
            ...FRAME_DICTATED_STATES,
            ...FRAME_DICTATED_REASONS,
            FRAME_DICTATED_MAX,
          ],
          commandBarItem: [
            ...COMMAND_BAR_HOST_ITEM_FIELDS,
            COMMAND_BAR_HOST_ITEMS_MAX,
          ],
          liveSource: [
            ...CELL_BRIDGE_PERSON_ONLY_READ_OPS,
            FRAME_CONNECT_SOURCE_KIND,
          ],
          aggregateFns: ENTITY_AGGREGATE_FNS,
        })
      )
      .digest("hex");
    expect(
      shape,
      `the contract changed: bump CELL_BRIDGE_CONTRACT_VERSION and record ${shape}`
    ).toBe(RECORDED_SHAPES[CELL_BRIDGE_CONTRACT_VERSION]);
  });

  it("is at least 3 from the frame's context on (v2 had no context call)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(3);
    expect(SURFACE_CONTEXT_FIELDS).toEqual([
      "anchor",
      "workspaceId",
      "projectId",
      "goalId",
      "filters",
      "brand",
      "locale",
      "theme",
      "workspaceIds",
    ]);
  });

  it("is at least 11 from the proposed body on (a document create's whole text)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(11);
    expect(CELL_FRAME_PROPOSED_CONTENT_FORMATS).toEqual(["markdown"]);
  });

  it("is at least 9 from the proposed input on (a cell declares it, only then its init carries it)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(9);
    expect(CELL_FRAME_INPUTS).toEqual(["proposed", "proposed-edit"]);
    expect(CELL_FRAME_PROPOSED_OPS).toEqual([
      "create",
      "update",
      "delete",
      "move",
    ]);
  });

  it("is at least 54 from the proposed edit on (a document change drawn in its own editor, decided at the hunk)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(54);
    expect(CELL_FRAME_INPUTS).toContain("proposed-edit");
    expect(CELL_FRAME_PROPOSED_DECISIONS).toEqual(["accept", "reject"]);
  });

  it("is at least 59 from host items on (the bar draws the host's own places and actions)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(59);
    expect(COMMAND_BAR_MESSAGE_FIELDS).toContain("items");
    expect(FRAME_COMMAND_BAR_MESSAGE_TYPES).toContain("synap:command-bar:item");
  });

  it("is at least 60 from what a board places on (one placed cell, a page's own reads)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(60);
    expect(CELL_BRIDGE_READ_OPS["cellInstances.get"]).toEqual(["id"]);
    expect(CELL_BRIDGE_READ_OPS["page.read"]).toEqual([
      "documentId",
      "op",
      "params",
    ]);
  });

  it("is at least 29 from the count door on (entities.count: the list's params, no page)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(29);
    expect(CELL_BRIDGE_READ_OPS["entities.count"]).toEqual([
      "profileSlug",
      "facetSlug",
      "includeDescendants",
      "createdAfter",
      "statuses",
      "statusCategories",
    ]);
    // A count reads no page: it carries no limit and no offset.
    expect(CELL_BRIDGE_READ_OPS["entities.count"]).not.toContain("limit");
    expect(CELL_BRIDGE_LIST_PARAMS.has("statuses")).toBe(true);
    expect(CELL_BRIDGE_LIST_PARAMS.has("statusCategories")).toBe(true);
  });

  it("is at least 23 from the block action on (act, and one question of a session)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(23);
    expect(CELL_BRIDGE_WRITE_OPS.act).toEqual({
      action: "slug64!",
      subjectId: "uuid!",
      input: "object!",
      fingerprint: "string!",
    });
    expect(CELL_BRIDGE_READ_OPS["sessions.ask"]).toEqual(["id", "slot"]);
  });

  it("is at least 36 from the proposal card on (proposals.get, approve and reject in place, the bridge's error codes)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(36);
    expect(CELL_BRIDGE_READ_OPS["proposals.get"]).toEqual(["id"]);
    expect(BLOCK_ACTION_SLUGS).toEqual(
      expect.arrayContaining(["approve-proposal", "reject-proposal"])
    );
    expect(CELL_BRIDGE_ERROR_CODES).toEqual([
      "NOT_FOUND",
      "FORBIDDEN",
      "BAD_REQUEST",
      "FRAME_READ_UNDECLARED",
      // Frame contract 60.
      "ANSWER_TOO_LARGE",
      // Frame contract 79.
      "UNAUTHORIZED",
      "TOO_MANY_REQUESTS",
      "UNREACHABLE",
    ]);
  });

  it("is at least 37 from a channel's page on (page cell init, the room's place, @ and #, search, read mark)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(37);
    expect(CELL_FRAME_PAGE_INIT_FIELDS).toEqual(["placement", "hostInset"]);
    // 37's params of `chat.channel`; 50 adds `includeBranches` after them.
    expect(CELL_BRIDGE_READ_OPS["chat.channel"].slice(0, 3)).toEqual([
      "channelId",
      "includeContext",
      "includePlace",
    ]);
    expect(CELL_BRIDGE_READ_OPS["chat.mentionables"]).toEqual([
      "channelId",
      "query",
      "kinds",
      "limit",
    ]);
    expect(CELL_BRIDGE_READ_OPS["chat.search"]).toEqual([
      "channelId",
      "query",
      "limit",
    ]);
    expect(CELL_BRIDGE_LIST_PARAMS.has("kinds")).toBe(true);
    expect(Object.keys(CELL_BRIDGE_LIVE_OPS)).toContain("chat.markRead");
    expect(FRAME_CHAT_MESSAGE_TYPES).toEqual([
      "synap:chat:read",
      "synap:chat:read:done",
    ]);
  });

  it("is at least 40 from the Data map's bubbles (data.spaces, a read narrowed to one space, a space selected)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(40);
    expect(CELL_BRIDGE_READ_OPS["data.spaces"]).toEqual([]);
    expect(CELL_BRIDGE_READ_OPS["data.kinds"]).toContain("space");
    expect(CELL_BRIDGE_READ_OPS["data.map"]).toContain("space");
    expect([...CELL_BRIDGE_SPACE_NARROW_OPS].sort()).toEqual([
      "data.kinds",
      "data.map",
    ]);
    expect(MAP_SELECTION_TYPES).toContain("space");
  });

  it("is at least 39 from the palette brain on (view types, understanding, AI commands, three writes, pod-wide searches)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(39);
    expect(CELL_BRIDGE_READ_OPS["search.records"]).toContain("viewTypes");
    expect(CELL_BRIDGE_LIST_PARAMS.has("viewTypes")).toBe(true);
    expect(CELL_BRIDGE_READ_OPS["query.understand"]).toEqual(["query"]);
    expect(CELL_BRIDGE_READ_OPS["intelligence.commands"]).toEqual(["limit"]);
    expect(CELL_BRIDGE_WRITE_OPS.start_session).toEqual({ goal: "text!" });
    expect(CELL_BRIDGE_WRITE_OPS.create_rule).toEqual({
      text: "text!",
      scope: "string",
    });
    expect(CELL_BRIDGE_WRITE_OPS.run_command).toEqual({
      commandId: "uuid!",
      argumentValues: "object",
    });
    expect(FRAME_OPEN_KINDS).toEqual(
      expect.arrayContaining(["channel", "project"])
    );
    expect(FRAME_OPEN_SLUG_KINDS).toEqual(["kind"]);
    // 39's two searches; 51 adds `palette.search`; 69 `palette.route`.
    expect([...CELL_BRIDGE_POD_LENS_OPS].sort()).toEqual([
      "find.things",
      "palette.route",
      "palette.search",
      "search.records",
    ]);
  });

  it("is at least 49 from a session's room cards on (sessions.room, Stop a child's run)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(49);
    expect(CELL_BRIDGE_READ_OPS["sessions.room"]).toEqual(["channelId"]);
    expect(BLOCK_ACTION_SLUGS).toContain("stop-session");
  });

  it("is at least 50 from the room's doors on (reactions, threads, requests, the / menu, who I am, images, the room's actions, attachments)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(50);
    expect(CELL_BRIDGE_READ_OPS["chat.channel"]).toContain("includeBranches");
    expect(CELL_BRIDGE_READ_OPS["chat.reactions"]).toEqual(["messageIds"]);
    expect(CELL_BRIDGE_LIST_PARAMS.has("messageIds")).toBe(true);
    expect(CELL_BRIDGE_READ_OPS["chat.branches"]).toEqual(["channelId"]);
    expect(CELL_BRIDGE_READ_OPS["chat.pins"]).toEqual(["channelId"]);
    expect(CELL_BRIDGE_READ_OPS["chat.proposals"]).toEqual([
      "channelId",
      "status",
      "limit",
    ]);
    expect(CELL_BRIDGE_READ_OPS["chat.slashables"]).toEqual(["limit"]);
    expect(CELL_BRIDGE_READ_OPS["users.me"]).toEqual([]);
    expect(CELL_BRIDGE_READ_OPS["files.image"]).toContain("id");
    expect(CELL_BRIDGE_READ_OPS["sessions.outputs"]).toEqual(["id"]);
    expect(CELL_BRIDGE_READ_OPS["chat.memberCandidates"]).toEqual([
      "channelId",
    ]);
    for (const a of [
      "react-to-message",
      "pin-message",
      "unpin-message",
      "edit-message",
      "delete-message",
      "start-thread",
      "answer-route-choice",
      "settle-relayed-answer",
      "trigger-automation",
      "add-room-member",
      "remove-room-member",
      "bind-room",
    ])
      expect(BLOCK_ACTION_SLUGS).toContain(a);
    expect(BLOCK_ACTION_SLUGS).toContain("attest-ask");
    expect(FRAME_OPEN_KINDS).toEqual(expect.arrayContaining(["run", "agent"]));
    expect(CELL_BRIDGE_WRITE_OPS.attach_file).toEqual({
      fileName: "string!",
      mimeType: "string!",
      data: "base64!",
    });
  });

  it("is at least 18 from the project filter on (each op classified: narrowed, unaffected or refused)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(18);
    // One entry per read op, no more, no fewer.
    expect(Object.keys(CELL_BRIDGE_PROJECT_FILTER_OPS).sort()).toEqual(
      Object.keys(CELL_BRIDGE_READ_OPS).sort()
    );
    const narrowed = Object.entries(CELL_BRIDGE_PROJECT_FILTER_OPS)
      .filter(([, mode]) => mode === "filters")
      .map(([op]) => op);
    // Only an op the pod PROVES intersects the space and the project
    // (`graph.skeleton`: frame-graph-skeleton.pglite.test.ts, "under a
    // project filter").
    // `entities.recent` (frame contract 22) is `entities.list` called the
    // same way (`projectWithinWorkspace` on), ordered by its last change.
    // `entities.count` (frame contract 29) is the list's own WHERE, counted.
    // `entities.aggregate` (frame contract 65): that WHERE, aggregated
    // (goal-number-field.pglite.test.ts, "space × project").
    // `entities.window` (frame contract 33): space x project is their
    // intersection (entities/window.pglite.test.ts, "a space scope is that
    // space; space × project is their intersection").
    // `sessions.openAsks` (frame contract 63): the owed read ANDs the space
    // and the session's project (`sessionScopeConditions`); the door hands it
    // both (frame-read-ops.open-asks.test.ts, "under a project filter").
    expect(narrowed.sort()).toEqual([
      "entities.aggregate",
      "entities.count",
      "entities.list",
      "entities.recent",
      "entities.window",
      "graph.skeleton",
      "lifecycle.board",
      "sessions.openAsks",
    ]);
    // An op that answers a set of records for the whole space never passes
    // as the project's: attention, flow, sessions and the homes are refused.
    for (const op of [
      "flow.of",
      "attention.needsYou",
      "attention.count",
      "sessions.list",
      "lifecycle.home",
    ] as const) {
      expect(CELL_BRIDGE_PROJECT_FILTER_OPS[op]).toBe("refused");
    }
  });
});

describe("the frame contract at 51", () => {
  it("is at least 51 from the palette door on (palette.search: one read, kinds and view types as lists, pod-wide for the bar)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(51);
    expect(CELL_BRIDGE_READ_OPS["palette.search"]).toEqual([
      "query",
      "kinds",
      "viewTypes",
      "limit",
    ]);
    expect(CELL_BRIDGE_LIST_PARAMS.has("kinds")).toBe(true);
    expect(CELL_BRIDGE_LIST_PARAMS.has("viewTypes")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["palette.search"]).toBe("refused");
  });
});

describe("the frame contract at 69 (routes)", () => {
  it("is at least 69 from where a line could be sent on (palette.route: the line, the page's anchor; pod-wide for the bar)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(69);
    expect(CELL_BRIDGE_READ_OPS["palette.route"]).toEqual([
      "query",
      "anchorKind",
      "anchorId",
    ]);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["palette.route"]).toBe("refused");
  });
});

describe("the frame contract at 70 (members)", () => {
  it("is at least 70 from where a record's members could be read on (relations.members: the record and a page; unaffected by a project filter)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(70);
    expect(CELL_BRIDGE_READ_OPS["relations.members"]).toEqual([
      "id",
      "type",
      "limit",
      "offset",
    ]);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["relations.members"]).toBe(
      "unaffected"
    );
    expect(CELL_BRIDGE_PROJECT_SPACE_OPS.has("relations.members")).toBe(false);
    expect(CELL_BRIDGE_POD_LENS_OPS.has("relations.members")).toBe(false);
  });
});

describe("the frame contract at 69 (keeps)", () => {
  it("is at least 69 from what the bar keeps on (capture_text, keep_link: the words alone, governed by the view's trust)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(69);
    expect(CELL_BRIDGE_WRITE_OPS.capture_text).toEqual({ text: "text!" });
    expect(CELL_BRIDGE_WRITE_OPS.keep_link).toEqual({ url: "text!" });
    expect(CELL_BRIDGE_WRITE_WAIT_MS).toEqual({
      capture_text: 90_000,
      keep_link: 30_000,
      send_line: 30_000,
    });
  });
});

describe("the frame contract at 72 (the bar sends a line)", () => {
  it("is at least 72 from who runs a conversation on (sendLine.preview: the target, Synap-only, read by id on the viewer's floor)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(72);
    expect(CELL_BRIDGE_READ_OPS["sendLine.preview"]).toEqual([
      "targetKind",
      "targetId",
    ]);
    expect(isCellBridgeSynapOnlyReadOp("sendLine.preview")).toBe(true);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["sendLine.preview"]).toBe(
      "unaffected"
    );
    // Not a pod-wide read: the target is named by its id.
    expect(CELL_BRIDGE_POD_LENS_OPS.has("sendLine.preview")).toBe(false);
  });

  it("is at least 72 from a sent line on (send_line: the target, the words, one request id, the answered question; 30 s)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(72);
    expect(CELL_BRIDGE_WRITE_OPS.send_line).toEqual({
      targetKind: "string!",
      targetId: "uuid!",
      text: "text!",
      clientRequestId: "uuid!",
      answering: "uuid",
    });
    expect(CELL_BRIDGE_WRITE_WAIT_MS.send_line).toBe(30_000);
    expect(SEND_LINE_TARGET_KINDS).toEqual([
      "track",
      "entity",
      "document",
      "session",
    ]);
  });
});

describe("the frame contract at 76 (the bar makes)", () => {
  it("is at least 76 from what the bar makes on (create_document: a title alone; create_view: a type, a name, a kind; both governed by the view's trust)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(76);
    expect(CELL_BRIDGE_WRITE_OPS.create_document).toEqual({ title: "string" });
    expect(CELL_BRIDGE_WRITE_OPS.create_view).toEqual({
      type: "string!",
      name: "string",
      profileSlug: "string",
    });
    // Both answer within the usual wait: no longer wait of their own.
    expect(CELL_BRIDGE_WRITE_WAIT_MS).not.toHaveProperty("create_document");
    expect(CELL_BRIDGE_WRITE_WAIT_MS).not.toHaveProperty("create_view");
  });
});

describe("the frame contract at 55", () => {
  it("is at least 55 from the view narrow on (views.execute takes search and statuses, lifecycle.board takes search)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(55);
    expect(CELL_BRIDGE_READ_OPS["views.execute"]).toEqual([
      "id",
      "limit",
      "offset",
      "search",
      "statuses",
    ]);
    expect(CELL_BRIDGE_READ_OPS["lifecycle.board"]).toContain("search");
    expect(CELL_BRIDGE_LIST_PARAMS.has("statuses")).toBe(true);
  });
});

describe("the frame contract at 57", () => {
  it("is at least 57 from the frame dictation on (the live op dictate, three messages)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(57);
    expect(Object.keys(CELL_BRIDGE_LIVE_OPS)).toContain("dictate");
    expect(FRAME_DICTATION_MESSAGE_TYPES).toEqual([
      "synap:dictation",
      "synap:dictation:ask",
      "synap:dictate",
      "synap:dictated",
    ]);
    expect(declaresFrameDictation([{ op: "dictate" }])).toBe(true);
  });
});

describe("the frame contract at 58", () => {
  it("is at least 58 from the command bar at rest on (the person's three reads; what they opened and pinned is Synap-only)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(58);
    expect(CELL_BRIDGE_READ_OPS["attention.needsYouCount"]).toEqual([]);
    expect(CELL_BRIDGE_READ_OPS["resources.recentOpened"]).toEqual([
      "limit",
      "kinds",
    ]);
    expect(CELL_BRIDGE_READ_OPS["launcher.get"]).toEqual([]);
    expect(isCellBridgeSynapOnlyReadOp("resources.recentOpened")).toBe(true);
    expect(isCellBridgeSynapOnlyReadOp("launcher.get")).toBe(true);
  });
});

describe("the frame contract at 62", () => {
  it("is at least 62 from the live source on (two reads, a person's alone, never published)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(62);
    expect(CELL_BRIDGE_READ_OPS["source.live"]).toEqual([
      "provider",
      "kind",
      "parentId",
      "cursor",
    ]);
    expect(CELL_BRIDGE_READ_OPS["source.image"]).toEqual([
      "provider",
      "kind",
      "parentId",
      "id",
    ]);
    expect([...CELL_BRIDGE_PERSON_ONLY_READ_OPS]).toEqual([
      "source.live",
      "source.image",
    ]);
  });
});

describe("the frame contract at 63", () => {
  it("is at least 63 from the open questions on (sessions.openAsks: a limit, Synap-only)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(63);
    expect(CELL_BRIDGE_READ_OPS["sessions.openAsks"]).toEqual(["limit"]);
    expect(isCellBridgeSynapOnlyReadOp("sessions.openAsks")).toBe(true);
  });
});

describe("the frame contract at 64", () => {
  it("is at least 64 from open beside on (an open message keeps the person's ask)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(64);
    expect(
      parseFrameOpen({
        type: "synap:surface:open",
        surface: {
          kind: "object",
          objectKind: "view",
          objectId: "11111111-1111-4111-8111-111111111111",
          placement: "side",
        },
      })?.surface.placement
    ).toBe("side");
  });
});

describe("the frame contract at 66", () => {
  it("is at least 66 from a deck edited by hand on (its read, and its save by the person)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(66);
    expect(CELL_BRIDGE_READ_OPS["slides.get"]).toEqual(["documentId"]);
    expect(isCellBridgeSynapOnlyReadOp("slides.get")).toBe(true);
    expect(CELL_BRIDGE_WRITE_OPS.save_slides).toEqual({
      documentId: "uuid!",
      baseRevision: "posint!",
      deck: "structure!",
    });
  });
});

describe("the frame contract at 67", () => {
  it("is at least 67 from the page picture on (documents.picture: a document and the reader's mode)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(67);
    expect(CELL_BRIDGE_READ_OPS["documents.picture"]).toEqual([
      "documentId",
      "theme",
    ]);
  });
});

describe("the frame contract at 68", () => {
  it("is at least 68 from a document's comment threads on (comments.threads: a state, Synap-only)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(68);
    expect(CELL_BRIDGE_READ_OPS["comments.threads"]).toEqual(["state"]);
    expect(isCellBridgeSynapOnlyReadOp("comments.threads")).toBe(true);
  });
});

describe("the frame contract at 73", () => {
  it("is at least 73 from a page edited by hand on (its read, and its save by the person)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(73);
    expect(CELL_BRIDGE_READ_OPS["pageLayout.get"]).toEqual(["documentId"]);
    expect(CELL_BRIDGE_READ_OPS["files.image"]).toEqual(["id", "large"]);
    expect(isCellBridgeSynapOnlyReadOp("pageLayout.get")).toBe(true);
    expect(CELL_BRIDGE_WRITE_OPS.save_page).toEqual({
      documentId: "uuid!",
      baseRevision: "posint!",
      page: "structure!",
    });
  });
});

describe("the frame contract at 75", () => {
  it("is at least 75 from a document's images on (documents.image)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(75);
    expect(CELL_BRIDGE_READ_OPS["documents.image"]).toEqual([
      "src",
      "documentId",
      "load",
    ]);
  });
});

describe("the frame contract at 81 (a playbook's page shows what its run made)", () => {
  it("is at least 81 from what a run made on (run.made: the run alone, open to a cell that is not Synap's own)", () => {
    expect(CELL_BRIDGE_CONTRACT_VERSION).toBeGreaterThanOrEqual(81);
    // The run and nothing else: a playbook or a person the cell names has no
    // place to go, the pod finds both from the run.
    expect(CELL_BRIDGE_READ_OPS["run.made"]).toEqual(["id"]);
    expect(isCellBridgeSynapOnlyReadOp("run.made")).toBe(false);
    expect(CELL_BRIDGE_PROJECT_FILTER_OPS["run.made"]).toBe("unaffected");
    expect(CELL_BRIDGE_POD_LENS_OPS.has("run.made")).toBe(false);
  });
});
