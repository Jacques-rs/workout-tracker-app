#!/usr/bin/env python3
"""
coachfactstest.py - the coach is told the same about a programme as the phone says.

programme_facts.py mirrors js/programme-counts.js and arrange() in js/programme-records.js, so it
is held to the phone's own cases, run beside the JavaScript on thousands of random mixes, and
checked on one made-up account that samples/apptest.js gives to the app itself. Then what only the
coach's side has: what it cannot know, which reasons it may show, and the file a pull writes.

Run from the repo root (needs node, as the JavaScript tests do):
  python3 samples/coachfactstest.py
"""
import contextlib
import copy
import io
import json
import os
import random
import subprocess
import sys
import tempfile
import types

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "athlete", "skills", "program-builder", "scripts"))
import coach_sync  # noqa: E402
import programme_facts as pf  # noqa: E402

failures = []
run = 0


def check(name, got, want=True):
    global run
    run += 1
    good = got == want
    print(f"{'ok  ' if good else 'FAIL'}  {name}")
    if not good:
        print(f"        expected {want!r}\n        got      {got!r}")
        failures.append(name)


def sample(name):
    with open(os.path.join(ROOT, "samples", name), encoding="utf-8") as f:
        return json.load(f)


def flat(rows):
    return [[r["week"], r["day"], r["date"], r["state"]] for r in rows]


# --- The phone's own counting cases ------------------------------------------
CASES = sample("programme-counts.cases.json")
for case in CASES["cases"]:
    plan = [dict(zip(("week", "day", "date"), d)) for d in CASES["plans"][case["plan"]]]
    got = pf.count(case["status"], bool(case.get("inOrder")), case.get("today", ""), case.get("endDate", ""),
                   plan, [dict(zip(("week", "day", "date", "state"), s)) for s in case["sessions"]])
    want = case["expect"]
    days = want.get("days") or [[*d, s] for d, s in zip(CASES["plans"][case["plan"]], want["states"])]
    check("counts: " + case["name"],
          [got["done"], got["planned"], flat(got["days"]), flat(got["extras"]), got["missedWeeks"]],
          [want["done"], want["planned"], days, want["extras"], want["missedWeeks"]])

# --- Side by side with the JavaScript ----------------------------------------
TODAY = "2026-10-14"
rnd = random.Random(78)


def some_day():
    return pf.add_days("2026-08-03", rnd.randrange(112))


def random_count():
    plan = [{"week": w, "day": d, "date": rnd.choice(["", pf.add_days("2026-09-07", (w - 1) * 7 + i * 2)])}
            for w in range(1, rnd.randint(1, 5) + 1) for i, d in enumerate("ABC") if rnd.random() < .9]
    return {"status": rnd.choice(["running", "waiting", "ended", "stopped", "never-started"]),
            "inOrder": rnd.random() < .3, "today": some_day(), "endDate": rnd.choice(["", some_day()]), "days": plan,
            "sessions": [{"week": rnd.randint(1, 6), "day": rnd.choice("ABCD"), "date": some_day(),
                          "state": rnd.choice(["done", "part", "open"])} for _ in range(rnd.randrange(9))]}


def random_places():
    items, stored = [], {}
    for i in range(rnd.randint(1, 6)):
        trained, in_order = rnd.random() < .5, rnd.random() < .25
        phone = rnd.random() < .5
        start = pf.add_days("2026-08-03", 7 * rnd.randrange(16)) if trained or phone else ""
        items.append({"key": f"p{i}", "weeks": rnd.randint(1, 6), "inOrder": in_order, "trained": trained,
                      "onPhone": phone, "trainedHere": phone and trained, "active": i == 0 and phone,
                      "start": start, "sure": rnd.random() < .8, "unfinished": in_order and rnd.random() < .5,
                      "complete": rnd.random() < .2, "lastLogged": pf.add_days(start, rnd.randrange(20)) if trained else "",
                      "planned": pf.add_days("2026-08-03", 7 * rnd.randrange(16)) if rnd.random() < .5 else "",
                      "createdAt": f"2026-0{rnd.randint(7, 9)}-1{rnd.randrange(10)}T09:00:00Z"})
        if rnd.random() < .7:
            stored[f"p{i}"] = {"startDate": pf.add_days("2026-08-03", 7 * rnd.randrange(16)) if rnd.random() < .8 else None,
                               "endDate": some_day() if rnd.random() < .5 else None,
                               "stopReason": rnd.choice(["", "", "No time"]),
                               "at": f"2026-10-{rnd.randint(1, 12):02d}T08:00:00{rnd.choice(['Z', '.5+00:00', '+02:00'])}"}
    return {"items": items, "stored": stored, "sorted": rnd.random() < .7}


