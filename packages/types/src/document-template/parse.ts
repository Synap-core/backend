/**
 * THE parser of the document-template grammar (`./grammar.ts`). The validator
 * and the renderer both read this one parse; nothing else reads a template.
 *
 * Line-based: a line that starts with `:::` is always a block line (an
 * opener, or `:::` alone, a closer). Code fences are not special.
 */
import type {
  DocumentTemplateClauseBlock,
  DocumentTemplateCondition,
  DocumentTemplateNode,
  DocumentTemplateProblem,
  DocumentTemplateProblemCode,
  DocumentTemplateRowsBlock,
  DocumentTemplateTotalsBlock,
  ParsedDocumentTemplate,
} from "./types.js";

/** A dotted field path: `client.name`, `vat_rate`. */
export const PATH_SOURCE = "[a-z][a-z0-9_]*(?:\\.[a-z][a-z0-9_]*)*";
const PATH = new RegExp(`^${PATH_SOURCE}$`);

/**
 * An identifier-shaped brace `{name}` or `{a.b}`, any case. Group 1 = name.
 * Only a declared field path is filled; any other one (`{clientName}`) stays
 * as written and is recorded. `{{…}}` is not ours (the lookarounds), and
 * braces holding anything else (`{see below}`) are plain text.
 */
const REFERENCE =
  /(?<!\{)\{([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\}(?!\})/g;

const BLOCK_LINE = /^:::/;
const CLOSE = /^:::\s*$/;
const OPEN = /^:::([A-Za-z][\w-]*)(?:\{(.*)\})?\s*$/;
const ATTRIBUTE = /\s*([a-z_]+)="([^"]*)"\s*/y;

const BLOCK_ATTRIBUTES = {
  rows: ["from"],
  totals: ["from", "vat_bp"],
  clause: ["when", "unless"],
} as const;

type BlockName = keyof typeof BLOCK_ATTRIBUTES;

const isBlockName = (name: string): name is BlockName =>
  Object.prototype.hasOwnProperty.call(BLOCK_ATTRIBUTES, name);

/** A table line: starts and ends with `|`. */
const TABLE_LINE = /^\s*\|.*\|\s*$/;
/** The delimiter row: `| --- | :---: |`. */
const DELIMITER_LINE = /^\s*\|(?:\s*:?-+:?\s*\|)+\s*$/;

type Frame =
  | { kind: "root"; nodes: DocumentTemplateNode[] }
  | { kind: "clause"; node: DocumentTemplateClauseBlock }
  | { kind: "rows"; node: DocumentTemplateRowsBlock }
  | { kind: "totals"; node: DocumentTemplateTotalsBlock }
  /** A block line that could not be read: kept only to match its closer. */
  | { kind: "invalid"; line: number };

function parseAttributes(raw: string): Map<string, string> | null {
  const out = new Map<string, string>();
  let at = 0;
  while (at < raw.length) {
    ATTRIBUTE.lastIndex = at;
    const m = ATTRIBUTE.exec(raw);
    if (!m) return null;
    if (out.has(m[1]!)) return null;
    out.set(m[1]!, m[2]!);
    at = ATTRIBUTE.lastIndex;
  }
  return out;
}

function parseCondition(
  raw: string,
  negate: boolean
): DocumentTemplateCondition | null {
  const eq = raw.indexOf("=");
  const path = eq === -1 ? raw : raw.slice(0, eq);
  if (!PATH.test(path)) return null;
  if (eq === -1) return { negate, path };
  return { negate, path, equals: raw.slice(eq + 1) };
}

