# Design rationale

**Why the app is shaped the way it is.** This file owns the *arguments*; the mechanism lives in
`docs/architecture.md` and the rules an agent must not break live in `CLAUDE.md`. Read it before
changing any of the decisions below — each was made deliberately with the athlete, and the
reasoning is the part that stops it being re-litigated badly. **If you think a decision is wrong,
say so; do not quietly design around it.**

## The problem it solves

The app once grew four structural surfaces designed independently, tied together by five kinds of
overlay and no single organising idea. The complaints that drove the current shape:

1. Too many loose structural parts; too much cognitive load.
2. Logging should be a focus mode showing only the current exercise. (Overview keeps its job.)
3. Navigation is ad hoc. There is no flow.
4. There is no heart — no core that links everything else.
5. Past workouts should be reachable seamlessly, and conflict copies should be far less invasive.

## The two ideas everything follows from

**The heart is a home page.** Not a feature promoted to the top — a hub you land on that answers
"what am I doing today" first. A tab bar links to everything else, so the hub carries no rows of
furniture under the session.

**Tracking is date-first.** Every calendar date carries a workout state, and opening a date
resolves to exactly one thing. That is the whole navigation model.

**Home always shows today. For a programme with weekdays it never shows "the next thing"** — a home
that silently shows tomorrow gets you doing the wrong session. On a rest day the same line points at
the next one, and after the last week it says all weeks are done: "Rest day" with nothing after
it reads as if training goes on. A programme that runs in order has no tomorrow to show by mistake, so there the next
session is what today is for. Earlier sessions are
reached through a **week strip**, not a list: you almost always want the last one, and seven cells
with the calendar's marks give that and where you are in the week in one row. Sync state is one line inside Account, never a badge on the home, so it cannot compete
with today's session for attention.

**The Programme tab answers three questions: what am I doing, what is coming, what have I done.** A
programme is in exactly one of Now, Next and Past, so nothing needs a library to be looked up in, and
versions, which are the coach's business, are not shown. What is rare (the start date, running in
order, removing) sits at the bottom of the programme it is about instead of on a screen of its own. A
session is opened to read before it can be started, because a tap made out of curiosity must not
claim a date.

**A programme ends because the athlete says so.** After its last week it stays in Now with Finish
programme: people run a week late, and an app that files it away by itself hides the sessions still to
do. Stopping early asks, because it is rarer and changes what the coach sees. Both, and a start, can be
taken back for as long as nothing has been built on them, which is why none needs a stern warning.

The calendar is one continuous scroll of weeks rather than a month/block switch, because a training
block does not care about month boundaries. It reads as a timeline.

## Why the schedule is only a suggestion

A programme is `(week, day)` with no dates. The schedule is derived; a stored session carrying a
date is a **claim**, and claims win. That is a deliberate choice against the obvious alternative
of storing a schedule and offering a "move session" operation: there is then no cascade to get
right and no schedule state that can drift out of sync with reality.

**Claiming picks week *and* day in one picker.** Being a week behind is the most common way a block
goes off-plan, and a day-only picker would quietly serve the wrong week's prescription — worse than
any navigation problem, because you would train off it.

A scheduled date that passes with nothing logged stays **not done** — greyed and quiet, never red,
never auto-rolled forward. It is called missed only once its week is over, because doing Tuesday's
session on Thursday is not missing it.

**A programme that names no weekday runs in order.** Giving its days a Monday, Tuesday and Wednesday
nobody chose means training one a day late skips the next. So Today offers the next session on any
day, nothing is missed while it runs, and the calendar shows only what was done. Starting a later week moves
on: the athlete has decided, and an app that keeps bringing back last week's gap is nagging. One
named weekday anywhere keeps the whole programme on fixed days, and a programme already on a phone
stays there until the athlete switches it, because an update must not move anyone's training.

**A wrong week is a correction; a different day is a second session.** Changing the week keeps what
was logged and moves it to the same exercises, because the athlete did those sets and only the
label was wrong. When an exercise has no certain match the app stops and names it: a set under the
wrong lift is worse than a question, because nothing downstream can tell. Changing the day leaves
the first session alone, because those sets were that day's work, and the date lists both.

**Blocks follow one another and never overlap.** Every date belongs to at most one block, so the
schedule never offers two prescriptions for one day; a new block that starts early cuts the old one
short at its anchor, and the old block's *logged* dates are untouched because claims win. Starting
one **asks** which Monday is week 1, with the coach's date preselected, and says what it ends and when
before it does — a silent default is how a block lands on top of the last week of the one before it. A
week already trained in is never offered, so two programmes cannot both claim it. A trained block
that is replaced stays on the phone, because exercise ids are positional and a past session read
against the next block's programme would put its sets under the wrong names; an untrained one is
simply replaced, so a mis-import does not push the next start back.

## Why sessions are sealed

Without a status, "complete" has to be inferred from a session's entries, which cannot distinguish
"I finished" from "I did four of six and walked out" — a difference the coaching side cares about,
so the finish travels with the session as `finishedAt`.

