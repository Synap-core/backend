import type { ReactNode } from "react";
import { ResourceRowSkeleton } from "./resource-row";

/**
 * The title block every console page opens with: name, one line on what the
 * page is for, and optional page-level actions on the right.
 */
export function PageHeader({
  title,
  description,
  actions,
  leading,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  /** A mark beside the title block (a place's identity mark). */
  leading?: ReactNode;
}) {
  const titleBlock = (
    <div className="flex min-w-0 flex-col gap-1">
      <h1 className="font-heading text-[22px] font-medium tracking-tight text-foreground">
        {title}
      </h1>
      {description && (
        <p className="max-w-2xl text-[13px] text-foreground/65">
          {description}
        </p>
      )}
    </div>
  );
  return (
    <header className="mb-6 flex flex-wrap items-start justify-between gap-3">
      {leading ? (
        <div className="flex min-w-0 items-start gap-3">
          {leading}
          {titleBlock}
        </div>
      ) : (
        titleBlock
      )}
      {actions && (
        // Capped at the row so a phone wraps the actions instead of
        // scrolling the page sideways.
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {actions}
        </div>
      )}
    </header>
  );
}

/** A console page's column width (`PageShell`). */
export type PageWidth = "console" | "personal" | "wide";

/**
 * Width → column classes. Pure and exported so the rule runs in a test (the
 * `receiverWidthClass` lesson: a width prop proven only by its signature is
 * not proven).
 */
export function pageShellClass(width: PageWidth): string {
  if (width === "personal") return "max-w-[900px] py-10";
  // An object page with a rail (a session): the body keeps its reading
  // measure and the rail sits beside it (founder, 2026-10-28, layout A).
  if (width === "wide") return "max-w-[1480px] py-6";
  return "max-w-[1100px] py-6";
}

/**
 * The column every console page sits in — one width and one gutter for all
 * of them, so moving between pages never shifts the content edge.
 * `personal` is the narrower column of the self-service pages (Connected,
 * My vault, My devices), which sit outside the console's side nav. `wide`
 * is an object page that carries a rail beside its body.
 */
export function PageShell({
  children,
  className,
  width = "console",
}: {
  children: ReactNode;
  className?: string;
  width?: PageWidth;
}) {
  return (
    <div
      className={[
        "mx-auto px-4 sm:px-6",
        pageShellClass(width),
        className ?? "",
      ].join(" ")}
    >
      {children}
    </div>
  );
}

/**
 * A page's loading shape without its shell: a header placeholder over a list
 * of row placeholders, so the content lands where the skeleton stood.
 */
export function PageSkeleton({
  rows = 4,
  label = "Loading…",
}: {
  rows?: number;
  label?: string;
}) {
  return (
    <div role="status" aria-busy="true" aria-label={label}>
      <div className="mb-6 flex flex-col gap-2">
        <div className="h-6 w-40 rounded bg-foreground/10 shimmer-pulse" />
        <div className="h-3 w-full max-w-sm rounded bg-foreground/[0.07] shimmer-pulse" />
      </div>
      <div className="rounded-lg bg-foreground/[0.02] ring-1 ring-inset ring-foreground/10">
        <ResourceRowSkeleton count={rows} />
      </div>
    </div>
  );
}

/** The Suspense fallback of a console page. */
export function PageFallback({ rows }: { rows?: number }) {
  return (
    <PageShell>
      <PageSkeleton rows={rows} />
    </PageShell>
  );
}
