#!/usr/bin/env python3
"""
coachsynctest.py - the coach sync script's revision guard and its mirrors of the app.

The guard is the only thing between a coach's edit and a phone mid-block, so every
refusal below is a way a revision would silently misfile logged sets or rewrite a
trained day. supabase/tests/coach/coach_sync_flow.test.py proves the same script
against the local stack.

Run from the repo root:
  python3 samples/coachsynctest.py
"""
import contextlib
import copy
import io
import json
import os
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "athlete", "skills", "program-builder", "scripts"))
from coach_sync import (cmd_pull, log_names, program_key, revision_problems,  # noqa: E402
                        session_filename, slug)

failures = []
run = 0


def check(name, condition, detail=""):
    global run
    run += 1
    print(f"{'ok  ' if condition else 'FAIL'}  {name}"
          + (f"  -- {detail}" if detail and not condition else ""))
    if not condition:
        failures.append(name)


with open(os.path.join(ROOT, "samples", "program.v2.sample.json"), encoding="utf-8") as f:
    base = json.load(f)
DAY1 = base["meta"]["days"][0]


def revised(edit=None, **meta):
    prog = copy.deepcopy(base)
    prog["meta"].update({"version": base["meta"]["version"] + 1,
                         "changeNote": "W3 squat held", "reviewedThrough": "2026-01-21"})
    prog["meta"].update(meta)
    if edit:
        edit(prog)
    return prog


def rows(prog, week, day):
    return [e for e in prog["exercises"] if e["week"] == week and e["day"] == day]


# --- Mirrors: the app and the script must agree, or a revision becomes a new block
check("slug matches the app's", slug("  Hybrid Block — 1!") == "hybrid-block-1")
check("slug truncates at 40 like the app", len(slug("x" * 60)) == 40)
check("programKey is block|athlete|weeks|days",
      program_key(base) == "sample-block-dev-fixture-only|fixture-slug|4|2")
check("a version bump keeps the programKey", program_key(revised()) == program_key(base))
check("session filenames match the app's export",
      session_filename({"date": "2026-01-12", "day": DAY1})
      == "session-2026-01-12-day-1-mon-clean-skill-front-squat-knee-c.json")

# --- Pull: one file per row, or a later row silently overwrites an earlier one
DAY2 = base["meta"]["days"][1]
canon = session_filename({"date": "2026-01-12", "day": DAY1})
pulled = log_names([
    {"id": "aaaaaaaa-1", "payload": {"date": "2026-01-12", "day": DAY1}},
    {"id": "cccccccc-3", "conflict_of": "aaaaaaaa-1",
     "payload": {"date": "2026-01-12", "day": DAY1}},
    {"id": "bbbbbbbb-2", "payload": {"date": "2026-01-12", "day": DAY1}},
    {"id": "dddddddd-4", "payload": {"date": "2026-01-12", "day": DAY2}},
])
check("a pull names every row distinctly", len(set(pulled)) == 4, pulled)
check("the newest live row of a date and day keeps the export name", pulled[2] == canon)
check("an earlier live row of the same date and day is marked -earlier-",
      pulled[0] == canon[:-5] + "-earlier-aaaaaaaa.json", pulled[0])
check("a conflict copy keeps its own suffix",
      pulled[1] == canon[:-5] + "-conflict-cccccccc.json", pulled[1])
check("another day on the same date is untouched",
      pulled[3] == session_filename({"date": "2026-01-12", "day": DAY2}))


class FakeAccount:
    """The reads a pull makes, answered from memory."""
    def __init__(self, sessions):
        self.sessions = sessions

    def rpc(self, name, **args):
        return {"coach_programs": [{"payload": base}],
                "coach_athletes_linked": [],
                "coach_session_logs": self.sessions, "coach_programme_facts": None}[name]


FINISH = {"2026-01-19": {"finishedAt": "2026-01-19T17:41:52.310Z"},
          "2026-01-20": {"finishedAt": ""}, "2026-01-21": {}}
