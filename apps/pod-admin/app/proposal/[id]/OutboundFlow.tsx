"use client";

/**
 * An action on the OUTSIDE WORLD drawn as what will happen (founder, 29 Nov
 * 2026, plan 3.7; design fe9803a4 §4.1 and §6.6):
 *
 *   [who sends] ── what leaves ──▶ [service mark] where it lands
 *                                   as <account> · to <recipient>
 *               ◀── what comes back (before: what to expect; after: what came)
 *   Can't be unsent once approved.
 *
 * A horizontal flow from the small breakpoint, a vertical stack on a phone.
 * It draws the shared reading (`reading.body.kind === "outbound"`,
 * `@synap-core/types/proposals/readings/outbound.ts`) and decides nothing:
 * the destination, the account's label and the recipient are what the pod
 * joined within the viewer's floor (`review.outbound`); a part it could not
 * name is absent, never guessed. A tool run's arguments are drawn by
 * `ToolRunArguments` under it (they can be edited there), so the flow draws
 * the payload only for a message (its text, whole) and a deploy (its facts).
 */

import Link from "next/link";
import type { ReactNode } from "react";
import { BesideFirstLink } from "../../_lib/beside/beside-door";
import { ArrowDown, ArrowLeft, ArrowRight, Server } from "lucide-react";
import { formatRelative } from "@synap-core/types/value-format";
import type { OutboundFlow as Flow } from "@synap-core/types/proposals/readings";
import { useConsoleLocale } from "../../../lib/i18n/locale-provider";
import { AgentMark, PersonAvatar } from "../../_lib/object/provenance-chips";
import { ServiceMark } from "../../_lib/object/service-mark";
import { proposalPageT } from "./copy";

/** What came back, as a mark word. */
const GOT = {
  sent: "outbound.got.sent",
  held: "outbound.got.held",
  done: "outbound.got.done",
} as const;

const CHIP =
  "inline-flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-foreground";

