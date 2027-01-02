"use client";

/**
 * Settings › Pod theme — re-skin the console with ONE theme file, for everyone. A
 * person's own light or dark choice is not here: it is theirs, on Profile and
 * security.
 *
 * A pod admin sees which theme is in force and can load a file (choose it,
 * paste it, or start from an example), CHECK it (the same compiler every page
 * read uses, so what passes here is what applies), apply it to the pod, or go
 * back to the console's own look. At rest only the theme in force and the
 * examples show; the file itself is behind "Edit the theme file", open by
 * itself on an unsaved edit or an error. The pod keeps the text (`consoleTheme`); the
 * console never serves it as written (`lib/theme-file.ts`). Format and tokens:
 * `themes/README.md`.
 */

import { useEffect, useRef, useState } from "react";
import {
  Accordion,
  AccordionItem,
  Button,
  Textarea,
  addToast,
} from "@heroui/react";
import { useRouter } from "next/navigation";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { newerExample } from "../../../../../lib/theme-marker";
import { DISCLOSURE_INDICATOR_PROPS } from "../../../../_lib/object/disclosure";
import { SectionCard } from "../../../components/section-card";
import { en, fr } from "./copy";
import { ResourceRowError } from "../../../components/resource-row";

const CATALOGS = { en, fr };
const API = "/api/console-theme";
/** The weight the pod and the compiler both bound a theme file to. */
const MAX_BYTES = 32 * 1024;

type Example = { id: string; name: string; version: number; css: string };
type Stored =
  | { state: "loading" }
  | { state: "failed" }
  | {
      state: "ready";
      supported: boolean;
      css: string | null;
      updatedAt: string | null;
      errors: string[];
      examples: Example[];
    };
type Check =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "ok" }
  | { state: "failed"; errors: string[] };