counting = [random_count() for _ in range(4000)]
placing = [random_places() for _ in range(6000)]
JS = """
const { count } = require("./js/programme-counts.js"), { arrange } = require("./js/programme-records.js");
const { counting, placing, today } = JSON.parse(require("fs").readFileSync(0, "utf8"));
const places = p => Object.fromEntries([p.now, ...p.next, ...p.past].filter(Boolean).map(({ key, ...x }) => [key, x]));
process.stdout.write(JSON.stringify([counting.map(c => count(c)),
  placing.map(p => places(arrange(p.items, p.stored, today, p.sorted)))]));
"""
js_counts, js_places = json.loads(subprocess.run(
    ["node", "-e", JS], cwd=ROOT, check=True, capture_output=True, text=True,
    input=json.dumps({"counting": counting, "placing": placing, "today": TODAY})).stdout)


def first_difference(inputs, mine, theirs):
    return next(({"input": i, "python": m, "phone": t} for i, m, t in zip(inputs, mine, theirs) if m != t), None)


def py_count(c):
    got = pf.count(c["status"], c["inOrder"], c["today"], c["endDate"], c["days"], c["sessions"])
    got.pop("counted")
    return got


check("4000 random programmes count as the phone counts them",
      first_difference(counting, map(py_count, counting), js_counts), None)
check("6000 random libraries get the phone's dates and status", first_difference(
    placing, (pf.arrange(p["items"], p["stored"], TODAY, p["sorted"]) for p in placing), js_places), None)
seen = {x["status"] for p in js_places for x in p.values()}
check("with every status among them", seen, {"running", "waiting", "ended", "stopped", "never-started"})

# --- One made-up account, which the app is given too -------------------------
FIX = sample("coach-facts.cases.json")
RUN, FIN, STOP, ORDER = ("running-now|sample|4|3", "finished|sample|2|2", "stopped-early|sample|3|2",
                         "in-order|sample|2|2")


def read(edit=None, since="", **change):
    f = {**copy.deepcopy(FIX), **change}
    if edit:
        edit(f)
    found = pf.facts(f["programs"], f["sessions"], f["account"], f["today"], since)
    return {p["programKey"]: p for p in found["programmes"]}


def listed(p):
    """What the file says of a programme, in the fixture's terms: everything but done and to come."""
    return sorted([[w["week"], s["day"], s["date"], "missed"] for w in p["missed"] for s in w["sessions"]]
                  + [[d["week"], d["day"], d["date"], "not-reached"] for d in p["notReached"]]
                  + [[d["week"], d["day"], "part"] for d in p["partDone"]])


base = read()
check("every programme is there once", sorted(base), sorted(FIX["expect"]))
for key, want in FIX["expect"].items():
    p = base[key]
    check(f"{p['block']}: status, dates and counts are the phone's",
          [p["status"], p["startDate"], p["endDate"], p["done"], p["planned"], p["notKnown"]],
          [want["status"], want["startDate"], want["endDate"], want["done"], want["planned"], []])
    if "days" in want:
        check(f"{p['block']}: what was missed, not reached and part done", listed(p), sorted(
            d if d[3] != "part" else [d[0], d[1], "part"] for d in want["days"] if d[3] in ("missed", "not-reached", "part")))
        check(f"{p['block']}: extras", flat(p["extras"]), want["extras"])
check("the running one comes first, then what waits", [p["status"] for p in read().values()],
      ["running", "waiting", "waiting", "stopped", "ended", "stopped"])
check("a repeat names the session that counts", base[FIN]["extras"][0]["repeatOf"], "2026-08-31")
check("and so does a first try that was finished another day",
      [base[RUN]["extras"][0][k] for k in ("date", "state", "repeatOf")], ["2026-10-14", "part", "2026-10-17"])
