---
name: unblock
description: "Ask the human for something only they can give: their sign-in or key, consent for a click in their own signed-in account, a payment, a message to a real person, or a product call. Use only after you have tried the CLI, the API, the browser and the docs yourself."
---

# unblock

The queue is for real blockers. Everything on it costs the human attention, so
everything on it must be something only they can do. The daemon enforces this:
an ask without proof that you tried is rejected.

## Who files

Only a leader submits an unblock request. A worker that needs something only a
human can provide tells its leader and keeps working: it does not submit one
here, and it does not wait for an answer. If you are a worker reading this to
file, stop — tell your leader what you need and carry on with what you can.

A leader receiving one decides: file it here, clear it, or hand it back with the
next step. That is the leader's call, not the worker's, and nothing else in this
skill changes when the leader files.

## First, try to clear it yourself

Before you file anything, work the problem:

1. **CLI and API.** Is there a command, an API call or a token already on this
   machine that does it? Railway, GitHub, Cloudflare, Google Cloud and most
   consoles have one.
2. **The browser, with consent.** If the job is a click or a form in a site
   the human is already signed in to in Aside, do not hand them the clicks. File
   a `consent` ask with your plan (below). Once they approve, you run it
   yourself through `aside repl` in a regular tab. Never drive their signed-in
   accounts without that approval.
3. **Docs and code.** Is the answer in the config, the repo, the docs or an
   earlier answer? `unblock list --all` shows recent asks. Do not re-ask what
   is already decided.
4. **Standing permission.** Merges, deploys, infra fixes and keys the human
   already set up need no ask. Do them and report.

Only if all of that fails, and the reason is one of these, file an ask:

| `only_you` | means |
| --- | --- |
| `credential` | their sign-in, password, key or 2FA code |
| `their_account` | a click in a console or app signed in as them. Ask for consent first |
| `spend` | money or a paid plan: a `spend` ask |
| `message` | a message sent to a real person, as them: a `message` ask |
| `judgment` | a product or taste call only they should make |

## What the gate checks

Every ask needs:

- `only_you`: one reason from the table. A decision allows `judgment`, `spend`
  or `message`. A blocker allows anything but `judgment`.
- `tried`: 1 to 8 lines, 20 to 400 characters each. Say what you ran or
  attempted and why it could not clear this: "railway variables set failed:
  project token lacks the backups scope", "opened console.cloud.google.com in
  the agent browser: it needs Alex's Google sign-in".
- A deep link to the exact screen when the human has to click something
  (`credential`, `their_account`). A home page or dashboard does not count. Use
  the console URL of the exact page, an app scheme (`codex://settings/...`) or
  a macOS settings pane (`x-apple.systempreferences:...`). Put it in `links`
  and name it in the step.
- When asking the human to review or sign off on screens, a doc, a PR or a plan,
  put everything they need to look at in `links`: the page or PR URL and any
  screenshot image URLs (they show inline). Never mention screens, shots or a
  doc in `why` without linking it.
- Plain words in the title, labels and choices. The gate rejects `v1`, `ADR 12`,
  "rung", lane ids, ticket ids and file paths there. Write for someone who has
  never opened the repo: "the first version we ship", not "v1".
- One ask per blocker. Filing a second open ask with the same project and title
  is refused with the existing ticket. Revise that one instead.

## Consent first, for clicks in their accounts

A `consent` ask lets you do the clicking after one approval. Use it whenever the
site is already signed in to in Aside and the job is clicks or form fields.

```json
{ "purpose": "consent", "only_you": "their_account", "project": "agent-rails",
  "tried": ["The GitHub CLI token lacks admin:org, so the API refuses this setting"],
  "title": "Turn on two-step sign-in enforcement for the Rails GitHub org",
  "why": "GitHub blocks members without it next month. You are signed in, so I can flip it.",
  "plan": { "site": "github.com",
            "start_url": "https://github.com/organizations/acme/settings/authentication_security",
            "steps": ["Tick Require two-factor authentication", "Save and confirm", "Screenshot the saved setting"],
            "changes": "Members without two-step sign-in lose access until they turn it on.",
            "untouched": "No members, repositories, billing or other settings." } }
```

Rules:

- The approval covers that plan only, on that site. If the screen differs from
  the plan, or you need one more step, stop and file a new ask. Do not improvise.
