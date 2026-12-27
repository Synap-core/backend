-- 0586 — which service account a connection is: its name, stored on the
-- connection's registry row so two accounts of one service are told apart.
--
-- `account_hint` is the broker's connection id (dispatch relies on it) and is
-- NOT repurposed. The name is read once after connect, by running the
-- provider tool's declared read verb (`tools.metadata.account`) pinned to this
-- connection: the Google e-mail, the Spotify display name.
--
--   account_label         — NULL = not read yet, or the tool declares none.
--     A failed or empty read never clears it.
--   account_label_read_at — when a read last stored it (the 24 h re-read).

ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "account_label" text;
ALTER TABLE "secrets" ADD COLUMN IF NOT EXISTS "account_label_read_at" timestamptz;