function Origin({
  from,
  requester,
}: {
  from: Flow["from"];
  requester: string | null;
}) {
  const t = proposalPageT();
  if (from.kind === "pod") {
    return (
      <span data-outbound-from="pod" className={CHIP}>
        <span
          aria-hidden
          className="flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full bg-foreground/10 text-foreground/80"
        >
          <Server className="h-3 w-3" />
        </span>
        {t("outbound.from.pod")}
      </span>
    );
  }
  const name =
    from.name ??
    (from.kind === "person" ? requester : null) ??
    t("outbound.from.person");
  return (
    <span data-outbound-from={from.kind} className={CHIP}>
      {from.kind === "agent" ? (
        <AgentMark name={name} />
      ) : (
        <PersonAvatar name={name} />
      )}
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * A door to what the flow names: a conversation opens beside the page first
 * (side panel first, 16 Dec 2026), any other object on its page.
 */
function RefLink({
  refTo,
  href,
  className,
  children,
  ...data
}: {
  refTo: { kind: string; id: string };
  href: string;
  className: string;
  children: ReactNode;
  "data-outbound-recipient"?: string;
}) {
  if (refTo.kind === "channel") {
    return (
      <BesideFirstLink
        kind="channel"
        id={refTo.id}
        href={href}
        className={className}
        {...data}
      >
        {children}
      </BesideFirstLink>
    );
  }
  return (
    <Link href={href} className={className} {...data}>
      {children}
    </Link>
  );
}

function Destination({ to }: { to: Flow["to"] }) {
  const t = proposalPageT();
  const recipient = to.recipient;
  const recipientHref = recipient?.ref
    ? `/open/${recipient.ref.kind}/${recipient.ref.id}`
    : null;
  const account = to.account
    ? to.account.label
      ? t("outbound.as", { account: to.account.label })
      : t("outbound.yourConnection")
    : null;
  return (
    <span data-outbound-to="" className="flex min-w-0 flex-col gap-0.5">
      <span className={CHIP}>
        <ServiceMark service={to.serviceId ?? to.name} size={18} decorative />
        <span className="truncate">
          {recipient ? (
            recipientHref && recipient.ref ? (
              <RefLink
                refTo={recipient.ref}
                href={recipientHref}
                data-outbound-recipient=""
                className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70"
              >
                {recipient.name}
              </RefLink>
            ) : (
              <span data-outbound-recipient="">{recipient.name}</span>
            )
          ) : (
            to.name
          )}
        </span>
      </span>
      {/* The service is named once: in the chip when no one receives it,
          here beside the place otherwise. */}
      {(recipient || to.place) && (
        <span className="text-[12.5px] text-foreground/70">
          {[recipient ? to.name : null, to.place].filter(Boolean).join(" · ")}
        </span>
      )}
      {account && (
        <span
          data-outbound-account=""
          className="text-[12.5px] text-foreground/70"
        >
          {account}
        </span>
      )}
      {to.host && (
        <span className="break-all font-mono text-[12px] text-foreground/60">
          {to.host}
        </span>
      )}
    </span>
  );
}

/** The arrow carrying what leaves: right from `sm`, down on a phone. */
function Carries({ label }: { label: string }) {
  return (
    <span
      data-outbound-sends=""
      className="flex min-w-0 shrink-0 items-center gap-1.5 text-[12.5px] text-foreground/65 sm:flex-1 sm:justify-center"
    >
      <span
        aria-hidden
        className="hidden h-px flex-1 bg-foreground/20 sm:block"
      />
      <span>{label}</span>
      <ArrowRight aria-hidden className="hidden h-3.5 w-3.5 sm:block" />
      <ArrowDown aria-hidden className="h-3.5 w-3.5 sm:hidden" />
    </span>
  );
}

function Returns({ returns }: { returns: Flow["returns"] }) {
  const t = proposalPageT();
  const locale = useConsoleLocale();
  const got = returns.got;
  if (!got && !returns.expect) return null;
  return (
    <p
      data-outbound-returns={got ? got.status : "expect"}
      className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12.5px] text-foreground/70"
    >
      <ArrowLeft aria-hidden className="h-3.5 w-3.5" />
      {got ? (
        <>
          <span className="font-medium text-foreground/85">
            {t(GOT[got.status])}
          </span>
          {got.at && (
            <span>· {formatRelative(got.at, Date.now(), { locale })}</span>
          )}
          {got.ref && (
            <RefLink
              refTo={got.ref}
              href={`/open/${got.ref.kind}/${got.ref.id}`}
              className="underline decoration-foreground/30 underline-offset-2 hover:decoration-foreground/70"
            >
              {t("outbound.openConversation")}
            </RefLink>
          )}
        </>
      ) : (
        <span>{returns.expect}</span>
      )}
    </p>
  );
}

export function OutboundFlowView({
  flow,
  requester = null,
}: {
  flow: Flow;
  /** Who asked, when a person did (the reading names only an AI). */
  requester?: string | null;
}) {
  const t = proposalPageT();
  const text = flow.sends.text;
  const lines = flow.sends.lines.filter(Boolean);
  return (
    <section
      aria-label={flow.sentence}
      data-outbound-flow={flow.type}
      className="flex flex-col gap-3 rounded-lg bg-foreground/[0.03] px-4 py-3.5 ring-1 ring-inset ring-foreground/10"
    >
      <p
        data-outbound-sentence=""
        className="text-[13px] font-medium text-foreground"
      >
        {flow.sentence}
      </p>
      <div className="flex min-w-0 flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
        <Origin from={flow.from} requester={requester} />
        <Carries label={flow.sends.label} />
        <Destination to={flow.to} />
      </div>
      {text && (
        <div
          data-outbound-text=""
          className="flex flex-col gap-1 rounded-md bg-background px-3 py-2.5 text-[13px] leading-relaxed text-foreground/90 ring-1 ring-inset ring-foreground/10"
        >
          {flow.sends.subject && (
            <span className="font-medium">{flow.sends.subject}</span>
          )}
          <span className="whitespace-pre-wrap break-words">{text}</span>
        </div>
      )}
      {lines.length > 0 && (
        <ul
          data-outbound-lines=""
          className="flex flex-col gap-0.5 font-mono text-[12.5px] text-foreground/80"
        >
          {lines.map((line) => (
            <li key={line} className="break-all">
              {line}
            </li>
          ))}
        </ul>
      )}
      <Returns returns={flow.returns} />
      {flow.reversible === false && !flow.returns.got && (
        <p
          data-outbound-irreversible=""
          className="text-[12.5px] text-foreground/70"
        >
          {flow.type === "message"
            ? t("outbound.unsendable")
            : t("outbound.irreversible")}
        </p>
      )}
    </section>
  );
}
