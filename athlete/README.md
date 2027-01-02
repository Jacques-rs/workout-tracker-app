# `athlete/` — coaching project data

This folder holds everything the **coaching side** of the loop needs: the skills that plan
and build programmes, the research they draw on, and one folder per athlete containing that
person's private data.

Nothing in here is served by the PWA. The contract between the two sides is the versioned
JSON files; `coach_sync.py` (below) moves them through the athlete's account instead of by hand.

## Layout

```
athlete/
  README.md                  this file                                    committed
  skills/                    planner, builder, review-workout-log         committed
  sources/                   coaching research notes                      committed
  docs/                      coaching concepts and glossary               committed
  <athlete>/                 ONE FOLDER PER ATHLETE                       gitignored
    personal-profile.md        health, injuries, strength baselines
    focus-menu.md              optional: the focus types this athlete rotates through
    plans/                     Program Planning Docs (planner output)
    programs/                  one folder per block (see below)
    logs/                      session-<date>-<day>.json exported by the app, and
                               programme-facts.json, rewritten by every pull
```

### Inside `programs/` — the block folder

**A block folder is whichever directory holds that block's `program.json`.** Everything for the
block sits beside it:

```
programs/<block-slug>/
  <Block name> - Architecture & Phase Map.md
  <Block name> - Programme.xlsx
  rows.json                  the 13-column source both outputs are built from
  program.json               current revision, the file the athlete imports
  CHANGELOG.md               one entry per revision: date, what, and why
  revisions/
    program-v1.json          superseded revisions, archived before overwrite
    rows-v1.json
```

Older blocks sit **flat** in `programs/` with no subfolder. That is fine and is left alone — a
block folder that moves mid-block breaks every path the athlete and the chat history refer to.
New blocks get their own subfolder, because a flat `programs/` can only hold one `program.json`.

`skills/`, `sources/` and `docs/` are **shared** — the coaching framework is the same for everyone. What
differs per athlete is the profile, the plan, the programme and the logs.

Folder names are lowercase slugs (`jacques`, not `Jacques`). The display name lives in
`personal-profile.md` and in `meta.athlete` inside `program.json`.

## Which athlete — establish this before reading anything

All three skills start here, and getting it wrong means applying one person's injury rules to
another's training. Work it out **before opening any file**:

1. **The athlete named in the request.** Usually enough.
2. **The folder the file sits in** — the log you were pointed at, or the planning doc.
3. **Otherwise ask.** If more than one folder exists under `athlete/` and the request is
   ambiguous, ask. Never guess, and never fall back to whoever the last session was about.

Then read and write **only** that person's folder, and pass their display name (from
`personal-profile.md`) to any script that takes `--athlete`.

Two things that look like answers and are not:

- **`athleteId` confirms, it does not decide.** A log carries it from `tp-session-2` on, so it
  tells you which folder a file *belongs* in. A file that landed in the wrong one is a filing
  mistake — move it; it is not a licence to review it against the other person's rules.
- **A skill never remembers an athlete.** Injury protocols, pain-monitoring thresholds and
  readiness hard stops are per-athlete *data*, read from the profile and the plan in front of
  you. Nothing about an individual is hardcoded in a skill, and nothing carries over from the
  last athlete a session worked on.

If the athlete has no folder yet, create one (below) and say so.

## Adding an athlete

```bash
mkdir -p athlete/<slug>/{plans,programs,logs}
```

Then write `athlete/<slug>/personal-profile.md` — `program-planner` carries a template for it,
in `skills/program-planner/reference/athlete-profile-template.md` — and run `program-planner`.
There is nothing to register and no file to edit: the ignore rules already cover the new folder
(see below).

## Reaching the athlete's account — `coach_sync.py`

`skills/program-builder/scripts/coach_sync.py` signs in as **the coach** and reaches only the
athletes an administrator has linked to that account; its docstring has the commands and the
connection settings. It pulls unreviewed sessions into `<slug>/logs/`, with `programme-facts.json`
beside them (what was done, missed, not reached and repeated, as the phone counts it), publishes a new block to
the athlete's library, and publishes a revision onto the block already there. It never activates
anything: the athlete taps Start or Use the update on their own phone.

`revise` refuses — before sending — a revision that edits a day already trained, moves an exercise
to a different id, skips a version, or arrives without `changeNote` and `reviewedThrough`. Run it
with `--dry-run` first. The athlete is found by the slug their programmes carry, so their first
block needs `publish --athlete-email`. The password is prompted for and never stored.

## Privacy — read before committing anything here

**The GitHub repo is public.** `personal-profile.md` contains medical detail and `logs/`
contains the training record.

The rule is **deny-by-default**, in `athlete/.gitignore` and again in the repo-root
`.gitignore`: everything under `athlete/` is ignored, and only `.gitignore`, `README.md`,
`skills/`, `sources/` and `docs/` are named back in. Use invented examples in `docs/`. Two consequences worth knowing:

- A new athlete's folder is safe the moment it is created. Nothing to register, nothing to edit.
- So is anything unanticipated — a scratch note, an `archive/` folder, or a session export the
  phone share sheet dropped at `athlete/` instead of `athlete/<slug>/logs/`.

The pattern is `athlete/*` with **no trailing slash**, so it matches stray files and not just
directories. Do not add the slash, and do not invert this into a list of things to exclude:
then anything you didn't think of is published by default, permanently, in a public repo.

Before any commit that touches this folder:

```bash
git status
git check-ignore -v athlete/<slug>/personal-profile.md athlete/<slug>/logs/
```

Both must report a match. If either says nothing, stop.

## Injury and athlete-specific needs

Athlete-specific loading rules (tendon pain monitoring, movements to avoid, readiness hard
stops) live in that athlete's `personal-profile.md` and are carried into the Program Planning
Doc by `program-planner`. The skills themselves stay general — they read the profile they are
pointed at rather than hardcoding any one person's constraints.

On the app side the equivalent knob is the **Tracked fields** section of the app's drawer
(`tp_settings_v1`), which
chooses which optional inputs render and what the pain field is called. That is a per-device
preference, not a profile: a second athlete uses the app by installing it on her own phone,
which gives her her own storage, settings and logs. See `docs/architecture.md`.
