"use client";

/**
 * The two ends of a comment on a lab preview (`preview-comment-model.ts`):
 * `PreviewBar`, on the preview, names the build and opens the person's own
 * pod in a new tab (the first time it asks for that pod's address, and this
 * browser keeps it); `ArrivingComment`, on their pod, shows the one comment
 * box over the work session, with the preview's screen filled in.
 */

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalHeader,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@heroui/react";
import { resolveObjectNoun } from "@synap-core/types/vocabulary";
import {
  useConsoleLocale,
  useT,
} from "../../../../../lib/i18n/locale-provider";
import { en, fr } from "./copy";
import { CommentPanel } from "./local-pack-comment";
import { screenShownOf } from "./local-pack-comment-model";
import { bannerState } from "./local-pack-model";
import { useLocalPack } from "./local-pack-provider";
import {
  ARRIVING_COMMENT_PARAM,
  HOME_POD_KEY,
  homeOrigin,
  previewCommentHref,
  readArrivingComment,
  type ArrivingCommentLink,
  type PreviewBuild,
} from "./preview-comment-model";

const CATALOGS = { en, fr };

function keptHome(): string | null {
  try {
    return homeOrigin(localStorage.getItem(HOME_POD_KEY) ?? "");
  } catch {
    return null;
  }
}

function keepHome(home: string): void {
  try {
    localStorage.setItem(HOME_POD_KEY, home);
  } catch {
    // A browser that keeps nothing asks again next time.
  }
}

function openComment(home: string, preview: PreviewBuild): void {
  const { pathname, search } = window.location;
  const href = previewCommentHref(home, preview, {
    pathname,
    search,
    width: window.innerWidth,
    height: window.innerHeight,
  });
  window.open(href, "_blank", "noopener");
}

export function PreviewBar({ preview }: { preview: PreviewBuild | null }) {
  const t = useT(CATALOGS);
  const pack = useLocalPack();
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const [wrong, setWrong] = useState(false);
  // A connected local pack has its own line, with its own Comment.
  if (!preview || bannerState(pack.connection, pack.tab, pack.settings)) {
    return null;
  }
  const go = () => {
    const home = homeOrigin(typed);
    if (!home) {
      setWrong(true);
      return;
    }
    keepHome(home);
    setAsking(false);
    openComment(home, preview);
  };
  return (
    <div
      role="status"
      data-preview-bar=""
      className="fixed inset-x-2 bottom-24 z-50 mx-auto flex w-fit max-w-[calc(100vw-1rem)] items-center gap-3 rounded-large border border-divider bg-content1 px-3 py-1 text-small"
    >
      <span className="min-w-0 truncate font-medium">
        {t("localPack.preview.label", { tag: preview.build.tag })}
      </span>
      <Popover
        placement="top-end"
        isOpen={asking}
        onOpenChange={(open) => {
          const home = open ? keptHome() : null;
          if (home) openComment(home, preview);
          else setAsking(open);
        }}
      >
        <PopoverTrigger>
          <Button size="sm" variant="light" data-preview-comment="">
            {t("localPack.comment")}
          </Button>
        </PopoverTrigger>
        <PopoverContent aria-label={t("localPack.comment")} className="w-80">
          <form
            className="flex w-full flex-col gap-3 p-2"
            onSubmit={(e) => {
              e.preventDefault();
              go();
            }}
          >
            <Input
              autoFocus
              size="sm"
              label={t("localPack.preview.home")}
              placeholder="admin.example.com"
              description={t("localPack.preview.why")}
              inputMode="url"
              autoCapitalize="none"
              value={typed}
              onValueChange={(v) => {
                setTyped(v);
                setWrong(false);
              }}
              isInvalid={wrong}
              errorMessage={t("localPack.preview.wrong")}
            />
            <Button
              type="submit"
              size="sm"
              color="primary"
              className="self-end"
              isDisabled={!typed.trim()}
            >
              {t("localPack.preview.continue")}
            </Button>
          </form>
        </PopoverContent>
      </Popover>
    </div>
  );
}

const noop = () => undefined;

export function ArrivingComment() {
  const t = useT(CATALOGS);
  const locale = useConsoleLocale();
  const pathname = usePathname();
  const [link, setLink] = useState<ArrivingCommentLink | null>(null);
  useEffect(() => {
    const found = readArrivingComment(pathname, window.location.search);
    if (found) setLink(found);
  }, [pathname]);
  if (!link) return null;
  const { kind } = screenShownOf(link.screen.pathname);
  // An object lives on the lab, so only its kind can be named here.
  const seen =
    kind === "page" ? link.screen.pathname : resolveObjectNoun(kind, locale);
  const close = () => {
    setLink(null);
    // Read once: a reload of the session page does not ask again.
    const url = new URL(window.location.href);
    url.searchParams.delete(ARRIVING_COMMENT_PARAM);
    window.history.replaceState(window.history.state, "", url);
  };
  return (
    <Modal isOpen onClose={close} size="md" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1 pr-12 type-row-title font-semibold">
          <span>{t("localPack.preview.title")}</span>
          <span className="truncate type-meta font-normal text-foreground/70">
            {link.target.build.tag} · {seen}
          </span>
        </ModalHeader>
        <ModalBody className="px-3 pb-4">
          <CommentPanel
            target={link.target}
            screen={link.screen}
            onViewerChange={noop}
          />
        </ModalBody>
      </ModalContent>
    </Modal>
  );
}