- Signing in or out, switching accounts, creating accounts and "Continue with
  Google" are never consent. They stay the human's own click. The gate rejects
  a plan that contains them, and aside-guard blocks them at run time. File a
  blocker with `consent_blocked_by: "sign_in"` and a deep link instead.
- A message to a real person is never consent. It is a `message` ask.
- On approve, run the plan with `aside-tab <start_url>` and `aside repl`. Take a
  screenshot before the first step and one after the last. Then attach them:
  `unblock receipt <ticket> --before before.png --after after.png --url <final url>`.
- "I'll do it myself" means they did it. "No" means leave it. A send-back
  carries their note: revise the plan and file it again.

A blocker with `only_you: "their_account"` must say why consent will not work,
in `consent_blocked_by`: `sign_in` (it needs a sign-in or account change),
`not_signed_in` (Aside is not signed in to that site), `no_browser` (you have no
Aside access), `types_secret` (they must type a secret or card) or `device` (a
phone, a key or a physical step).

## Payments

A `spend` ask carries the item, the vendor, the amount in cents (USD, at most
$500), a cap and why. The daemon adds the Approve payment / No choice.

```json
{ "purpose": "spend", "only_you": "spend", "project": "recruiter",
  "tried": ["The free tier stops at 50 lookups; this search needs about 400"],
  "title": "Pay for FullEnrich's monthly plan so Recruiter can find emails",
  "why": "Email lookups run out on the free tier after 50 contacts.",
  "spend": { "item": "FullEnrich Starter monthly plan", "vendor": "FullEnrich",
             "vendor_url": "https://fullenrich.com/pricing", "amount_cents": 5500,
             "currency": "usd", "cap_cents": 6000, "why": "1,000 lookups a month" } }
```