Sealing is **local and works with the radio off**, deliberately not tied to sync or export: a
dropped connection must not look like an unfinished workout. **An edit does not un-seal.**
Un-sealing because a typo was fixed would flip the calendar back to "unfinished", which is a lie
about that day; the edit sets `editedAt` past `exportedAt` instead, which the coaching side can
read. **Home keeps a session from an earlier day until it is finished or removed**, because nobody goes
looking for a button they missed yesterday. It offers that session beside today's, never instead of it.
The app does not say a session was edited: **sync carries the session**, so a file is a fallback —
one quiet "Save a copy" on a finished day — and nagging about it would be clutter.

## Why the date view is list-first

A session is a list you tap into, not two views to switch between: a switch asks the athlete to know
which one they are in. Focus-first is faster mid-session but disorienting on open, and reviewing a
finished workout wants the list, not a single exercise. So Start stops at the list, where the check-in
is, and only Resume goes straight to an exercise: the one they left.

**The check-in never gates Start.** The data matters — it is the tendon protocol, and
`amPainOnWaking` describes the response to the *previous* session — but a form standing between the
athlete and a warm-up gets skipped, or worse, filled with whatever number ends it fastest. A skipped
check-in is honest missing data; a faked one is poison.

## Why the focus logger is an instrument

One exercise, one set, with the name, prescription, committed sets, current fields, rest clock and
last time all visible at once.

**The rest clock counts down the prescribed rest, then keeps counting up** (`+0:15`), so it never
expires into a number that means nothing; with no countable rest it is a plain count-up. It hides
itself past about fifteen minutes, when you have left the gym and a large number is just noise.

**Sound is opt-in, foreground-only and needs no permission.** A phone's browser cannot reliably
signal while it is locked: timers stop, scheduled audio does not play, and a notification sent from
a server is minutes late and needs a signal, which is no use for a two-minute rest. So the cue (a beep, plus a buzz where the
phone supports it) is a per-device switch, off by default, fired by the repaint that sees the rest
run out; a locked phone gets no cue and the display is right the moment it unlocks.

**The two notifications are opt-in and outside logging.** A workout left open reaches the coach as
unfinished, and the athlete has left the gym by the time it matters, so only something outside the
app can say so. It comes once, two hours after the last set, because a second one is nagging and a
late one is noise; the evening cut-off and the fixed wording are there because a lock screen is
public. Permission is asked only by its own switch, and no logging path knows it exists: see
`docs/backend.md` § Session reminder.

The other says a coach has changed the programme, which the athlete would otherwise find out by
opening the app on the day. It has a switch of its own because wanting one says nothing about the
other. The tap opens the Programme screen and stops there: a programme that changed itself would
move the numbers under somebody mid-block. With a workout on screen it asks before leaving, because
a notification is easy to tap by accident between sets: see `docs/backend.md` § Programme updates.

**The interval timer keeps the screen on instead of trying to alarm through a lock.** It is the one
signal a locked phone cannot miss, because it never locks. There is no pause — an EMOM you pause is
not an EMOM — but Restart starts it fresh. It never logs a round: a round that happened is still the
athlete's tap, and the Log action does not change at a round boundary, because it is already the
one amber thing to press.

**The hold stopwatch measures rather than guesses.** A plain timed hold ("45 sec", "8-10 min") has
no work/rest or EMOM structure for the interval timer to read, and inventing a countdown from a
range like "20-30 sec" would be a guess dressed up as a fact. So the `Hold (s)`/`Time (min)` field
gets a stopwatch instead: it measures what actually happened and writes the result into the field
only on the tap that stops it, never live. While it runs the main button stops it rather than
logging, so a set is never logged with the planned time in place of the measured one.

**Last time may fill the load, says so, and is logged only by a tap.** It is a fact about the past,
so it is never coloured as a target, and it fills a field only where the plan leaves room for it: an
exact load wins, and a load outside the plan's range or cap is not used. Retyping the number you
lifted last week is the slowest part of logging, and the tag keeps the guess honest. A plan the app
does not fully understand gets a blank, because a wrong number is one tap from the log and a blank
costs a few keystrokes. The popup shows every set of that session read-only. It prefers **the same programme day of the
previous week**, because an exercise trained twice a week should be compared with last Monday on a
Monday; failing that, the most recent session. It matches on a normalised name as well as `id` so it
keeps working across blocks — which is exactly when it is most wanted — and stays silent rather
than printing an empty row.

**Nothing is logged without a tap that says log.** In the gym you do not want to think, so the app
never changes what you are looking at, or what counts as logged, behind your back. Committing a
typed set when the phone locks or you page away looked safe, but it logged sets the athlete had not
confirmed and could leave the editor on a set nobody planned. A typed set therefore waits, visibly
marked "typed, not logged", and the two moments it would otherwise go missing — Finish and Save a
copy — ask about it rather than deciding. For the same reason a value copied from the last set is shown
muted under a "copied" tag until it is typed over, so a guess never looks like an entry.
The main button spells out what it will log, so the tap is the check.

