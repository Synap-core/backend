"use client";

/**
 * Synap markdown → React elements, read-only. Loaded lazily (`content-block`):
 * the parser is the one dependency a console page without content must not pay
 * for.
 *
 * The tree is markdown-core's own (`parseMarkdown`, the one Synap dialect), and
 * every node becomes an element React escapes. There is no HTML path at all:
 * raw HTML in the source shows as the text it is, a link is followed only when
 * `contentHref` allows it, and the page loads no address an image names: the
 * pod reads it (`DocumentImage`), another site's only when the reader asks;
 * with no host to read it, its description and a link stand for it. A ```mermaid fence is
 * drawn by `MermaidFence` as an inert `<img src=blob:>`.
 */

import {
  Fragment,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { ObjectPageLink } from "../../beside/beside-door";
import {
  linkObjectIds,
  parseMarkdown,
  readEmbed,
  resolvePatternMarkers,
  type MdastNode,
} from "@synap-core/markdown-core";
import { EmbedBlock, entityFrameNodes } from "./embed-view";
import { DocumentImage } from "./document-image";
import {
  EmbedBodyContext,
  EmbedHostContext,
  type EmbedBody,
} from "./embed-context";
import { frameT } from "./frame-copy";
import {
  contentHref,
  contentMeasureClass,
  EXTERNAL_REL,
  objectRefOf,
  type ContentMeasure,
} from "./markdown-model";
import { ObjectRefChip } from "./object-ref";
import { MermaidFence } from "./mermaid-fence";
import { isMermaidFence } from "./mermaid-model";

/** The loose shape every node shares — what the fallthrough reads. */
interface AnyNode {
  type: string;
  value?: unknown;
  children?: MdastNode[];
  data?: Record<string, unknown>;
}

const ALERT_LABEL: Record<string, string> = {
  note: "Note",
  tip: "Tip",
  important: "Important",
  warning: "Warning",
  caution: "Caution",
};

const HEADING_CLASS: Record<number, string> = {
  1: "type-heading font-semibold tracking-tight",
  2: "type-body font-semibold tracking-tight",
  3: "type-row-title font-semibold",
};

function children(node: { children?: readonly MdastNode[] }): ReactNode {
  return (node.children ?? []).map((child, i) => (
    <Fragment key={i}>{renderNode(child)}</Fragment>
  ));
}

function textOf(node: AnyNode): string {
  if (typeof node.value === "string") return node.value;
  return (node.children ?? []).map((c) => textOf(c as AnyNode)).join("");
}

function ContentLink({
  url,
  children: label,
}: {
  url: string;
  children: ReactNode;
}) {
  const target = contentHref(url);
  if (target.kind === "external") {
    return (
      <a
        href={target.href}
        target="_blank"
        rel={EXTERNAL_REL}
        className="break-words text-primary underline decoration-primary/40 underline-offset-2 hover:decoration-primary focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {label}
      </a>
    );
  }
  if (target.kind === "internal") {
    // A room's page opens beside first (`ObjectPageLink`).
    return (
      <ObjectPageLink
        href={target.href}
        className="break-words rounded-sm bg-foreground/[0.05] px-1 text-foreground underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40"
      >
        {label}
      </ObjectPageLink>
    );
  }
  return <span>{label}</span>;
}

/** An image, named: a remote load would leak who is reading. */
function ImageMention({ url, alt }: { url: string; alt: string }) {
  const label = `Image${alt.trim() ? `: ${alt.trim()}` : ""}`;
  const target = contentHref(url);
  const chip =
    "inline-flex max-w-full items-center rounded-md bg-foreground/[0.05] px-1.5 py-0.5 type-meta text-foreground/80 ring-1 ring-inset ring-foreground/10";
  return target.kind === "external" ? (
    <a
      href={target.href}
      target="_blank"
      rel={EXTERNAL_REL}
      className={`${chip} underline decoration-foreground/30 underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {label}
    </a>
  ) : (
    <span className={chip}>{label}</span>
  );
}

/** An image in the text: read by the pod when the page lends the read. */
function ContentImage({ url, alt }: { url: string; alt: string }) {
  const host = useContext(EmbedHostContext);
  const mention = <ImageMention url={url} alt={alt} />;
  if (!host?.useImage || !url) return mention;
  return (
    <DocumentImage
      key={url}
      src={url}
      alt={alt}
      documentId={host.documentId ?? null}
      useImage={host.useImage}
      mention={mention}
    />
  );
}

function renderNode(node: MdastNode): ReactNode {
  // A `:::synap-*` reference embed (a chart, a record, a cell): drawn from the
  // shared embed model, its author's prose under it. Frames (sections,
  // columns) are not embeds — the walker below draws their content.
  const embed = readEmbed(node as Parameters<typeof readEmbed>[0]);
  if (embed) {
    return (
      <EmbedBlock
        embed={embed}
        inline={node.type === "textDirective"}
        fallback={children({ children: embed.fallback })}
        node={node}
      />
    );
  }
  switch (node.type) {
    case "paragraph":
      // An image is a block of its own (a frame, a viewer): no `<p>` holds one.
      return node.children.some((c) => c.type === "image") ? (
        <div>{children(node)}</div>
      ) : (
        <p>{children(node)}</p>
      );
    case "heading": {
      // The object's own title is the page heading; content headings sit
      // under the section heading, so they start three levels down.
      const Tag = (["h4", "h5", "h6"] as const)[Math.min(node.depth, 3) - 1]!;
      return (
        <Tag
          className={`pt-1 text-foreground ${HEADING_CLASS[Math.min(node.depth, 3)]}`}
        >
          {children(node)}
        </Tag>
      );
    }
    case "thematicBreak":
      return <hr className="border-foreground/10" />;
    case "blockquote": {
      const alert = (node.data as { alert?: string } | undefined)?.alert;
      if (alert && ALERT_LABEL[alert]) {
        return (
          <div className="flex flex-col gap-1 rounded-lg bg-foreground/[0.04] px-3 py-2.5 ring-1 ring-inset ring-foreground/10">
            <p className="type-meta font-medium text-foreground/65">
              {ALERT_LABEL[alert]}
            </p>
            <div className="flex flex-col gap-2">{children(node)}</div>
          </div>
        );
      }
      return (
        <blockquote className="flex flex-col gap-2 border-l-2 border-foreground/15 pl-3 text-foreground/80">
          {children(node)}
        </blockquote>
      );
    }
    case "list": {
      const className = `flex flex-col gap-1 pl-5 ${node.ordered ? "list-decimal" : "list-disc"}`;
      return node.ordered ? (
        <ol className={className} start={node.start ?? undefined}>
          {children(node)}
        </ol>
      ) : (
        <ul className={className}>{children(node)}</ul>
      );
    }
    case "listItem":
      if (typeof node.checked === "boolean") {
        return (
          <li className="list-none">
            <span className="-ml-5 flex items-start gap-2">
              <input
                type="checkbox"
                checked={node.checked}
                readOnly
                disabled
                aria-label={node.checked ? "Done" : "Not done"}
                className="mt-1.5 shrink-0"
              />
              <span className="flex min-w-0 flex-col gap-1 [&>p]:inline">
                {children(node)}
              </span>
            </span>
          </li>
        );
      }
      return (
        <li className="[&>p]:mb-1 [&>p:last-child]:mb-0">{children(node)}</li>
      );
    case "code":
      if (isMermaidFence(node.lang))
        return <MermaidFence source={node.value} />;
      return (
        <pre className="overflow-x-auto rounded-lg bg-foreground/[0.05] px-3 py-2.5 font-mono type-meta leading-relaxed text-foreground/90">
          <code>{node.value}</code>
        </pre>
      );
    case "math":
      return (
        <pre className="overflow-x-auto rounded-lg bg-foreground/[0.05] px-3 py-2.5 font-mono type-meta text-foreground/90">
          <code>{node.value}</code>
        </pre>
      );
    case "html":
      return (
        <code className="whitespace-pre-wrap break-words font-mono type-meta text-foreground/75">
          {node.value}
        </code>
      );
    case "table":
      return (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left type-caption">
            <tbody>
              {node.children.map((row, r) => (
                <tr
                  key={r}
                  className="border-b border-foreground/[0.08] last:border-b-0"
                >
                  {row.children.map((cell, c) => {
                    const Cell = r === 0 ? "th" : "td";
                    return (
                      <Cell
                        key={c}
                        className={`px-2 py-1.5 align-top ${r === 0 ? "font-medium text-foreground" : ""}`}
                        style={{ textAlign: node.align?.[c] ?? undefined }}
                      >
                        {children(cell)}
                      </Cell>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "text":
      return node.value;
    case "emphasis":
      return <em>{children(node)}</em>;
    case "strong":
      return <strong className="font-semibold">{children(node)}</strong>;
    case "delete":
      return <del className="text-foreground/65">{children(node)}</del>;
    case "mark":
      return (
        <mark className="rounded-sm bg-warning/25 px-0.5 text-foreground">
          {children(node)}
        </mark>
      );
    case "inlineCode":
      return (
        <code className="rounded bg-foreground/[0.06] px-1 py-px font-mono type-meta">
          {node.value}
        </code>
      );
    case "break":
      return <br />;
    case "link": {
      // A reference (a marker, or a bare id written alone) is a chip that
      // names its object; any other link follows `contentHref`.
      const ref = objectRefOf(node.url);
      if (ref)
        return (
          <ObjectRefChip objectRef={ref} label={textOf(node as AnyNode)} />
        );
      return <ContentLink url={node.url}>{children(node)}</ContentLink>;
    }
    case "image":
      return <ContentImage url={node.url} alt={node.alt ?? ""} />;
    case "imageReference":
      return <ImageMention url="" alt={node.alt ?? ""} />;
    // A definition is the target of a reference link; the reference already
    // shows its words.
    case "definition":
      return null;
    case "footnoteReference":
      return <sup className="text-foreground/65">[{node.label ?? ""}]</sup>;
    default: {
      // Directives (`:::synap-section`, `:u[…]`) and anything newer than
      // this walker: draw what they hold, never drop the words.
      const loose = node as AnyNode;
      if (loose.children) return children(loose);
      return typeof loose.value === "string" ? loose.value : textOf(loose);
    }
  }
}

/**
 * `source` drawn read-only. Embeds arrive as directive nodes and are drawn by
 * `EmbedBlock` (a snapshot chart from its numbers; an HTML cell running in
 * its isolated frame; a record, a view or any other cell as a door). A body
 * already in its readable form simply has no embeds left. Object markers
 * (`[[entity:id|Ana]]`) and bare ids in prose (`linkObjectIds`) become chips
 * that name their object (`ObjectRefChip`); the rest follows `renderNode`.
 */
export default function MarkdownView({
  source,
  measure = "reading",
}: {
  source: string;
  measure?: ContentMeasure;
}) {
  const tree = useMemo(
    () => linkObjectIds(parseMarkdown(resolvePatternMarkers(source))),
    [source]
  );
  // The body's frame cap (`entityFrameNodes`) and its ONE status region for
  // every frame loading in it.
  const framed = useMemo(() => entityFrameNodes(tree), [tree]);
  const [loading, setLoading] = useState(0);
  const busy = useCallback(() => {
    setLoading((n) => n + 1);
    return () => setLoading((n) => n - 1);
  }, []);
  const body = useMemo<EmbedBody>(
    () => ({ mayFrameEntity: (node) => framed.has(node), busy }),
    [framed, busy]
  );
  return (
    <EmbedBodyContext.Provider value={body}>
      <div
        className={`flex min-w-0 ${contentMeasureClass(measure)} flex-col gap-3 break-words type-row-title leading-relaxed text-foreground/90`}
      >
        <span role="status" className="sr-only">
          {loading > 0 ? frameT()("renderer.loading", { subject: "cell" }) : ""}
        </span>
        {children(tree)}
      </div>
    </EmbedBodyContext.Provider>
  );
}