check("a part-done log that cannot say is not called unfinished", base[STOP]["partDone"][0]["finish"], "not known")


def reasons(p):
    return [[w["week"], w["reason"], w["reasonIs"]] for w in p["missed"]]


check("a reason, a skip and no answer are told apart", reasons(base[RUN]),
      [[1, "", "no answer"], [2, "", "skipped"], [3, "Travelling", "given"]])
check("a reason is not shown for a week with nothing missed", "Too sore" in json.dumps(base), False)
check("why it was stopped", [base[STOP]["stopReason"], base[STOP]["stopReasonIs"]], ["Ill or hurt", "given"])


def no_consent(f):
    """As coach_programme_facts answers without consent in force."""
    f["account"].update(healthConsent=False, missedReasons=[])
    for r in f["account"]["programmeRecords"]:
        r["stopReason"] = None


hidden = read(no_consent)
check("without consent, the same counts", {k: [p["done"], p["planned"]] for k, p in hidden.items() if k != ORDER},
      {k: [p["done"], p["planned"]] for k, p in base.items() if k != ORDER})
check("and every reason says it is not shared", {w["reasonIs"] for p in hidden.values() for w in p["missed"]}
      | {p["stopReasonIs"] for p in hidden.values() if "stopReasonIs" in p}, {"not shared"})
check("where a hidden reason could be the only sign of an early stop, it is not known",
      [hidden[ORDER]["status"], [d["day"] for d in hidden[ORDER]["notKnown"]], hidden[ORDER]["planned"]],
      ["not known", ["Day 2 - Upper"], "not known"])
check("while what was missed either way still is", reasons(hidden[ORDER]), [[1, "", "not shared"]])

old = read(account=None)
check("a database without the function: done, part done and extras are known",
      [[old[k]["done"], len(old[k]["partDone"]), flat(old[k]["extras"])] for k in (RUN, FIN, STOP, ORDER)],
      [[base[k]["done"], len(base[k]["partDone"]), flat(base[k]["extras"])] for k in (RUN, FIN, STOP, ORDER)])
check("nothing is called missed or not reached",
      [p["missed"] + p["notReached"] for p in old.values()], [[]] * len(old))
check("and the rest is not known", {(p["status"], p["startDate"], p["planned"], p["stopReasonIs"])
                                    for p in old.values()}, {("not known",) * 4})


def drop_record(f):
    keys = {p["id"] for p in f["programs"] if pf.program_key(p["payload"]) == RUN}
    f["account"]["programmeRecords"] = [r for r in f["account"]["programmeRecords"] if r["programmeId"] not in keys]


lone = read(drop_record)
check("a trained programme with no record: no dates, and nothing missed",
      [lone[RUN][k] for k in ("status", "startDate", "done", "planned", "missed")],
      ["not known", "not known", 5, "not known", []])
check("its untrained days are listed as not known", len(lone[RUN]["notKnown"]), 7)
check("and the others read as before", [lone[k] for k in (FIN, STOP, ORDER)], [base[k] for k in (FIN, STOP, ORDER)])
unset = read(lambda f: f["account"].update(runInOrder={}))[ORDER]
check("no word on whether it runs in order: that is not known, and neither is what depends on it",
      [unset["runsInOrder"], unset["done"], [d["day"] for d in unset["notKnown"]]],
      ["not known", 2, ["Day 2 - Upper"]])
check("a programme with a weekday is never in order, whatever the setting",
      read(lambda f: f["account"]["runInOrder"].update({"runInOrder:" + RUN: True}))[RUN]["runsInOrder"], False)


def remove_programme(f):
    f["programs"] = [p for p in f["programs"] if pf.program_key(p["payload"]) != STOP]


f = {**copy.deepcopy(FIX)}
remove_programme(f)
check("sessions of a programme no longer in the library are counted aloud",
      pf.facts(f["programs"], f["sessions"], f["account"], f["today"])["sessionsWithNoProgramme"], 2)

# --- The review window -------------------------------------------------------


def window(since):
    return [w["week"] for w in read(since=since)[RUN]["missed"] if w["inWindow"]]


