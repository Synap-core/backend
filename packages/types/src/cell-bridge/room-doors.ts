/**
 * THE ROOM'S DOORS through a frame (frame contract 50; founder, 18 Dec 2026,
 * the room wave, plan 6491f645, lane R1): what the app's one `RoomView`
 * reads beyond the channel, its messages, its members and the send
 * (contract 34, `chat-turn.ts`) and its place, `@`, `#`, search and read
 * mark (contract 37, `chat-room.ts`), so pod admin's room frame draws every
 * part the browser's room draws. One door per need, the procedure the app's
 * own room reads (never a frame-only fork):
 *
 *   `chat.channel` + `includeBranches`  `chat.getChannel` with its
 *                                       `branchTree`;
 *   `chat.reactions`                    `chat.getChannelReactions`
 *                                       (`messageIds`, a list param);
 *   `chat.branches`                     `chat.getBranchTree` (`channelId`:
 *                                       its `rootChannelId`);
 *   `chat.pins`                         `chat.listPinnedMessages`;
 *   `chat.proposals`                    `proposals.list` narrowed to ONE
 *                                       channel's requests (`threadId`);
 *   `chat.slashables`                   the composer's `/` menu in one read
 *                                       ({@link chatSlashablesAnswer});
 *   `users.me`                          who the viewer is
 *                                       ({@link usersMeAnswer});
 *   `files.image`                       one stored image's bytes
 *                                       ({@link FileImageAnswer}).
 *
 * Every read here is Synap-only (`CELL_BRIDGE_SYNAP_ONLY_READ_OPS`) and on
 * the viewer's floor. The room's WRITES are block actions (`act`,
 * `@synap-core/types/actions`: a reaction, a pin, an edit, a delete, a
 * thread, a route choice, a relayed answer, an automation's run) and the
 * person-gesture write `attach_file` (`write-ops.ts`): one host relay each
 * (`synap:mutate`), never a relay per door.
 *
 * Pure: imports only the read table's lean answers.
 */

import { intelligenceCommandsAnswer, playbooksListAnswer } from "./read-ops.js";

// ── A room's requests (`chat.proposals`) ────────────────────────────────────

/**
 * The statuses `chat.proposals` reads, as `proposals.list` names them:
 * `pending` (to decide), `validated` (approved, by the person or by a rule:
 * the room's receipts) and `all` (where each one stands).
 */
export const CHAT_PROPOSALS_STATUSES = ["pending", "validated", "all"] as const;
export type ChatProposalsStatus = (typeof CHAT_PROPOSALS_STATUSES)[number];
/** The most requests one `chat.proposals` read carries (the room reads 200). */
export const CHAT_PROPOSALS_FRAME_MAX_LIMIT = 200;
/** The requests one read carries when the frame names no limit. */
export const CHAT_PROPOSALS_FRAME_DEFAULT_LIMIT = 50;

// ── The composer's `/` menu (`chat.slashables`) ─────────────────────────────

/** The most items one source of `chat.slashables` carries. */
export const CHAT_SLASHABLES_MAX_LIMIT = 100;
/** The items one source carries when the frame names no limit. */
export const CHAT_SLASHABLES_DEFAULT_LIMIT = 100;
/** The sources of the `/` menu, in the order the app's menu lists them. */
export const CHAT_SLASHABLE_SOURCES = [
  "commands",
  "playbooks",
  "skills",
  "tools",
] as const;
export type ChatSlashableSource = (typeof CHAT_SLASHABLE_SOURCES)[number];
/**
 * The largest input schema a tool carries in the menu (JSON characters); a
 * larger one is answered `null` (the menu then asks no inputs inline and the
 * tool opens its own page), never cut into invalid JSON.
 */
export const CHAT_SLASHABLE_SCHEMA_MAX_CHARS = 8 * 1024;

/**
 * One command of the `/` menu: `derivedInputs` are the inputs it asks for
 * (`intelligence.commands`' lean `inputs`, the shape `useSlashables` reads).
 */
export interface ChatSlashableCommand {
  id: string;
  title: string;
  derivedInputs: ReturnType<
    typeof intelligenceCommandsAnswer
  >["commands"][number]["inputs"];
}
/** One playbook of the `/` menu, with its declared params. */
export interface ChatSlashablePlaybook {
  id: string;
  name: string;
  description: string | null;
  params: NonNullable<
    ReturnType<typeof playbooksListAnswer>["playbooks"][number]["params"]
  >;
}
/** One skill of the `/` menu (a skill asks no inputs). */
export interface ChatSlashableSkill {
  id: string;
  name: string;
  description: string | null;
}
/** One tool of the `/` menu, with its input schema when it is small. */
export interface ChatSlashableTool {
  id: string;
  name: string;
  description: string | null;
  inputSchema: Record<string, unknown> | null;
}

/**
 * `chat.slashables`' answer: each source's items, lean, in the shapes the
 * app's `useSlashables` maps into its menu. A source whose read FAILED is
 * named in `unavailable` (its list is empty because it was not read, never
 * because it holds nothing): the menu says so instead of showing less.
 */
export interface ChatSlashablesAnswer {
  commands: ChatSlashableCommand[];
  playbooks: ChatSlashablePlaybook[];
  skills: ChatSlashableSkill[];
  tools: ChatSlashableTool[];
  unavailable: ChatSlashableSource[];
}

const recordOf = (v: unknown): Record<string, unknown> =>
  v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const textOrNull = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.length > 0 ? v.slice(0, max) : null;

/** A list read off an answer that is the list itself or holds it at `key`. */
function rowsOf(answer: unknown, key: string, what: string): unknown[] {
  const list = Array.isArray(answer) ? answer : recordOf(answer)[key];
  if (!Array.isArray(list)) throw new Error(`${what} could not be read.`);
  return list;
}

