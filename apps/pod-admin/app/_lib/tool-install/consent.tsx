"use client";

/**
 * The consent step of the one install flow (decision 8023c577): what the
 * tool installs on the chosen computer's system, the folders it reads or
 * writes (a folder setting shows the path the person typed), the sites and
 * hardware it uses, the program it starts at sign-in (by its derived name),
 * and the steps the person will be asked to do once it is installed. Every
 * fact is the pod's (`installations.forCapability` → `consent`); a block
 * the pod cannot read is said, never shown as nothing.
 */

import { CircleAlert } from "lucide-react";
import { platformLabel } from "@synap-core/types/computers";
import { humanizeToken } from "@synap-core/types/vocabulary";
import { useT } from "../../../lib/i18n/locale-provider";
import { ExitLink } from "../../../lib/exit-link";
import { publisherExit } from "../../../lib/open-in";
import { en, fr } from "./copy";
import { consentFor, type Draft, type InstallConsent } from "./model";

const CATALOGS = { en, fr };

type Step = InstallConsent["systems"][number]["steps"][number];

export function ToolConsent({
  consent,
  os,
  computerName,
  draft,
}: {
  consent: InstallConsent;
  /** The chosen computer's system (`process.platform`), when it reported one. */
  os: string | null;
  computerName: string;
  draft: Draft;
}) {
  const t = useT(CATALOGS);
  if (consent.problem)
    return (
      <p
        role="alert"
        className="flex items-start gap-2 text-[12.5px] text-status-down"
      >
        <CircleAlert size={14} className="mt-0.5 shrink-0" />
        {t("install.consentBroken", { problem: consent.problem })}
      </p>
    );
  const facts = consentFor(consent, os, draft);
  const system = platformLabel(os) ?? humanizeToken(os ?? "");
  const stepLine = (s: Step): string => {
    if (s.kind === "download")
      return t(
        s.pinned ? "consent.step.downloadPinned" : "consent.step.download",
        {
          from: s.from,
        }
      );
    if (s.kind === "script") return t("consent.step.script", { name: s.name });
    return t(
      s.removes ? "consent.step.packageRemove" : "consent.step.package",
      {
        name: s.name,
        manager: humanizeToken(s.manager),
      }
    );
  };
  return (
    <div className="flex flex-col gap-3" data-consent="">
      <Group heading={t("consent.installs", { system })}>
        {facts.steps === null ? (
          <li>{t("consent.noSystem", { system })}</li>
        ) : (
          facts.steps.map((s, i) => <li key={i}>{stepLine(s)}</li>)
        )}
      </Group>
      {facts.folders.length > 0 && (
        <Group heading={t("consent.folders")}>
          {facts.folders.map((f, i) => {
            const path = f.path ?? t("consent.folder.chosen");
            return (
              <li key={i} className="break-all">
                {t(
                  f.access === "rw" ? "consent.folder.rw" : "consent.folder.r",
                  {
                    path,
                  }
                )}
              </li>
            );
          })}
        </Group>
      )}
      {(facts.network.length > 0 || facts.devices.length > 0) && (
        <ul className="flex flex-col gap-0.5 text-[12px] text-foreground/70">
          {facts.network.length > 0 && (
            <li>
              {facts.network.includes("*")
                ? t("consent.networkAny")
                : t("consent.network", { hosts: facts.network.join(", ") })}
            </li>
          )}
          {facts.devices.length > 0 && (
            <li>
              {t("consent.uses", {
                what: facts.devices.map((d) => humanizeToken(d)).join(", "),
              })}
            </li>
          )}
        </ul>
      )}
      {facts.loginItem && (
        <Group heading={t("consent.loginItem")}>
          <li>
            {t("consent.loginItemLine", {
              name: facts.loginItem.name,
              computer: computerName,
              restart: facts.loginItem.restart,
            })}
          </li>
        </Group>
      )}
      {facts.postInstall && (
        <Group heading={t("consent.postInstall")} ordered>
          {facts.postInstall.steps.map((s, i) => (
            <li key={i}>{s}</li>
          ))}
        </Group>
      )}
      {facts.postInstall?.url && publisherExit(facts.postInstall.url) && (
        <ExitLink
          exit={publisherExit(facts.postInstall.url)!}
          label={t("consent.help")}
        />
      )}
    </div>
  );
}

function Group({
  heading,
  ordered = false,
  children,
}: {
  heading: string;
  ordered?: boolean;
  children: React.ReactNode;
}) {
  const List = ordered ? "ol" : "ul";
  return (
    <div className="flex flex-col gap-1">
      <p className="text-[12.5px] font-medium text-foreground">{heading}</p>
      <List
        className={`flex flex-col gap-0.5 pl-5 text-[12px] text-foreground/70 ${ordered ? "list-decimal" : "list-disc"}`}
      >
        {children}
      </List>
    </div>
  );
}