check("with no review yet, every missed week is in the window", window(""), [1, 2, 3])
check("a week reviewed before it was over is still in it", window("2026-10-17"), [2, 3])
check("a week that was over is not", window("2026-10-18"), [3])

# --- Older programmes and days as objects ------------------------------------
for name in ("program.sample.json", "program.v2.sample.json"):
    prog = sample(name)
    days = pf.planned_days(prog, "2026-10-12", False)
    check(f"{name}: every week of it is planned, on dates",
          [len(days), all(d["date"] for d in days)], [prog["meta"]["weeks"] * len(prog["meta"]["days"]), True])
for name, want in (("session.sample.json", "not known"), ("session.v2.sample.json", "not known"),
                   ("session.v3.sample.json", "finished")):
    check(f"{name} says if it was finished: {want}", pf.session_state(sample(name))[1], want)
odd = {"meta": {"schema": "tp-program-2", "weeks": "2", "days": [{"label": "A", "weekday": 3}, "Day 2 (Fri) - Monday grind", "C"]},
       "exercises": [{"week": w, "day": d} for w in (1, 2) for d in ("A", "Day 2 (Fri) - Monday grind", "C")][:5]}
check("days as objects, a weekday in brackets, one with none, and a day left out of a week",
      [d["date"] for d in pf.planned_days(odd, "2026-10-14", False)],
      ["2026-10-14", "2026-10-16", "2026-10-12", "2026-10-21", "2026-10-23"])

# --- What a pull writes ------------------------------------------------------


class FakeAccount:
    def __init__(self, missing=False):
        self.missing = missing

    def rpc(self, name, **args):
        if name == "coach_programme_facts" and self.missing:
            raise coach_sync.ApiError("no function", self.missing)
        own = args.get("athlete") == coach_sync.SELF
        return {"coach_programs": FIX["programs"] if own else [], "coach_athletes_linked": [],
                "coach_session_logs": FIX["sessions"], "coach_programme_facts": FIX["account"]}[name]


def pull(account, root):
    said = io.StringIO()
    with contextlib.redirect_stdout(said):
        coach_sync.cmd_pull(account, types.SimpleNamespace(athlete="sample", since=None, root=root))
    with open(os.path.join(root, "sample", "logs", coach_sync.FACTS_FILE), encoding="utf-8") as fh:
        return json.load(fh), said.getvalue()


with tempfile.TemporaryDirectory() as root:
    written, said = pull(FakeAccount(), root)
    check("a pull writes the facts beside the logs, for the window it pulled",
          [written["schema"], written["reviewedThrough"], len(written["programmes"])],
          ["tp-programme-facts-1", "2026-09-04", 6])
    check("and only that window's sessions", min(n for n in os.listdir(os.path.join(root, "sample", "logs"))
                                                 if n.startswith("session-"))[:18], "session-2026-09-07")
    check("no reason is printed", any(w in said for w in ("Ill or hurt", "Travelling", "No time")), False)
    written, said = pull(FakeAccount("PGRST202"), root)
    check("without the function the pull carries on and says so",
          ["does not have coach_programme_facts yet" in said, written["reasonsShared"],
           written["programmes"][0]["status"]], [True, "not known", "not known"])
    try:
        pull(FakeAccount("42501"), root)
        refused = False
    except coach_sync.ApiError:
        refused = True
    check("any other refusal is not mistaken for that", refused)
ignored = subprocess.run(["git", "check-ignore", "-q", f"athlete/sample/logs/{coach_sync.FACTS_FILE}"], cwd=ROOT)
check("git ignores the file", ignored.returncode, 0)


class Paged(coach_sync.Account):
    """A server that gives at most two rows at a time."""
    def _post(self, path, body, method="POST", headers=None):
        at = int(path.split("offset=")[1])
        return FIX["sessions"][at:at + 2]


check("a list the server cuts short is read to its end",
      [len(Paged("", "").rpc("coach_session_logs", athlete=who)) for who in ("x", coach_sync.SELF)],
      [len(FIX["sessions"])] * 2)

print()
if failures:
    print(f"{len(failures)} FAILED: " + "; ".join(failures))
    sys.exit(1)
print(f"all {run} checks passed")
