-- 0472 — search_library intent (Libraries design b6ad886c, P3; founder
-- decisions of 30 Nov 2026: one search_library door)
--
-- What a capability DOES is a row, not a TypeScript union (0283). A library
-- is an entity wearing the `library` role: items of one kind, stored in the
-- pod, on a computer or at a provider, searched by one engine. Searching
-- INSIDE one had no seat: search_external means an outside corpus, and
-- search_web the public web. The builtin verb `library.search` (the verb form
-- of MCP synap_search_library) declares it, so a playbook step or an agent
-- asking by intent reaches it; a library engine (a computer's read recipe, a
-- provider's search verb) is reached through that verb, never by intent.
--
-- EFFECT `read`: a search changes nothing (a computer library's search is a
-- recipe that declares `effect: "read"`, refused otherwise).
--
-- Post-seed row (REGISTERED_EXTRAS), like 0284, 0314, 0329, 0360, 0370, 0413
-- and 0429. The table exists (0283, and 0000_baseline_schema.sql on a fresh
-- install). Synonyms stay off the media and web words (0413's ranking guard).

INSERT INTO "capability_intents" ("slug", "effect", "statement", "synonyms")
VALUES
  ('search_library', 'read', 'Search inside a library: items of one kind held in the pod, on a computer or at a provider.',
   ARRAY['search a library', 'find in a library', 'library search', 'search my library', 'look in the library', 'asset library'])
ON CONFLICT ("slug") DO NOTHING;
