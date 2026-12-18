-- Migration: 0541_ai_providers_transcription_model.sql
--
-- The speech-to-text model a provider transcribes with. The intelligence
-- service already reads `transcriptionModel` per provider from the pod's
-- provider push (`/api/provider-config`): the first enabled provider, by
-- priority, that names one (else a default by provider id: groq
-- whisper-large-v3-turbo, openai whisper-1) transcribes audio. The pod had no
-- column for it, so the push never carried it and only the IS defaults ever
-- applied.
--
-- Nullable, no default: NULL changes nothing (the push omits the field and
-- the IS keeps its default for the provider id).
--
-- Not mirrored in 0000_baseline_schema.sql: `ai_providers` is created by
-- 0044_ai_providers.sql, which the baseline does not mark as applied, so a
-- fresh install runs 0044 and then this file.

ALTER TABLE "ai_providers" ADD COLUMN IF NOT EXISTS "transcription_model" text;
