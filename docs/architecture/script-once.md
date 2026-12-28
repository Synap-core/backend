# A script run once with a key the agent never reads (`script_once`)

An agent writes a short script. A person reads it in the room, pastes a key
into a masked field and approves. One named computer runs it once, with the key.
The key is erased. The agent hears "succeeded" or "failed", never the key.

## The flow

1. **File.** `POST /api/hub/script-once` (an agent key): script, interpreter
   (`sh`, `bash`, `zsh`, `node`, `python3`), the computer's exact id, the
   variable's name, a time limit, a purpose. The body has no place for a key
   and refuses any extra field. The job exists but is never leasable until a
   person approves it. A computer that is off, not the person's, or unknown is
   refused; no other is chosen.
2. **Approve.** `trpc.scriptOnce.awaiting | approve | refuse`: a person signed
   in, with a proof of presence. Never a key, never a governance rule (the
   approval is not a proposal, so no auto-approve rule applies). The card
   shows the script in clear, its fingerprint, the computer, what it touches.
   `approve` carries the key and the card's `binding`.
3. **Run.** The computer's runner (`jobKinds: ["script_once"]`) leases the job
   (no key in it), sends the `running` heartbeat, checks the script against
   its fingerprint and the approval, then collects the key
   (`POST /host-jobs/:id/script-secret`, once) and runs the script with the key
   on its stdin and as the one variable of the child process.
4. **End.** The runner finishes with an exit code and a duration. The key is
   erased on every end: finished, failed, refused, expired.

## What the approval binds

`sha256` of the script, the interpreter, the exact computer, the variable's
name, the time limit and whether output comes back (`scriptOnceBindingInput`).
It is recomputed from the stored row at approval, at the lease and at the
key's collection; the runner checks the script's fingerprint and the binding
again before it asks for the key. Any change voids the approval and erases the
key.

## Where the key lives, and who can read it

- Nowhere in the job, an argument, a log, an API answer or a disk file. The job
  holds the id of a **dedicated vault row** (`secrets`, category
  `script-once`) made at approval, in the person's name.
- No grant names it and none can be written: `applyVaultSecretGrant` refuses
  its category, `secretsVault.reveal` too. `/vault/redeem` therefore answers an
  agent 403 whatever it holds elsewhere. The agent holds no right on it, before
  or after.
- The one door that decrypts it is `POST /host-jobs/:id/script-secret`: a
  computer's own key (`host.runner`), the computer and seat the job names,
  while the job runs, once (`secret_collected_at` is claimed before the key is
  decrypted).
- Erased on finish, refusal, stalled run, and after 30 minutes unapproved or
  uncollected. The erasure is lazy (any computer's lease, any read of a card or
  status) because no timer exists for it; see "Not covered".

## What comes back

By default the state, the exit code and the duration. A job that asks for
output gets it back with the key and its base64, URL, JSON and hex forms masked
(both by the runner and again by the pod), capped at 16 KB. The log a runner
sends is dropped for a script. A "done" with a non-zero exit is a failure.

## Honest limit

An agent that works with the same account on the same computer can read back
what the script wrote: files, shell history, anything the script left behind.
Only a separate account on the computer closes that. The card says so.

## Not covered

- A timer that erases the key when no computer asks and nobody reads: today the
  key of a job approved and then abandoned, on a pod where no computer polls and
  nobody opens a card, waits for the next such event.
- The agent is told through the room's notice and by reading
  `GET /api/hub/script-once/:id`; there is no session wake event for it yet.