/** A schema small enough to carry, as a plain object; else null. */
function boundedSchema(v: unknown): Record<string, unknown> | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  let json: string;
  try {
    json = JSON.stringify(v);
  } catch {
    return null;
  }
  return json.length <= CHAT_SLASHABLE_SCHEMA_MAX_CHARS
    ? (JSON.parse(json) as Record<string, unknown>)
    : null;
}

/**
 * The `/` menu's answer from each source's own procedure answer
 * (`intelligence.listCommands`, `playbooks.listAllPage` with params,
 * `skills.list`, `tools.list`). A source passed as `{ failed: true }` (its
 * read threw) is named in `unavailable`; a source answer that is not its
 * list throws (a read that answered something else is not "nothing").
 */
export function chatSlashablesAnswer(
  sources: Record<ChatSlashableSource, unknown | { failed: true }>,
  limit: number = CHAT_SLASHABLES_DEFAULT_LIMIT
): ChatSlashablesAnswer {
  const max = Math.max(
    1,
    Math.min(CHAT_SLASHABLES_MAX_LIMIT, Math.trunc(limit))
  );
  const unavailable: ChatSlashableSource[] = [];
  const failed = (s: ChatSlashableSource) => {
    const v = sources[s];
    const isFailed =
      !!v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (v as { failed?: unknown }).failed === true;
    if (isFailed) unavailable.push(s);
    return isFailed;
  };
  const commands = failed("commands")
    ? []
    : intelligenceCommandsAnswer(sources.commands)
        .commands.slice(0, max)
        .map((c) => ({ id: c.id, title: c.title, derivedInputs: c.inputs }));
  const playbooks = failed("playbooks")
    ? []
    : playbooksListAnswer(sources.playbooks, { params: true })
        .playbooks.slice(0, max)
        .map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          params: p.params ?? [],
        }));
  const skills = failed("skills")
    ? []
    : rowsOf(sources.skills, "skills", "The skills")
        .map(recordOf)
        .filter((s) => typeof s.id === "string")
        .slice(0, max)
        .map((s) => ({
          id: String(s.id),
          name: textOrNull(s.name, 200) ?? "",
          description: textOrNull(s.description, 500),
        }));
  const tools = failed("tools")
    ? []
    : rowsOf(sources.tools, "tools", "The tools")
        .map(recordOf)
        .filter((t) => typeof t.id === "string")
        .slice(0, max)
        .map((t) => ({
          id: String(t.id),
          name: textOrNull(t.name, 200) ?? "",
          description: textOrNull(t.description, 500),
          inputSchema: boundedSchema(t.inputSchema),
        }));
  return { commands, playbooks, skills, tools, unavailable };
}

// ── Who the viewer is (`users.me`) ──────────────────────────────────────────

/**
 * `users.me`' answer through a frame: who the viewer is, what their own
 * messages are (`id`), how they are named and drawn, their language and
 * their zone. Never their email: a room draws no address.
 */
export interface UsersMeAnswer {
  id: string;
  name: string | null;
  avatarUrl: string | null;
  locale: string;
  timezone: string;
}

/** `users.me`' answer, lean. An answer with no id was not that read: it throws. */
export function usersMeAnswer(answer: unknown): UsersMeAnswer {
  const a = recordOf(answer);
  if (typeof a.id !== "string" || a.id.length === 0)
    throw new Error("Who you are could not be read.");
  return {
    id: a.id,
    name: textOrNull(a.name, 200),
    avatarUrl: textOrNull(a.avatarUrl, 2048),
    locale: textOrNull(a.locale, 16) ?? "en",
    timezone: textOrNull(a.timezone, 64) ?? "UTC",
  };
}

// ── One stored image (`files.image`) ───────────────────────────────────────

/**
 * The image types a frame is handed the bytes of: the same list the app's
 * `SpatialMediaPreview` draws inline (`INLINE_IMAGE_MIME_TYPES`, a security
 * boundary). Not SVG: an SVG is a document that can carry script and links;
 * a room shows it as a file to open.
 */
export const FILE_IMAGE_FRAME_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;
/** The largest image a frame is handed (bytes); a larger one opens as a file. */
export const FILE_IMAGE_FRAME_MAX_BYTES = 4 * 1024 * 1024;
/**
 * The largest one handed over when a frame asks for it `large`: to make it
 * smaller itself (a picture put on a page), never to draw it as it is.
 */
export const FILE_IMAGE_FRAME_LARGE_MAX_BYTES = 10 * 1024 * 1024;
/** The answer cap of `files.image` (JSON characters): the base64 and its fields. */
export const FILE_IMAGE_FRAME_ANSWER_MAX_CHARS =
  Math.ceil(FILE_IMAGE_FRAME_LARGE_MAX_BYTES / 3) * 4 + 4096;

/** True only for an image type a frame is handed the bytes of. */
export function isFrameImageMimeType(mimeType: unknown): boolean {
  return (
    typeof mimeType === "string" &&
    (FILE_IMAGE_FRAME_MIME_TYPES as readonly string[]).includes(
      mimeType.toLowerCase().split(";")[0]!.trim()
    )
  );
}

/**
 * `files.image`' answer: one stored image the viewer reads, its type, its
 * size in bytes and its bytes as base64, which the frame turns into a blob
 * (its policy allows `blob:` images, never the pod's address). A file that
 * is not an image of {@link FILE_IMAGE_FRAME_MIME_TYPES}, or is larger than
 * {@link FILE_IMAGE_FRAME_MAX_BYTES}, is refused BAD_REQUEST: the room shows
 * it as a file to open, never a blank image.
 */
export interface FileImageAnswer {
  id: string;
  mimeType: string;
  size: number;
  base64: string;
}