export function AppearanceSetting() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const router = useRouter();
  const [stored, setStored] = useState<Stored>({ state: "loading" });
  const [draft, setDraft] = useState("");
  const [check, setCheck] = useState<Check>({ state: "idle" });
  const [busy, setBusy] = useState(false);
  const [edited, setEdited] = useState(false);
  const [opened, setOpened] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const checkSeq = useRef(0);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    fetch(API, { cache: "no-store" })
      .then((r) =>
        r.ok ? r.json() : Promise.reject(new Error(String(r.status)))
      )
      .then((body) => {
        if (!live) return;
        setStored({ state: "ready", ...body });
        // The theme in force opens in the editor, so it can be changed, not only replaced.
        if (typeof body.css === "string") setDraft(body.css);
      })
      .catch(() => live && setStored({ state: "failed" }));
    return () => {
      live = false;
    };
  }, [attempt]);

  /** Check a draft: the newest answer wins, an older one that lands late is dropped. */
  const runCheck = (css: string) => {
    if (css.trim() === "") return setCheck({ state: "idle" });
    const seq = ++checkSeq.current;
    setCheck({ state: "checking" });
    fetch(API, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ css }),
    })
      .then((r) => r.json())
      .then((body: { ok?: boolean; errors?: string[] }) => {
        if (seq !== checkSeq.current) return;
        setCheck(
          body.ok
            ? { state: "ok" }
            : {
                state: "failed",
                errors: body.errors?.length ? body.errors : [t("apply.failed")],
              }
        );
      })
      .catch(() => {
        if (seq === checkSeq.current)
          setCheck({ state: "failed", errors: [t("apply.failed")] });
      });
  };

  const load = (css: string) => {
    setEdited(true);
    setDraft(css);
    runCheck(css);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_BYTES) {
      setCheck({ state: "failed", errors: [t("file.tooLarge")] });
      return;
    }
    try {
      load(await file.text());
    } catch {
      setCheck({ state: "failed", errors: [t("file.unreadable")] });
    }
  };

  const write = async (method: "PUT" | "DELETE") => {
    setBusy(true);
    try {
      const res = await fetch(API, {
        method,
        headers: { "Content-Type": "application/json" },
        body: method === "PUT" ? JSON.stringify({ css: draft }) : undefined,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          errors?: string[];
        };
        if (body.errors?.length)
          setCheck({ state: "failed", errors: body.errors });
        throw new Error(String(res.status));
      }
      addToast({
        title: t(method === "PUT" ? "apply.done" : "reset.done"),
        color: "success",
      });
      // The look is injected by the root layout: render it again, in place, so
      // open frames keep their state and take the new tokens.
      router.refresh();
      setEdited(false);
      setAttempt((n) => n + 1);
      setBusy(false);
    } catch {
      setBusy(false);
      addToast({
        title: t(method === "PUT" ? "apply.failed" : "reset.failed"),
        description: t(
          method === "PUT" ? "apply.failedHint" : "reset.failedHint"
        ),
        color: "danger",
      });
    }
  };

  const downloadStarter = () => {
    const starter =
      stored.state === "ready"
        ? stored.examples.find((e) => e.id === "starter")
        : undefined;
    if (!starter) return;
    const url = URL.createObjectURL(
      new Blob([starter.css], { type: "text/css" })
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "my-console.theme.css";
    link.click();
    URL.revokeObjectURL(url);
  };

  // A theme older than the example it came from (the draft opens as the stored one).
  const newer =
    stored.state === "ready" ? newerExample(draft, stored.examples) : null;
  const needsEditor =
    edited ||
    check.state === "failed" ||
    (stored.state === "ready" && stored.errors.length > 0);

  return (
    <SectionCard title={t("title")} hint={t("hint")}>
      <div className="flex flex-col gap-4">
        <Status
          stored={stored}
          t={t}
          locale={locale}
          onRetry={() => {
            setStored({ state: "loading" });
            setAttempt((n) => n + 1);
          }}
        />

        {stored.state === "ready" && stored.supported ? (
          <div className="flex flex-col gap-3">
            {newer ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="type-meta text-foreground/75">
                  {t("update.notice", { name: newer.name })}
                </p>
                <Button
                  size="sm"
                  variant="flat"
                  onPress={() => load(newer.css)}
                >
                  {t("update.action", { name: newer.name })}
                </Button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <span className="type-meta text-foreground/65">
                {t("examples.title")}
              </span>
              {stored.examples
                .filter((e) => e.id !== "starter")
                .map((e) => (
                  <Button
                    key={e.id}
                    size="sm"
                    variant="flat"
                    onPress={() => load(e.css)}
                  >
                    {t("examples.use", { name: e.name })}
                  </Button>
                ))}
            </div>

            <Accordion
              className="px-0"
              variant="light"
              selectedKeys={needsEditor || opened ? ["edit"] : []}
              onSelectionChange={(keys) =>
                setOpened(keys === "all" || keys.has("edit"))
              }
            >
              <AccordionItem
                key="edit"
                aria-label={t("edit")}
                {...DISCLOSURE_INDICATOR_PROPS}
                title={<span className="type-caption">{t("edit")}</span>}
              >
                <div className="flex flex-col gap-3 pb-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="light" onPress={downloadStarter}>
                      {t("starter.download")}
                    </Button>
                    <Button
                      size="sm"
                      variant="light"
                      onPress={() => fileInput.current?.click()}
                    >
                      {t("file.choose")}
                    </Button>
                    <input
                      ref={fileInput}
                      type="file"
                      accept=".css,text/css"
                      className="sr-only"
                      tabIndex={-1}
                      aria-hidden
                      onChange={(e) => {
                        void onFile(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </div>

                  <Textarea
                    label={t("draft.label")}
                    placeholder={t("draft.placeholder")}
                    value={draft}
                    onValueChange={(v) => {
                      setEdited(true);
                      setDraft(v);
                      setCheck({ state: "idle" });
                    }}
                    onBlur={() =>
                      draft && check.state === "idle" && runCheck(draft)
                    }
                    minRows={8}
                    maxRows={20}
                    classNames={{ input: "font-mono type-meta" }}
                  />

                  <CheckResult check={check} t={t} />

                  <Button
                    className="self-start"
                    color="primary"
                    isDisabled={check.state !== "ok" || busy}
                    isLoading={busy}
                    onPress={() => void write("PUT")}
                  >
                    {t("apply")}
                  </Button>
                </div>
              </AccordionItem>
            </Accordion>

            {stored.css ? (
              <Button
                className="self-start"
                variant="flat"
                isDisabled={busy}
                onPress={() => void write("DELETE")}
              >
                {t("reset")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </SectionCard>
  );
}

type T = ReturnType<typeof useT<typeof en>>;

function Status({
  stored,
  t,
  locale,
  onRetry,
}: {
  stored: Stored;
  onRetry: () => void;
  t: T;
  locale: string;
}) {
  if (stored.state === "loading")
    return <p className="type-caption text-foreground/65">…</p>;
  if (stored.state === "failed")
    return (
      <ResourceRowError
        message={`${t("status.loadFailed")}. ${t("status.loadFailedHint")}`}
        onRetry={onRetry}
      />
    );
  if (!stored.supported)
    return (
      <p className="type-caption text-foreground/75">
        {t("status.unsupported")}
      </p>
    );
  if (stored.errors.length)
    return (
      <div role="alert" className="type-meta text-status-down">
        <p>{t("status.invalid")}</p>
        <ul className="mt-1 list-disc pl-5">
          {stored.errors.map((e) => (
            <li key={e}>{e}</li>
          ))}
        </ul>
      </div>
    );
  if (stored.css && stored.updatedAt)
    return (
      <p className="type-caption text-foreground/75">
        {t("status.custom", {
          when: new Date(stored.updatedAt).toLocaleString(locale, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        })}
      </p>
    );
  return (
    <p className="type-caption text-foreground/75">{t("status.default")}</p>
  );
}

function CheckResult({ check, t }: { check: Check; t: T }) {
  if (check.state === "idle") return null;
  if (check.state === "checking")
    return (
      <p className="type-meta text-foreground/65">{t("check.checking")}</p>
    );
  if (check.state === "ok")
    return <p className="type-meta text-status-healthy">{t("check.ok")}</p>;
  return (
    <div role="alert" className="type-meta text-status-down">
      <p>{t("check.failed")}</p>
      <ul className="mt-1 list-disc pl-5">
        {check.errors.map((e) => (
          <li key={e}>{e}</li>
        ))}
      </ul>
    </div>
  );
}
