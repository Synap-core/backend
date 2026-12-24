import { describe, it, expect } from "vitest";
import {
  INTENT_MIN_COVERAGE,
  matchIntents,
  meaningfulWords,
  sameStrength,
  stronger,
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

  it("makes singular and plural meet on the -ent nouns (the plural goes first)", () => {
    // "client" -> "cli" beside "clients" -> "client" was the defect: one
    // longest-suffix pass strips -ent from the singular only.
    for (const [one, many] of [
      ["client", "clients"],
      ["content", "contents"],
      ["document", "documents"],
      ["comment", "comments"],
      ["payment", "payments"],
      ["article", "articles"],
      ["paiement", "paiements"],
      ["contenu", "contenus"],
    ] as const) {
      expect(meaningfulWords(one), `${one}/${many}`).toEqual(
        meaningfulWords(many)
      );
      expect(meaningfulWords(one).length).toBe(1);
    }
    // Non-vacuity: different words stay different.
    expect(meaningfulWords("client")).not.toEqual(meaningfulWords("content"));
  });

  it("drops the French elisions d', m', c' with l', j', n', qu', s', t'", () => {
    expect(meaningfulWords("plan d’action")).toEqual(["plan", "action"]);
    expect(meaningfulWords("m’envoyer c’est")).toEqual(
      meaningfulWords("envoyer")
    );
  });

  it("a text of only glue words has no meaningful words", () => {
    expect(meaningfulWords("how do I")).toEqual([]);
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

  it("one shared word routes nothing: 'list my clients' is not 'add a client'", () => {
    expect(
      matchIntents("list my clients", [intent("add a client")])
    ).toBeNull();
    // Two-word phrases do not route on one word either.
    expect(
      matchIntents("log in to the site", [intent("log expense")])
    ).toBeNull();
    // Two shared words of a three-word phrase do.
    expect(
      matchIntents("clients to add", [intent("add a client")])?.match
    ).toBe("words");
  });

  it("a one-word phrase matches only a request that IS that word", () => {
    expect(
      matchIntents("post a bug in the tracker", [intent("post")])
    ).toBeNull();
    expect(matchIntents("please post", [intent("post")])).toMatchObject({
      match: "phrase",
    });
  });

  it("a request or a phrase of only glue words matches nothing", () => {
    expect(matchIntents("how do I", [intent("how to")])).toBeNull();
    expect(matchIntents("write a post", [intent("how to")])).toBeNull();
  });

  it("returns the request's words as written, not stems", () => {
    const hit = matchIntents("Rédige-moi un post LinkedIn", [
      intent("rédiger un post LinkedIn"),
    ]);
    expect(hit?.words).toEqual(["rédige", "post", "linkedin"]);
    expect(hit?.requestWords).toBe(3);
  });

  it("stronger: phrase, then more words, then coverage", () => {
    const three = matchIntents("write our brand story", [
      intent("write our brand story"),
    ])!;
    const two = matchIntents("write our brand story", [intent("brand story")])!;
    expect(stronger(three, two)).toBe(true);
    expect(sameStrength(three, two)).toBe(false);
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