export function parseDocumentTemplate(
  template: string
): ParsedDocumentTemplate {
  const problems: DocumentTemplateProblem[] = [];
  const problem = (
    code: DocumentTemplateProblemCode,
    line: number,
    subject?: string
  ): void => {
    problems.push({
      code,
      severity: "error",
      line,
      ...(subject !== undefined ? { subject } : {}),
    });
  };

  const root = { kind: "root" as const, nodes: [] as DocumentTemplateNode[] };
  const stack: Frame[] = [root];
  const top = (): Frame => stack[stack.length - 1]!;

  /** Where a parsed block or line goes in the current frame. */
  const append = (node: DocumentTemplateNode): void => {
    const frame = top();
    if (frame.kind === "root") frame.nodes.push(node);
    else if (frame.kind === "clause") frame.node.body.push(node);
    else if (frame.kind === "rows" && node.type === "line")
      frame.node.table.push(node);
    else if (frame.kind === "totals" && node.type === "line")
      frame.node.body.push(node);
    // "invalid": its content is dropped (the render is refused anyway).
  };

  const close = (frame: Frame): void => {
    if (frame.kind !== "rows") return;
    const table = frame.node.table;
    const shaped =
      table.length >= 3 &&
      table.every((l) => TABLE_LINE.test(l.text)) &&
      DELIMITER_LINE.test(table[1]!.text);
    if (!shaped) problem("rows-not-a-table", frame.node.line, "rows");
  };

  const lines = template.split(/\r\n|\r|\n/);
  lines.forEach((text, index) => {
    const line = index + 1;
    if (!BLOCK_LINE.test(text)) {
      append({ type: "line", line, text });
      return;
    }
    if (CLOSE.test(text)) {
      if (stack.length === 1) {
        problem("unexpected-close", line);
        return;
      }
      close(stack.pop()!);
      return;
    }

    const invalid = (): void => {
      stack.push({ kind: "invalid", line });
    };
    const m = OPEN.exec(text);
    if (!m) {
      problem("malformed-block", line);
      invalid();
      return;
    }
    const name = m[1]!;
    if (!isBlockName(name)) {
      problem("unknown-block", line, name);
      invalid();
      return;
    }
    const outer = top().kind;
    if (outer === "rows" || outer === "totals") {
      problem("block-not-allowed-here", line, name);
      invalid();
      return;
    }
    const attributes = parseAttributes(m[2] ?? "");
    if (!attributes) {
      problem("bad-attributes", line, name);
      invalid();
      return;
    }
    const allowed: readonly string[] = BLOCK_ATTRIBUTES[name];
    const unknown = [...attributes.keys()].filter((k) => !allowed.includes(k));
    if (unknown.length > 0) {
      for (const k of unknown) problem("unknown-attribute", line, k);
      invalid();
      return;
    }

    if (name === "clause") {
      const when = attributes.get("when");
      const unless = attributes.get("unless");
      if (when === undefined && unless === undefined) {
        problem("missing-attribute", line, "when");
        invalid();
        return;
      }
      if (when !== undefined && unless !== undefined) {
        problem("bad-attributes", line, name);
        invalid();
        return;
      }
      const condition = parseCondition((when ?? unless)!, unless !== undefined);
      if (!condition) {
        problem("bad-condition", line, (when ?? unless)!);
        invalid();
        return;
      }
      const node: DocumentTemplateClauseBlock = {
        type: "clause",
        line,
        condition,
        body: [],
      };
      append(node);
      stack.push({ kind: "clause", node });
      return;
    }

    const missing = BLOCK_ATTRIBUTES[name].filter((k) => !attributes.has(k));
    if (missing.length > 0) {
      for (const k of missing) problem("missing-attribute", line, k);
      invalid();
      return;
    }
    const from = attributes.get("from")!;
    if (name === "rows") {
      const node: DocumentTemplateRowsBlock = {
        type: "rows",
        line,
        from,
        table: [],
      };
      append(node);
      stack.push({ kind: "rows", node });
    } else {
      const node: DocumentTemplateTotalsBlock = {
        type: "totals",
        line,
        from,
        vatBp: attributes.get("vat_bp")!,
        body: [],
      };
      append(node);
      stack.push({ kind: "totals", node });
    }
  });

  for (const frame of stack.slice(1)) {
    if (frame.kind === "root") continue;
    problem(
      "unclosed-block",
      frame.kind === "invalid" ? frame.line : frame.node.line
    );
  }

  return { nodes: root.nodes, problems };
}

/** Every identifier-shaped `{name}` on one line, in order. */
export function lineReferences(
  text: string
): { path: string; index: number; raw: string }[] {
  return [...text.matchAll(REFERENCE)].map((m) => ({
    path: m[1]!,
    index: m.index ?? 0,
    raw: m[0],
  }));
}
