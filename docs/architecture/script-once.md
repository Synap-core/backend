# A script run once with a key the agent never reads (`script_once`)

An agent writes a short script. A person reads it in the room, pastes a key
into a masked field and approves. One named computer runs it once, with the key.
The key is erased. The pod never shows the agent the key: it hears "succeeded"
or "failed", an exit code and a duration.

**Read the limit first.** "The pod never shows the agent the key" is not "the
agent cannot get the key". See [The limit, in plain words](#the-limit-in-plain-words).

## The flow

1. **File.** `POST /api/hub/script-once` (an agent key): script, interpreter
   (`sh`, `bash`, `zsh`, `node`, `python3`), the computer's exact id, the
   variable's name, a time limit, `useMyLogins` (a boolean, default false: see
   [Your logins](#your-logins-usemylogins)), a purpose. The body has no place for a key
   and refuses any extra field (so no `returnOutput` either: v1 returns no
   output). The script is printable ASCII, newline and tab, and nothing else
   (v1): any other character (a no-break or wide space, a zero-width, bidi or
   variation character, a control, a carriage return, an accent) is refused,
   and the refusal names the line and the code point, so what the person reads
   is what runs. `purpose`, `whereToFind` and each `touches` entry are one
   plain line (accents are fine; no new line, control, bidi or invisible
   character), and the card draws them as the agent's own quoted words, never
   as links. The job
   exists but is never leasable until a person approves it. A computer that is
   off, not the person's, or unknown is refused; no other is chosen. `touches`
   is the agent's own unverified claim and the card says so.
2. **Approve.** `trpc.scriptOnce.awaiting | approve | refuse`: a person signed
   in, with a proof of presence. Never a key, never a governance rule (the
   approval is not a proposal, so no auto-approve rule applies). The card
   shows the script in clear (numbered, long lines wrapped, odd runs of spaces
   or blank lines named), the computer (its name, id and OS user), the agent's
   claim of what it touches, and the limit below. The card carries the
   script's fingerprint (`scriptSha256`), which the runner re-checks; the page
   does not draw it. A filing made with the person's own API key, by no named
   agent, says so. `approve` carries the key and the
   card's `binding`. A key with a NUL character is refused. The proof of
   presence (which a pod admin can relax: `presence.sensitivity` can switch
   the passkey off for this action or put the pod in report mode, and then
   Approve needs none) names the job and the binding but not the key (the key is left out
   of the digest that is stored as the challenge's subject:
   `PRESENCE_DIGEST_OMITS`).
   The card is a page of pod admin, `/script-once/<id>`. The filing route's
   answer (`reviewUrl`) and the room's notice both carry its address
   (`scriptOnceReviewUrl`). The page reads where the request stands with
   `scriptOnce.status` (the person's own read of what the agent may read: a
   state, an exit code, a duration), shows the card while it waits, offers
   Approve only for the card that was read (its `binding`), and afterwards
   shows waiting, running, done, failed, refused or expired. The key leaves
   the field's state when Approve is pressed, and on `pagehide`. The room's
   notice carries only the pod's own words and the card's address: nothing the
   agent wrote. `scriptOnce.stop` ends a script the person approved: taken back
   while it waits for its computer, or asked to stop (`stop_requested_at`; no
   key is handed out after it, and the pod's copy of the key is erased) once
   it runs. A script already running holds the key in its own environment:
   stopping ends it, it cannot take the key back. Like `refuse`, `stop` is a
   signed-in person's act with no proof of presence: it only ever ends work.
3. **Run.** The computer's runner (`jobKinds: ["script_once"]`) leases the job
   (no key in it), sends the `running` heartbeat, re-checks the script against
   its fingerprint and the approval, then collects the key
   (`POST /host-jobs/:id/script-secret`, once) and runs the script with the key
   in ONE channel: the environment variable. Not stdin, not an argument.
4. **End.** The runner finishes with an exit code and a duration. The key is
   erased on every end: finished, failed, refused, expired.

## What the approval binds

`sha256` of the script, the interpreter, the exact computer, the variable's
name, the time limit and `useMyLogins` (`scriptOnceBindingInput`,
`script_once/v3`; the runner mirrors it). It is
recomputed from the stored row at approval, at the lease and at the key's
collection; the runner checks the script's fingerprint and the binding again
before it asks for the key. Any change voids the approval and erases the key.

## Expiry

Counted from the approval (`approved_at`), in every state that is not over:

- not approved within 30 minutes of being filed: ends, `expired`;
- approved but still `queued` or `leased` 30 minutes after the approval (a
  lapsed lease included): ends, `expired`. No lease and no key are given after
  that window, whatever state the row is in;
- `running` with no heartbeat for two minutes past its lease, or older than
  the window plus the longest time limit plus a margin (50 minutes): ends,
  failed.

Every end erases the key. The sweep runs on every computer's lease, on every
read of a card or a status, and on a real timer: the `script-once-sweeper` cron
(`@synap/jobs`, every minute, one at a time; the pod fills its slot at boot
with `sweepScriptOnce`), so a key never outlives its window when no computer
leases and nobody looks.

## Where the key lives, and who can read it

- Nowhere in the job, an argument, a log, an API answer or a disk file. The job
  holds the id of a **dedicated vault row** (`secrets`, category
  `script-once`) made at approval, in the person's name.
- No path of the vault serves it. `resolveVaultSecret` (the resolver webhooks,
  devplane, external dispatch, skills and hub REST all call) refuses the
  category for every caller, grant or not. `applyVaultSecretGrant` and
  `secretsVault.reveal` refuse it. It is not listed (`secretsVault.list`,
  `GET /api/hub/vault/secrets`, the categories, the handable secrets), and its
  category is immutable both ways in `secretsVault.update` (nothing becomes one,
  one never becomes anything else; `create` refuses it too).
- The one door that decrypts it is `POST /host-jobs/:id/script-secret`
  (`readScriptOnceSecret`, which reads its own row): a computer's own key
  (`host.runner`), the computer and seat the job names, while the job runs,
  inside the start window, once (`secret_collected_at` is claimed before the
  key is decrypted).

## What comes back

The state, the exit code and the duration, nothing the script printed. v1 has
no output option: masking cannot promise to catch wrapped base64, partial lines
or a deliberate transformation of the key, so none is returned. A runner that
sends output anyway has it dropped, and so is its log. A "done" with a non-zero
exit is a failure.

## What the runner does to reduce exposure

Absolute interpreter paths only (no user folder first in `PATH`, no lookup of a
program a script's author could shadow). The system folders (`/usr/bin`, `/bin`)
come first, and an interpreter found there is used. `/usr/local/bin` and
`/opt/homebrew/bin` come after and are NOT administrator-owned: on a Mac,
Homebrew leaves them writable by the person's own account, so a program there
can be replaced by anything that runs as them (they are used only when no
system folder has the interpreter, as is often so for `node`). `zsh -f` and
`python3 -I`; a private, empty working folder that is also the script's `TMPDIR`
and, unless `useMyLogins` is true, its `HOME` (see
[Your logins](#your-logins-usemylogins)), removed
afterwards (a folder that cannot be removed never loses the result); a short
allow-list environment plus the one variable; stop and lease re-checked right before the spawn; after the
process exits a short grace period, then its process group is ended, so a
detached child cannot hang the runner. This reduces what a script can reach. It
is not a sandbox.

## Your logins (`useMyLogins`)

The agent chooses `useMyLogins` when it files (default false) and the person
sees it on the card, next to the computer and the time limit, before the script.
It is part of the approval binding, so a change after the card was shown voids
the approval.

- **false**: `HOME` is the private, empty working folder. `gh`, `vercel`, `ssh`
  and similar tools find no login there. The card says: "This script runs in an
  empty private folder, without your logins." This is **not isolation**: the
  script still runs under the person's own account, so it can read their files
  by an absolute path, and the card does not claim otherwise.
- **true**: `HOME` is the person's real home, so the script can use their
  logins (GitHub, SSH, cloud tools) and read their files. The card says: "This
  script can use your logins on this computer (GitHub, SSH, cloud tools) and
  read your files." Everything else is unchanged: the private working folder
  and `TMPDIR`, the fixed `PATH`, `zsh -f`, `python3 -I`, the one variable, the
  removed folder. The script's own `HOME` is not removed: only the working
  folder is.

## The limit, in plain words

The pod never shows the agent the key. If the agent works on the **same
computer with the same account** as the script, nothing walls it off from it:

- the CLI profile there holds the computer's own key: the agent can use it to
  lease the job, send the `running` heartbeat and collect the key itself, once;
- it can read the script's environment while it runs (the key is a variable of
  that process);
- it can read what the script wrote: files, shell history, logs.

Only a separate account on the computer (or another computer) closes that. The
card says so and does not claim the agent can never read the key. Approve only a
script you read, for a key you can revoke.

## Not covered

- The agent is told through the room's notice and by reading
  `GET /api/hub/script-once/:id`; there is no session wake event for it yet.
- Other readers that select from `secrets` directly (not through the resolver)
  take an id from a tool or capability binding; a script-once row has none.