**Effort and pain are asked after the set, not beside it.** They are only known once the set is
done, and four fields on screen all the time slow down the two that matter. Each question is one tap
and goes away. Neither is ever filled in: tapping Log without looking would record a stale score and
hide a rise, while an empty one honestly reads as no reading.

**A circuit has one screen, and nothing to choose before logging.** The prescription already says
which question to ask: "4 rounds" is four things that happen, so each is tapped off; an AMRAP, an
EMOM or a for-time piece is one outcome, so it gets one box. A choice of logging mode asks a
breathless athlete to decide how to record before recording, and makes detail something to commit to
in advance. Detail belongs to the round it is about: tap it, and its time, load, effort and note are
there; leave it, and one tap per round is a complete log.

**Effort and pain are asked once for a circuit, not once a round.** A question between rounds
interrupts the work it is measuring. A round that stood out can still carry its own. The coach's
headline is then the athlete's answer for the whole circuit, or the hardest round if there is none;
for pain it is the worst score given anywhere, so a good overall answer cannot hide a bad round.

**Add a round and Reopen are different buttons because they mean different things.** Reopen says the
plan was not finished; Add says it was, and there is more. Only one is ever true of a finished circuit,
so it shows only that one.

## Why some settings follow the account and some stay on the phone

Which optional fields the athlete tracks, and what they are called, are about **who you are**, so
they follow the athlete to any device: someone who tracks a tendon reading on one phone must not
silently stop collecting it on another. Appearance and whether the rest clock beeps are about
**where you are standing** — a basement at 6 a.m. and a kitchen at noon want different things.

**Account is a menu, not a page of settings**, because those settings are touched twice a year and
their explanations were most of the screen. Each row shows what the setting *is* (`6 on`,
`Mono · Auto`), and which scope it belongs to is said once, behind its sub-screen's info button —
the athlete needs the scope when changing a setting, not when passing it. A sub-screen is a state of
the `account` route rather than a route of its own: it needs a way back the tab bar cannot give, and
one back arrow that `showRoute()` shows or hides is the whole cost, where a fifth route would have
needed its own chrome and its own answer to "which tab is this". The consent wording is the
exception to "less text": consent has to be shown in full when it is given or withdrawn.

A tracked-fields change made offline on two devices is not worth a conflict copy: unlike a workout,
nothing is lost by resolving it and it can be re-set in one tap. Hence last write wins, per field.

**A field that is switched off renders nowhere** — no check-in column, no calendar mark, no legend
entry, not even a greyed one — while a reading already in storage is still exported.

## Why consent hides fields instead of blocking the app

Health-data consent must be freely given, so refusing it cannot cost the athlete their training
log; and the app is used in a basement with no signal, so the answer has to be on the phone before
the first set. Consent therefore gates the health fields through the same read model as a switch
— an athlete without it simply sees fewer fields — and never sits between them and Start.

**Readiness is outside consent and always tracked.** It is how a session is steered (progress,
hold or regress), a self-rating rather than a body reading, and the one check-in value every
programme relies on — a switch that could turn it off bought nothing. **Not now is a decision**,
recorded and not asked again: a prompt that comes back between sets is how people stop reading
prompts. Only new consent terms ask again.

## Why a coach watches by polling, and keeps nothing

A coach standing in the same gym wants to know how the athlete's session is going without
interrupting it. The athlete's phone already syncs each logged set within a second of the tap, so
"live" only needs the coach's screen to read again: it polls `coach_session_logs` every ten seconds
while that athlete's screen is showing, and stops on any other screen or a hidden page.
**Not Supabase Realtime**, because it delivers rows through a policy on the athlete's own table —
exactly the coach policy `docs/backend.md` forbids — and would bypass the health-consent blanking
that the function applies on every read.

**Nothing read is stored on the coach's phone.** It is another person's training and health
record, and the coach's device is not theirs; a reload or sign-out forgets it, and an offline
coach sees the last read with its time, never a cache from yesterday.

**The block is a weeks × days grid, not a calendar**, because the athlete's block start date lives
on the athlete's phone. The grid is what both sides agree on: the `(week, day)` each session claims.

## Visual direction

A dark "almanac": near-black ground, hairlines and typographic hierarchy instead of nested cards,
large tabular numerals, **amber reserved for *now*** and green for *logged*. The focus logger uses
the instrument treatment — big numerals on a rule, tiny letterspaced labels, one full-width action.

**Legibility is the binding constraint, not restraint.** Someone mid-session is tracking rest,
target load, RPE and pain at once, and all of it must be readable at arm's length, one-handed, with
chalked hands.

Colour comes from CSS variables, so a new look is a new theme rather than a new rendering model.
Body type stays the system stack — no webfont, per the no-external-dependencies rule.

## The one decision still worth fresh eyes

The hairline pain-on-waking tick on the calendar. It is the one number the tendon protocol tracks
over time and the calendar is the only place a trend would ever be visible, but it was implemented
without review.
