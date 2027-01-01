-- 0610: what a verb offers for something typed (design 0d156604, 31 Dec 2026)
--
-- A verb's package may declare `offer`: the words of a palette row, the
-- parameter that takes the typed text, and the shape it accepts (`hostname`,
-- `email`). `skills.offer` holds it, written only by the definition applier.
-- NULL = the verb offers itself for nothing.
--
-- NOT part of what an approval covers (unlike `input_map` and
-- `url_patterns`): it only suggests a verb the person already turned on, and
-- its words are never shown where they say yes.
--
-- Fresh installs get the column from 0000_baseline_schema.sql; this file is
-- for pods that already booted.

ALTER TABLE "skills" ADD COLUMN IF NOT EXISTS "offer" jsonb;
