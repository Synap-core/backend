import { describe, it, expect } from "vitest";
import {
  INTENT_MIN_COVERAGE,
  matchIntents,
  meaningfulWords,
  sameStrength,
} from "./space-intents.js";

const intent = (phrase: string, locale?: string) => ({
  phrase,
  ...(locale ? { locale } : {}),
});

describe("meaningfulWords: case, accents, stopwords, stems", () => {
  it("folds accents and case, in French and English", () => {
    expect(meaningfulWords("Rédiger")).toEqual(meaningfulWords("REDIGER"));
    expect(meaningfulWords("é")).toEqual(meaningfulWords("e"));
  });

  it("drops English and French glue words and elisions", () => {
    expect(meaningfulWords("I would like to write the article")).toEqual(
      meaningfulWords("write article")
    );
    expect(meaningfulWords("J’aimerais écrire l’article")).toEqual(
      meaningfulWords("écrire article")
    );
  });

  it("makes plural and conjugation meet", () => {
    expect(meaningfulWords("posts")).toEqual(meaningfulWords("post"));
    expect(meaningfulWords("rédige")).toEqual(meaningfulWords("rédiger"));
    expect(meaningfulWords("dépenses")).toEqual(meaningfulWords("dépense"));
  });

  it("a text of only glue words keeps them; empty text has none", () => {
    expect(meaningfulWords("to be or not to be").length).toBeGreaterThan(0);
    expect(meaningfulWords("   ")).toEqual([]);
  });
});

describe("matchIntents", () => {
  const intents = [
    intent("write a LinkedIn post", "en"),
    intent("rédiger un post LinkedIn", "fr"),
    intent("plan the editorial calendar", "en"),
  ];

  it("a whole declared phrase inside a longer request is a PHRASE match, naming the phrase", () => {
    const hit = matchIntents(
      "Please write a LinkedIn post about the launch",
      intents
    );
    expect(hit).toMatchObject({
      phrase: "write a LinkedIn post",
      locale: "en",
      match: "phrase",
      coverage: 1,
    });
  });

  it("the same request in French reaches the French phrase, accents and glue folded", () => {
    const hit = matchIntents(
      "Rédige-moi un post LinkedIn sur le lancement",
      intents
    );
    expect(hit).toMatchObject({
      phrase: "rédiger un post LinkedIn",
      locale: "fr",
      match: "phrase",
    });
  });

  it("the same words in another ORDER are a words match, never a phrase match", () => {
    const hit = matchIntents("LinkedIn post to write", intents);
    expect(hit?.match).toBe("words");
    expect(hit?.coverage).toBe(1);
  });

  it("half of a phrase's words is enough; less is no match", () => {
    expect(INTENT_MIN_COVERAGE).toBe(0.5);
    // 2 of 3 meaningful words (plan, editorial).
    expect(matchIntents("plan the editorial team", intents)?.match).toBe(
      "words"
    );
    // 1 of 4 meaningful words: not enough.
    expect(
      matchIntents("calendar", [intent("plan the weekly editorial calendar")])
    ).toBeNull();
  });

  it("a phrase match beats a words match, whatever the order they were declared in", () => {
    const hit = matchIntents("write a LinkedIn post", [
      intent("post LinkedIn write"),
      intent("write a LinkedIn post"),
    ]);
    expect(hit?.phrase).toBe("write a LinkedIn post");
    expect(hit?.match).toBe("phrase");
  });

  it("nothing shared, nothing declared, nothing asked: null, never an error", () => {
    expect(matchIntents("what is the weather tomorrow", intents)).toBeNull();
    expect(matchIntents("write a post", undefined)).toBeNull();
    expect(matchIntents("write a post", [])).toBeNull();
    expect(matchIntents("   ", intents)).toBeNull();
  });

  it("sameStrength says when two spaces cannot be told apart", () => {
    const a = matchIntents("write our brand story", [
      intent("write our brand story"),
    ]);
    const b = matchIntents("write our brand story", [
      intent("écrire notre histoire"),
      intent("write our brand story"),
    ]);
    const c = matchIntents("brand story", [intent("write our brand story")]);
    expect(a && b && sameStrength(a, b)).toBe(true);
    expect(a && c && sameStrength(a, c)).toBe(false);
  });
});
