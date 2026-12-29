"use client";

import { trpc } from "../../../lib/trpc";
import { PAGE_VARIABLES, pageDate } from "../object/content/made-page";
import { usePageLanguage } from "./words";

/** The document as it is made from: its text, its facts, and their words. */
export function useSource(documentId: string) {
  // Fresh each time it opens: the live editor changes the text without
  // telling this page.
  const text = trpc.documents.get.useQuery(
    { documentId, format: "readable" },
    { retry: false, staleTime: 0 }
  );
  const lang = usePageLanguage();
  const facts = trpc.documents.pageVariables.useQuery(
    { documentId },
    { retry: false }
  );
  const said = {
    title: text.data?.document.title,
    owner: facts.data?.owner,
    date: pageDate(facts.data?.date ?? null, lang),
  };
  /** Only those there is something to say for. */
  const values = PAGE_VARIABLES.flatMap(
    (name): [(typeof PAGE_VARIABLES)[number], string][] => {
      const value = said[name];
      return value ? [[name, value]] : [];
    }
  );
  return { text, facts, lang, values };
}
