/**
 * "From": what gave a holder its access, as a door to where that is set. No
 * page for it: the same words, not a link.
 */

import Link from "next/link";

const SHELL =
  "rounded-md px-1.5 py-0.5 text-[11.5px] ring-1 ring-inset ring-foreground/15";

export function SourceDoor({
  label,
  href,
}: {
  label: string;
  href: string | null;
}) {
  return href ? (
    <Link
      href={href}
      className={`${SHELL} text-foreground/80 hover:bg-content2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40`}
    >
      {label}
    </Link>
  ) : (
    <span className={`${SHELL} text-foreground/70`}>{label}</span>
  );
}