with tempfile.TemporaryDirectory() as root:
    with contextlib.redirect_stdout(io.StringIO()):
        cmd_pull(FakeAccount([{"id": date, "session_date": date, "day": DAY1, "week": 2, "payload": {"schema": "tp-session-3", "date": date,
                                                       "day": DAY1, **finish}}
                              for date, finish in FINISH.items()]),
                 types.SimpleNamespace(athlete="fixture-slug", since=None, root=root))
    logs = os.path.join(root, "fixture-slug", "logs")
    got = {}
    for name in filter(lambda n: n.startswith("session-"), os.listdir(logs)):
        with open(os.path.join(logs, name), encoding="utf-8") as f:
            log = json.load(f)
        got[log["date"]] = {k: v for k, v in log.items() if k == "finishedAt"}
check("a pull keeps finished, not finished and not known apart", got == FINISH, got)

with open(os.path.join(ROOT, "athlete", "skills", "review-workout-log", "SKILL.md"),
          encoding="utf-8") as f:
    skill = " ".join(f.read().split())
check("the review skill reads finishedAt and keeps an absent key as not known",
      "`finishedAt` says whether they tapped Finish" in skill
      and "Key absent, on any version: not known." in skill
      and "Never call that session unfinished" in skill)

check("the review skill keeps missed, not reached, not known and repeated apart",
      all(words in skill for words in ("`notReached` is not missed.", "is not missed.** Say it is not known",
                                       "An `extras` log is a repeat.", "it is not planned progress")))
check("and still reviews a week with missed sessions and nothing logged",
      "A week with missed sessions and nothing logged is not empty: review it." in skill
      and "With nothing logged in it, keep the programme's present `reviewedThrough`" in skill)

# --- Allowed ----------------------------------------------------------------
logged = {(1, DAY1)}
check("an unchanged revision with a note passes", not revision_problems(base, revised(), logged))


def edit_load(prog):
    rows(prog, 3, DAY1)[0]["load"] = "held at W2 load"


check("a load edit in a week not yet trained passes",
      not revision_problems(base, revised(edit_load), logged))


def swap(prog):
    rows(prog, 3, DAY1)[0]["name"] = "Box squat"


check("substituting an exercise in place passes",
      not revision_problems(base, revised(swap), logged))


def reorder(week):
    def change(prog):
        day = rows(prog, week, DAY1)
        day[0]["name"], day[1]["name"] = day[1]["name"], day[0]["name"]
    return change


check("a reorder within a day not yet trained passes",
      not revision_problems(base, revised(reorder(3)), logged))

# --- Refused ----------------------------------------------------------------


def trained_edit(prog):
    rows(prog, 1, DAY1)[0]["load"] = "rewritten"


def insert_mid_day(prog):
    day = rows(prog, 1, DAY1)
    for i in range(len(day) - 1, 0, -1):
        day[i]["name"] = day[i - 1]["name"]
    day[0]["name"] = "New opener"


CASES = {
    "an edit to a week that already has a logged session":
        (revised(trained_edit), "already has a logged session"),
    "a reorder within a trained day": (revised(reorder(1)), "already has a logged session"),
    "an insert that shifts a trained day down":
        (revised(insert_mid_day), "already has a logged session"),
    "skipping a version": (revised(version=base["meta"]["version"] + 2), "must be v"),
    "re-publishing the same version": (revised(version=base["meta"]["version"]), "must be v"),
    "no changeNote": (revised(changeNote=""), "changeNote is missing"),
    "no reviewedThrough": (revised(reviewedThrough=None), "reviewedThrough is missing"),
    "a renamed block": (revised(block="Another block"), "meta.block changed"),
    "a different week count": (revised(weeks=5), "meta.weeks changed"),
    "a renamed day label": (revised(days=["Day 1 (Tue) - x", base["meta"]["days"][1]]),
                            "meta.days changed"),
}
for name, (prog, expect) in CASES.items():
    problems = revision_problems(base, prog, logged)
    check(f"refuses: {name}", any(expect in p for p in problems),
          "; ".join(problems) or "no problem raised")

print()
if failures:
    print(f"{len(failures)} FAILED: " + "; ".join(failures))
    sys.exit(1)
print(f"all {run} checks passed ({len(CASES)} refusal cases)")