Nothing is bought without an approved spend ask. Once it is approved, run
`unblock pay <ticket>`. That asks Link (Stripe's `link-cli`) for a one-time
card, and Link also asks the human to confirm on their phone. When Link says
approved, get the card with `link-cli spend-request retrieve <id> --include card
--output-file <path>`. Only ever do that with `--output-file`, and never print,
log or commit the file's contents. Delete the file after checkout. Never run
`link-cli auth status` without `--filter-output authenticated`: its full output
holds a token. If Link needs signing in again, that is one blocker for the
human, with a link.

## Messages to real people

A `message` ask carries `to`, `via`, an optional `subject` and the exact
`text`. The human approves it as written, or edits it. When the answer includes
`edited_text`, send exactly that text. Send only what was approved, once.

## Only a person approves

Approvals for consent, spend and message count only from a signed-in human: the
queue page behind its local passphrase (`unblock auth setup`), a tailnet
identity, or a link a signed-in human minted. Answering one yourself, drafting
a verdict or minting a link to approve it is refused. Do not try. Tell the
human to sign in at the queue page — no Tailscale or special link required.

## Blocker or decision

**Do I already know what should happen?**

- **Yes, but I cannot do it:** `purpose: "blocker"`. What is missing is their
  action. No recommendation, because there is nothing to guess.
- **No, and I should not guess:** `purpose: "decision"`. You did the work and
  formed a view. Every field carries `recommend: {value, why}`; their job is to
  ratify, not to author. A decision cannot ask for a `secret` or `paste`.

A blocker made only of choices is a question in disguise and is rejected.

## Filing

| call | blocks? | how many open |
| --- | --- | --- |
| `unblock_file` | no. Returns a ticket; keep working | unlimited |
| `unblock_park` | yes. Holds until answered | one per agent |

If you need three things before you can move, that is one park with three
fields. In a tool-enabled agent, call `unblock_check` when you resume. From a
shell, `unblock park - < ask.json` files the same JSON and blocks until the
human answers or sends it back. A park is one blocking point per agent; do not
park three times in a row.

For nonblocking work, `unblock file - < ask.json` files the ask and lets you
continue. `unblock check` collects answered asks for the current CLI identity
and reports open asks (including drafts and answer links). Set the same
`UNBLOCK_AGENT` and session identity environment used when filing if you need
to collect asks from a particular shell agent/session. Use
`unblock collect <ticket>` to consume one specific answered ask.

If `unblock_file` rejects the ask for missing `tried` or `only_you` and its
schema does not list them, your session started before the gate existed. Pass
both anyway as extra arguments (the old tool forwards them), or pipe the same
JSON to `unblock file -`. Do not drop the ask.

Writing it:

- `title`: verb first for a blocker ("Add the callback URL to the Google
  client"), noun phrase for a decision. Under 90 characters.
- `why`: one or two sentences. What is stuck, and what starts working when this
  lands. No history, no "as discussed".
- `project`: one short workstream name, the same on every ask from it.
- `steps`: the shortest path, each step naming the exact screen and link.
- there are no fields: every ask you file is a page (see Page asks below).
  Field types were removed — no `text`, `secret`, `choice`, `confirm` or
  `paste`, and no `kind`/`fields` arguments. Anything a field used to carry
  (options to compare, a key to type, a yes) is a labelled prompt on your page.
  A key is masked by filing the ask with `"secret": true` — an attribute of the
  ASK, not of a field — which stores every posted value as a secret reference.

When you tell the human about an ask, send the title and its one link, nothing
else. Do not repeat the questions in chat.

## The shape of a good ask (template)

An ask he cannot understand is an ask he cannot answer. The Dec 13 audit found
a filed ask that never said what was being asked or why — for a human who has
never opened the repo, that is not an ask, it is noise. Shape every ask on
this template, in this order:

1. **First lines: what is asked, and why it matters.** The title says the one
   thing needed, in plain words (see the gate above). The `why` is one or two
   sentences: what is stuck without it, and what starts working when it lands.
   No history, no "as discussed", no lane or ticket ids a stranger cannot
   place. If the first two lines do not tell him what he is being asked to do
   and what breaks if he does not, rewrite them before filing.
2. **Only what only he can supply.** Every prompt on the page must be
   something only the human can give — a sign-in, a click in his own account,
   a payment, a message, a product call. Anything you could learn from the
   CLI, the API, the browser or the docs is yours to fetch, not his to type:
   pre-fill it, link it, or do not ask it.
3. **A deadline.** Say by when it is needed (`ttl_seconds` on the filing sets
   the ask's expiry; `level` P1–P4 sets its urgency). A missing deadline is
   not neutral: it reads as "whenever", and a blocker that waits silently
   behind a queue of whenever-asks is how lanes stall unnoticed.
4. **No answer is ever mandatory.** Nothing on the page may be required to
   submit — not a field, not the notes, not the choices. He answers however
   he wants: any subset, or none. An empty submission is accepted.
5. **Notes always available, never required.** The additional-notes box is on
   every page; it is never mandatory and never submit-blocking. Do not add
   `required` attributes or submit-blocking validation to any field (see
   "Every ask is a page" below).
6. **If the filing lane is gone, the answer still lands.** The daemon delivers
   the answer notice to the filing lane; if that lane no longer exists, to
   its leader (the `*-leader` lane in its workspace); if both are gone, to
   Overlord's inbox. Name this fallback in the `why` whenever the ask outlives
   the lane that filed it, so he knows who will act on his answer.

A bad ask, reshaped — the Dec 13 audit's shape, anonymised:

- Bad: title "cook thing", `why` "see bead", three questions only code could
  answer, no deadline, the notes box required.
- Good: title "Approve the payment so Cook can send the invoice", `why`
  "Invoicing stops at the payment step today; the signed client ships the
  moment it lands. If this lane is gone by then, the answer goes to its
  leader, then to Overlord.", one payment choice only he can make, a
  `ttl_seconds` deadline, nothing required, notes optional.

## Every ask is a page

A page is the ONLY shape an ask can take now: field types are gone, and the
daemon refuses a filing that carries `kind` or `fields`. The page IS the
question — a form of your own design, formatted context, an image, a chart, a
link out, an embedded artefact, or a single question with an answer that deserves
the room. Nothing in the submission is judged: whatever the page posts is the
answer. NO field is ever required for the human to fill — he answers however he wants, any subset or none. The additional-notes box must always be AVAILABLE on the page, never mandatory; never add required attributes or submit-blocking validation to any field.

You do not pass HTML: the tool creates a directory for the ticket and returns its
path, you write the page there, and the human answers on it. `unblock_park`
holds until it arrives and returns it; `unblock_file` files it and delivers the
answer into your pane when it comes. Neither needs a monitor of yours. Because a
park call BLOCKS, it publishes the starter page into the queue before it waits —
you cannot author the page while it holds — so use `unblock_file` when the page
needs authoring first.

**A page is a draft until you publish it.** `unblock_update {ticket, ready: true}`
is what puts it in the human's queue; until then it is out of the queue and cannot
be answered. If you have nothing to add to the starter page, that page is still a
real question — publish it rather than leaving the ask where nobody sees it. A
draft is not hidden: `unblock list` shows it by default and prints a draft count,
so a forgotten publish is visible to the operator as a draft rather than lost.

```json
{ "kind": "page", "purpose": "decision", "title": "Pick the rollout plan",
  "project": "checkout", "why": "Two plans, one call." }
```

The call returns the ask plus the path to author:

```json
{ "ticket": "ub_ff3k9a",
  "page": { "dir": "<state>/pages/ub_ff3k9a", "file": "<dir>/index.html", "ready": false } }
```

The flow:

1. **File** with `kind: "page"`. The ask is a DRAFT: out of the human's queue and
   not answerable. The directory and a starter `index.html` already exist, with the
   form wired and this contract in a comment at the top of the file.
2. **Author** by editing that file in place and putting assets in the same
   directory. Reference them RELATIVELY (`src="chart.png"`, `href="style.css"`): the
   daemon serves the page and every asset from the ticket directory. `curl` anything
   you need into that directory — nothing external is fetched for you.
3. **Mark ready** with `unblock_update {ticket, ready: true}`. Only then does it
   enter the queue. Idempotent.
4. **Collect** the answer like any other ask: `unblock_check`, or the park call.

The page contract:

- It is a document you own: write the markup, the styles and any script you like.
- Forms post back automatically. Use a RELATIVE action with multipart encoding:
  `<form method="post" action="submit" enctype="multipart/form-data">`. Any input
  names are accepted, because you invented them and only you can read them back.
  File inputs work; attachments arrive in the answer as `_attachments`.
- A form with no `action` posts to the page URL itself, which is also accepted.
- The page runs in a sandboxed iframe: forms and scripts work, but there is no
  top-level navigation and no same-origin access to the daemon. A link that must
  open elsewhere needs `target="_blank"`.
- **Embedding a video or a post**: put the URL in the page — inside a container
  marked `data-embed`, or as a plain `<a href>` — and the page's oEmbed client asks
  the daemon to resolve it server-side. YouTube, Vimeo and Twitter/X are supported;
  a provider with no oEmbed support, or a failed fetch, leaves the link a plain
  link. Do not hand-write embed code and do not call provider endpoints from the
  page itself: a sandboxed document's fetches are cross-origin and get refused.
- Nothing in the submission is validated for you — whatever the page posts is
  recorded as the answer — so name your inputs well, because those names are the
  shape of what comes back.

**How the human opens it.** In the TUI, `o` on a page ask opens the page in a pane
beside the queue (`pixel`), or prints a ticket-scoped link when pixel is not
installed or the terminal cannot do kitty graphics. That is the human's side, not
yours: file the ask, mark it ready, and collect the answer as usual. Optional
install, the fallbacks and herdr's `terminal.kitty_graphics` switch are in the
repo's `docs/tui-open-page.md` (not shipped in the package; the behaviour here is
the whole contract you need).

## While they answer

Every keystroke drafts to the daemon. `unblock_peek {ticket}` (or `unblock peek
<ticket>`) shows what they have typed without consuming it. A draft is not an
answer: use it to decide what to ask next, never to act on.

`unblock_update {ticket, ...}` revises an open ask in place and keeps the
ticket, the open page and drafts on untouched fields. For consent, spend and
message it takes `plan`, `spend` or `message`; changing them makes the page ask
the human to look again. It takes `title`, `why`,
`steps`, `links`, `tried`, `only_you`, `level` and `ready`. Field edits
(`add_fields`, `remove_fields`, `replace_fields`) were removed: the page is the
form, so a question is reworded by editing the page, not by changing an ask's
field list. The tool refuses those three by name before it sends anything, and
says nothing was written — do not treat a refusal as a partial edit. A question
that genuinely changes shape is a NEW ask — cancelling and
refiling costs the ticket, the open page and its drafts, so reword the page when
you can. An ask filed before the gate existed must include `tried` and
`only_you` in its first update.

## Telling the human how to answer

The web page needs no keys. In the herdr TUI pane the keys are: `j`/`k` move,
`⏎` opens a card (and folds it again), `tab` moves between fields, `space` or
`←`/`→` answers a choice, `s` sends the answer, `xx` closes an ask without
answering, `esc` folds, `r` refreshes, `p` swaps profile scope, `l` mints a
link, `q` quits.

If you write instructions for a human, say **`s` to send** — never `ctrl+enter`.
Most terminals cannot deliver that chord, so the pane stopped advertising it.
A focused text, paste or secret field keeps every printable key (an answer may
contain an `s`), so the safe instruction is "fill it in, then `tab` to the
*send answer* row and press `s`". `⏎` only opens and folds; it never sends.

## Reading what comes back

| you get | it means |
| --- | --- |
| a value | answered; act on it |
| `(skipped: they chose not to answer)` | a real response. Proceed; do not re-ask |
| `SENT BACK, not answered` | the question was wrong. Rework it |
| a value plus `SENT BACK for rework` | a draft answer. Use it, and re-ask with their note addressed before you commit |

## The unblock watch — first action of every session

Start the Unblock queue monitor before you answer anything. It is how the operator hears about an ask that is waiting on them without having to ask what is queued, and a session without it is a channel that cannot report a blocker.

Run `/home/bitnom/.local/state/unblock-watch/watch.sh` as a **persistent** bizzy monitor. It polls `unblock list --all --json` every minute and emits one line per ticket that was not in its baseline (`~/.local/state/unblock-watch/seen.txt`), so a quiet log is the normal state, not a fault. Confirm it is running with `jobs action='list'` rather than assuming the call worked. If it dies, or it emits `unblock-watch: FAILED to read the queue`, restart it and tell the operator — a broken watcher that looks quiet is worse than none.

## A clean `unblock list` proves nothing — the hidden-asks check

`unblock list` cannot distinguish an empty queue from a hidden one. Measured
2026-11-04: 19 open asks, **18 hidden**, 1 visible — including three
leaked-credential rotations, the oldest 18 days old.

The mechanism: `bin/unblock.js:148` filters out any ask with `weekly_at` set,
and the daemon sets it on every open ask older than **72h**
(`src/daemon.js:385,1441`). Nothing clears it — `keep` writes `kept_at`, a
column no reader filters on, so `keep` reports success while changing nothing
observable.

**Never read a clean `unblock list` as evidence.** Use
`~/.overlord/tools/operator-queue.py`, which reads the database directly and
reports the union of both channels — hidden asks and open human gates —
because neither source alone is complete. A lane that says its queue is clean
on the strength of `unblock list` has not checked.

## Secrets

You never receive a secret value, only a reference with a `resolve` command.
Resolve it at the point of use and never print it: no `echo`, no `env`, no
`cat` of a secrets file. `unblock reveal` is for a human at a terminal.

## Good

```json
{ "purpose": "blocker", "kind": "file", "project": "billing",
  "only_you": "their_account", "consent_blocked_by": "not_signed_in",
  "tried": ["gcloud has no command to add a redirect URL to an OAuth web client",
            "Aside is not signed in to this Google Cloud project, so a consent ask cannot run"],
  "title": "Add the sign-in callback to the Google OAuth client",
  "why": "Sign-in fails at the redirect. Everything behind sign-in waits on this.",
  "steps": ["Open the client page (link below) and pick the web client",
            "Authorized redirect URIs → Add URI → https://app.example.com/auth/callback",
            "Save. It takes about five minutes to apply."],
  "links": [{"label": "Google OAuth clients", "url": "https://console.cloud.google.com/auth/clients"}],
  "fields": [{"name": "registered", "type": "confirm", "label": "Callback added"}] }
```

## Bad

- A question you could answer by reading the code, the docs or running a
  command. Answer it yourself.
- Asking approval for a merge, a deploy or an infra fix. Do it and report.
- `tried: ["n/a"]`, or a link to a dashboard home page.
- Three asks for one blocker, or three parks in a row.
- A `secret` asked as `text`: it lands in your context in plain view.
- Filing an ask and then stopping anyway. If you file it, keep working.
