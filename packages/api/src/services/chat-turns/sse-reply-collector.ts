/**
 * Reads an AI service chat stream as it passes and keeps the answer: the text
 * of its `content` frames joined (the streamed pieces), or the `complete`
 * frame's whole `data.content` when no piece came. `completed` says whether the
 * stream reached its `complete` frame (an answer cut short by an `error` frame,
 * a broken stream or a timeout is kept as far as it went, marked incomplete).
 *
 * Bytes are fed as they arrive, split anywhere: a frame is read once its line
 * is whole. A line that is not a JSON frame is skipped, never an error: the
 * bytes still reach the client untouched, this only listens.
 */
export function createSseReplyCollector(): {
  feed: (chunk: Uint8Array) => void;
  result: () => { text: string; completed: boolean };
} {
  const decoder = new TextDecoder();
  let buffer = "";
  let streamed = "";
  let whole = "";
  let completed = false;

  const readLine = (line: string) => {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let frame: unknown;
    try {
      frame = JSON.parse(data);
    } catch {
      return;
    }
    if (typeof frame !== "object" || frame === null) return;
    const f = frame as Record<string, unknown>;
    if (f.type === "content" && typeof f.content === "string") {
      streamed += f.content;
    } else if (f.type === "complete") {
      completed = true;
      const body = f.data as Record<string, unknown> | null | undefined;
      if (body && typeof body.content === "string") whole = body.content;
    }
  };

  return {
    feed(chunk) {
      buffer += decoder.decode(chunk, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) readLine(line.trimEnd());
    },
    result() {
      if (buffer) {
        readLine(buffer.trimEnd());
        buffer = "";
      }
      return { text: streamed || whole, completed };
    },
  };
}
