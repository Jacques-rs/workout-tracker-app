"""
programme_facts.py - how far an athlete got in each programme, as their phone says it.

coach_sync.py's `pull` feeds this what it read from the account and writes the answer beside the
session logs. Pure: no network, no files, no clock. The shape of the answer is
`tp-programme-facts-1` in docs/data-contracts.md.

These are mirrors, and the app's files own the rules:

  count()             js/programme-counts.js; both are held to samples/programme-counts.cases.json
  arrange()           arrange() in js/programme-records.js, without what only a phone stores
  planned_days(), session_state(), the rest of facts()
                      programmeCounts(), coachProgress() and programmeItems() in index.html

samples/coachfactstest.py runs the JavaScript and these side by side.

Where the coach cannot know something the phone does, facts() works out every answer it could be.
What they agree on is the answer; the rest is "not known".
"""
import datetime
import itertools
import math
import re

SCHEMA = "tp-programme-facts-1"
UNKNOWN = "not known"
EPOCH = "1970-01-01T00:00:00.000Z"


def text(value):
    return "" if value is None else str(value).strip()


def slug(s):
    """index.html slug()."""
    s = re.sub(r"[^a-z0-9]+", "-", (s or "").lower())
    return re.sub(r"(^-|-$)", "", s)[:40]


def program_key(payload):
    """index.html programKeyOf(): same key = a revision of the same block."""
    m = payload.get("meta") or {}
    return "|".join([slug(m.get("block")), slug(m.get("athleteId") or m.get("athlete")),
                     str(int(m.get("weeks") or 0)), str(len(m.get("days") or []))])


# --- Dates: YYYY-MM-DD strings throughout, "" when there is none -------------

def day(value):
    iso = text(value)
    try:
        return iso if re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", iso) \
            and datetime.date.fromisoformat(iso) else ""
    except ValueError:
        return ""


def add_days(iso, count):
    return (datetime.date.fromisoformat(iso) + datetime.timedelta(days=count)).isoformat() \
        if day(iso) else ""


def monday_of(iso):
    return add_days(iso, 1 - datetime.date.fromisoformat(iso).isoweekday()) if day(iso) else ""


def week_end(iso):
    return add_days(monday_of(iso), 6)


def stamp_of(value):
    """Any ISO time as the phone writes it, in UTC milliseconds, so stamps compare as text."""
    m = re.fullmatch(r"(\d{4}-\d\d-\d\d)[T ](\d\d:\d\d:\d\d)(?:\.(\d+))?(Z|[+-]\d\d(?::?\d\d)?)?",
                     text(value))
    if not m:
        return EPOCH
    zone = (m[4] or "Z").replace("Z", "+00:00").replace(":", "")
    try:
        at = datetime.datetime.strptime(f"{m[1]} {m[2]} {zone.ljust(5, '0')}", "%Y-%m-%d %H:%M:%S %z")
    except ValueError:
        return EPOCH
    return at.astimezone(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") \
        + (m[3] or "").ljust(3, "0")[:3] + "Z"


def whole(value, least):
    try:
        number = float(value)
        return max(least, math.floor(number)) if math.isfinite(number) else least
    except (TypeError, ValueError):
        return least


# --- What counts: js/programme-counts.js -------------------------------------

def _by_date(s):
    return s["date"], s["week"], s["day"]


def count(status, in_order, today, end_date, days, sessions):
    def copy(x):
        return {"week": int(x["week"]), "day": x["day"], "date": x.get("date") or "",
                "state": x.get("state") or "open"}
    planned = [copy(d) for d in days]
    last_week = max([0] + [d["week"] for d in planned])
    in_plan = {(d["week"], d["day"]) for d in planned}
    logged = {}
    for s in sorted(map(copy, sessions), key=_by_date):
        if s["state"] in ("done", "part") and 1 <= s["week"] <= last_week:
            logged.setdefault((s["week"], s["day"]), []).append(s)

    # The planned one is the first that was finished, or the first of all if none was.
    extras, counted = [], {}
    for key, tries in logged.items():
        pick = next((s for s in tries if s["state"] == "done"), tries[0])
        counted[key] = pick
        extras += [s for s in tries if s is not pick]
    extras.sort(key=_by_date)

    # Without dates, an early stop reached as far down the plan as the furthest logged session.
    furthest = max([i for i, d in enumerate(planned) if (d["week"], d["day"]) in counted], default=-1)
    over = status in ("ended", "stopped")

    def unlogged(d, index):
        date = "" if in_order else d["date"]
        if over:
            beyond = date > end_date if date and end_date else status == "stopped" and index > furthest
            return "not-reached" if beyond else "missed"
        return "missed" if status == "running" and date and week_end(date) < today else "open"

    out = []
    for i, d in enumerate(planned):
        hit = counted.get((d["week"], d["day"]))
        out.append({**d, "state": hit["state"] if hit else unlogged(d, i)})
    # Logged under a day name the plan does not have that week: it counts, at the end of its week.
    for key, pick in counted.items():
        if key in in_plan:
            continue
        at = next((i for i, d in enumerate(out) if d["week"] > key[0]), len(out))
        out.insert(at, {"week": key[0], "day": key[1], "date": "", "state": pick["state"]})

    return {"done": sum(d["state"] == "done" for d in out),
            "planned": sum(d["state"] != "not-reached" for d in out),
            "days": out, "extras": extras,
            "missedWeeks": sorted({d["week"] for d in out if d["state"] == "missed"}),
            "counted": counted}


# --- Now, Next and Past: js/programme-records.js -----------------------------

def record_of(raw):
    raw = raw or {}
    start, end = day(raw.get("startDate")), day(raw.get("endDate"))
    if end and start and end < start:
        end = ""
    return {"startDate": start, "endDate": end,
            "stopReason": text(raw.get("stopReason")) if end else "", "at": stamp_of(raw.get("at"))}


def merge_record(mine, theirs):
    """The later change wins whole; on a tie, the one that says more."""
    if not mine or not theirs:
        return mine or theirs
    a, b = record_of(mine), record_of(theirs)
    if a["at"] != b["at"]:
        return a if a["at"] > b["at"] else b

    def says(r):
        return bool(r["startDate"]) * 4 + bool(r["endDate"]) * 2 + bool(r["stopReason"])
    return a if says(a) > says(b) else b


def arrange(items, stored, today, sorted_once=True):
    """Every programme's dates and status, as {key: {startDate, endDate, plannedEnd, stopReason,
    status}}. An item has key, weeks, inOrder, start, trained, lastLogged, unfinished, complete,
    planned and createdAt, as arrange() in the app describes them; onPhone, trainedHere, active
    and sure are for the tests, because an account does not know them."""
    def last_day(item, start):
        return add_days(start, max(1, item["weeks"]) * 7 - 1) if start and not item["inOrder"] else ""

    entries = []
    for item in items:
        record = record_of(stored[item["key"]]) if stored.get(item["key"]) else None
        was = record
        if record and not record["startDate"] and item["trained"]:
            record = None
        sort = EPOCH if not item.get("onPhone") else \
            "1970-01-03T00:00:00.000Z" if item.get("trainedHere") else "1970-01-02T00:00:00.000Z"
        entries.append({
            "item": item, "record": record, "fresh": not record and bool(item["start"]),
            "start": record["startDate"] if record else item["start"],
            "end": record["endDate"] if record else "",
            "reason": record["stopReason"] if record else "",
            "at": record["at"] if record else max(was["at"] if was else "", sort),
            "released": False, "open": False, "no_dates": False})

    ordered = sorted((e for e in entries if e["start"]),
                     key=lambda e: (e["start"], e["at"], e["item"]["key"]))
    current = next((e for e in reversed(ordered) if e["start"] <= today), None)
    started = []
    for e in ordered:
        # Replaced before anyone trained it, so it never really started.
        if e is current or e["end"] or e["start"] > today or e["item"]["trained"] \
                or not e["item"].get("sure", True):
            started.append(e)
        else:
            e.update(start="", record=None, released=True)
    active = next((e for e in started if e["item"].get("active")), None)

    for i, e in enumerate(started):
        planned = last_day(e["item"], e["start"])
        cut = add_days(started[i + 1]["start"], -1) if i + 1 < len(started) else ""
        is_open = (not e["end"] or e["end"] > today) and (e is current or e["start"] > today)
        if e["fresh"] and e is current and not e["item"].get("active") \
                and not (active and active["start"] <= today):
            is_open = not (planned and planned < today) and bool(active or not e["item"].get("onPhone"))
        if not is_open and not e["end"]:
            e["end"] = min(filter(None, (planned, cut)), default="")
            if not e["end"] or e["end"] > today:
                e["end"] = max(e["item"]["lastLogged"], e["start"])
            e["end"] = min(e["end"], today)
            if cut:
                e["end"] = min(e["end"], cut)
        if not is_open and cut and e["end"] > cut:
            e["end"] = cut
        e["open"] = is_open
        e["no_dates"] = bool(e["end"]) and e["end"] < e["start"]

    since = current or active or (started[-1] if started else None)

    def waiting(e):
        item = e["item"]
        if (sorted_once and not e["released"]) or not since:
            return True
        if item["planned"]:
            return item["planned"] > since["start"]
        created, then = text(item["createdAt"]), text(since["item"]["createdAt"])
        return created > then if then else created[:10] >= since["start"]

    places = {}
    for e in entries:
        item, start, end, planned_end, status = e["item"], e["start"], "", last_day(e["item"], e["start"]), ""
        if start and e["open"]:
            status, end = "running" if e is current else "waiting", e["end"]
        elif start and not (e["no_dates"] and not item["trained"]):
            early = item["unfinished"] if item["inOrder"] else \
                not e["no_dates"] and e["end"] < planned_end and not item["complete"]
            status = "stopped" if early or e["reason"] or e["no_dates"] else "ended"
            if e["no_dates"]:
                start = planned_end = ""
            else:
                end = e["end"]
        elif not start and (not e["record"]["endDate"] if e["record"] else waiting(e)):
            start = item["planned"]
            planned_end, status = last_day(item, start), "waiting"
        else:
            start, planned_end, status = "", "", "never-started"
        places[item["key"]] = {"startDate": start, "endDate": end, "plannedEnd": planned_end,
                               "stopReason": e["reason"], "status": status}
    return places


# --- The plan: index.html, "the derived schedule" ----------------------------

WEEKDAYS = [re.compile(rf"\b{name}\b", re.I | re.A) for name in (
    "mon(?:day)?", "tue(?:s(?:day)?)?", "wed(?:nesday)?", "thu(?:r(?:s(?:day)?)?)?",
    "fri(?:day)?", "sat(?:urday)?", "sun(?:day)?")]


def match_weekday(s):
    return next((n for n, name in enumerate(WEEKDAYS, 1) if name.search(text(s))), 0)


def day_entries(program):
    """[(label, weekday)], weekday 0 when none is named. A day is a label, or an object."""
    out = []
    for d in (program.get("meta") or {}).get("days") or []:
        named, label = None, d
        if isinstance(d, dict):
            label = next((d[k] for k in ("label", "name", "day") if d.get(k) is not None), "")
            named = d.get("weekday")
        label = text(label)
        if not label:
            continue
        number = isinstance(named, (int, float)) and not isinstance(named, bool)
        weekday = (int(named) if 1 <= named < 8 else 0) if number else match_weekday(named)
        paren = re.search(r"\(([^)]*)\)", label)
        out.append((label, weekday or (match_weekday(paren[1]) if paren else 0) or match_weekday(label)))
    return out


def names_no_weekday(program):
    days = day_entries(program)
    return bool(days) and not any(weekday for _, weekday in days)


def weeks_of(program):
    return whole((program.get("meta") or {}).get("weeks"), 1)


def planned_days(program, start, in_order):
    """Every planned session, in plan order. A day with no exercises that week is not one."""
    days = day_entries(program)
    taken, nxt, placed = {w for _, w in days if w}, 1, []
    for label, weekday in days:
        if not weekday:
            while nxt <= 7 and nxt in taken:
                nxt += 1
            weekday = min(nxt, 7)
            taken.add(weekday)
            nxt += 1
        placed.append((label, weekday))
    v2 = (program.get("meta") or {}).get("schema") == "tp-program-2"
    rows = program.get("exercises") or []
    written = {(whole(e.get("week"), 0) if v2 else 0, e.get("day")) for e in rows}
    anchor = "" if in_order else monday_of(start)
    first = {}
    for label, weekday in placed:
        first.setdefault(label, weekday)
    return [{"week": week, "day": label,
             "date": add_days(anchor, (week - 1) * 7 + first[label] - 1)}
            for week in range(1, weeks_of(program) + 1) for label, _ in placed
            if (week if v2 else 0, label) in written]


# --- The logs: index.html coachProgress() and planSessions() -----------------

def session_state(payload):
    """(state, finish). `finish` is "finished", "not finished", or "not known" on a log that
    cannot say, which counts as done only when every exercise is."""
    def entry(e):
        if e.get("done"):
            return "done"
        return "part" if e.get("sets") or any(text(e.get(k)) for k in ("load", "reps", "rpe")) else "todo"
    states = [entry(e) for e in payload.get("entries") or [] if isinstance(e, dict)]
    at = payload.get("finishedAt")
    finish = UNKNOWN if at is None else "finished" if text(at) else "not finished"
    if finish == "finished" or (finish == UNKNOWN and states and set(states) == {"done"}):
        return "done", finish
    return ("part" if set(states) - {"todo"} else "open"), finish


def _latest(rows):
    """One row per date and day. A conflict copy is the same session, so the newest stands."""
    held = {}
    for r in rows:
        key = r["session_date"], r["day"]
        if key not in held or stamp_of(r.get("updated_at")) >= stamp_of(held[key].get("updated_at")):
            held[key] = r
    return [held[k] for k in sorted(held)]


def _week_one(rows):
    """The Monday most of these sessions say week 1 began."""
    votes = {}
    for r in rows:
        anchor = add_days(monday_of(r["session_date"]), -(whole(r["week"], 1) - 1) * 7)
        votes[anchor] = votes.get(anchor, 0) + 1
    return min(votes, key=lambda a: (-votes[a], a), default="")


# --- Putting it together -----------------------------------------------------

def _blocks(programs, rows):
    """The account's programmes by key. A file imported twice is two rows of one programme, and
    the row last trained from, else the newest, is the one read."""
    blocks, by_id = {}, {}
    for p in programs:
        block = blocks.setdefault(program_key(p["payload"]), {"rows": [], "logs": []})
        block["rows"].append(p)
        by_id[p.get("id")] = block
    lost = 0
    for r in rows:
        block = by_id.get(r.get("program_id"))
        if not block:
            # Its programme was removed from the account, perhaps to be imported again.
            named = [b for b in blocks.values() for m in [b["rows"][0]["payload"].get("meta") or {}]
                     if text(r["payload"].get("block")) == text(m.get("block"))
                     and text(r["payload"].get("athlete")) in ("", text(m.get("athlete")))]
            block = named[0] if len(named) == 1 else None
        if block:
            block["logs"].append(r)
        else:
            lost += 1
    for block in blocks.values():
        last = {p.get("id"): max((r["session_date"] for r in block["logs"]
                                  if r.get("program_id") == p.get("id")), default="")
                for p in block["rows"]}
        block["payload"] = max(block["rows"], key=lambda p: last[p.get("id")])["payload"]
    return blocks, lost


def _item(key, block, created, in_order, record):
    program, logs = block["payload"], block["logs"]
    weeks = weeks_of(program)
    need = len(planned_days(program, "", True))
    tried = max(len({(r["week"], r["day"]) for r in logs}),
                len({(r["week"], r["session_date"]) for r in logs}))
    return {"key": key, "weeks": weeks, "inOrder": in_order, "trained": bool(logs),
            "start": _week_one(logs), "lastLogged": max((r["session_date"] for r in logs), default=""),
            "unfinished": in_order and max([0] + [whole(r["week"], 1) for r in logs]) < weeks,
            "complete": bool(record and record["endDate"]) and need > 0 and tried >= need,
            "planned": monday_of(text((program.get("meta") or {}).get("startDate"))),
            "createdAt": next((created[p["id"]] for p in block["rows"] if created.get(p.get("id"))), "")}


def _agreed(answers):
    return answers[0] if all(a == answers[0] for a in answers) else UNKNOWN


def _reason(given, consent, none):
    """(reason, how to read it). The reason is never empty-handed: the second says why not."""
    if consent is not True:
        return "", "not shared" if consent is False else UNKNOWN
    if given is None:
        return "", none
    return (given, "given") if given else ("", "skipped")


def facts(programs, rows, account, today, since=""):
    """`programs` and `rows` are coach_programs and every one of coach_session_logs; `account` is
    coach_programme_facts, or None where the database does not have it. `since` opens the
    review window."""
    rows = [{**r, "week": whole(r.get("week"), 1)} for r in rows]
    blocks, lost = _blocks(programs, rows)
    known = account or {}
    consent = known.get("healthConsent") if account else None
    created = {p["programmeId"]: p["createdAt"] for p in known.get("programmes") or []}
    row_records = {r["programmeId"]: record_of({**r, "at": r.get("changedAt")})
                   for r in known.get("programmeRecords") or []}
    records, reasons, orders = {}, {}, {}
    for key, block in blocks.items():
        ids = [p.get("id") for p in block["rows"]]
        for i in ids:
            if i in row_records:
                records[key] = merge_record(records.get(key), row_records[i])
        for m in known.get("missedReasons") or []:
            if m["programmeId"] in ids:
                held, mine = reasons.get((key, m["week"])), (stamp_of(m["changedAt"]), text(m["reason"]))
                reasons[key, m["week"]] = max(held, mine) if held else mine
        choice = (known.get("runInOrder") or {}).get("runInOrder:" + key)
        orders[key] = names_no_weekday(block["payload"]) and \
            (choice if isinstance(choice, bool) else None)

    # Two things the phone knows and an account may not say: whether a programme with no weekdays
    # runs in order, and, without consent, that a reason for stopping was given at all.
    worlds = []
    for guess, hidden in itertools.product(
            (True, False) if None in orders.values() else (True,),
            ("", "withheld") if consent is False else ("",)):
        order = {k: guess if o is None else o for k, o in orders.items()}
        stored = {k: {**r, "stopReason": r["stopReason"] or hidden} for k, r in records.items()}
        items = [_item(k, b, created, order[k], records.get(k)) for k, b in blocks.items()]
        worlds.append((order, arrange(items, stored, today, True)))

    out = []
    for key, block in blocks.items():
        record, logs = records.get(key), _latest(block["logs"])
        # A record with no start, for a programme that was trained, is from before it was.
        sure = bool(record and (record["startDate"] or not logs)) or bool(records and not logs)
        sessions, finish = [], {}
        for r in logs:
            state, finish[r["session_date"], r["day"]] = session_state(r["payload"])
            sessions.append({"week": r["week"], "day": r["day"], "date": r["session_date"], "state": state})
        places = [w[1][key] for w in worlds]
        counts = [count(p["status"], order[key], today, p["endDate"],
                        planned_days(block["payload"], p["startDate"], order[key]), sessions)
                  for (order, _), p in zip(worlds, places)]
        days = []
        for versions in zip(*(c["days"] for c in counts)):
            state = _agreed([d["state"] for d in versions])
            if not sure and state not in ("done", "part"):
                state = UNKNOWN
            date = _agreed([d["date"] for d in versions])
            days.append({**versions[0], "state": state, "date": date if sure else UNKNOWN})

        def value(field):
            return _agreed([p[field] for p in places]) if sure else UNKNOWN
        status, end, counted = value("status"), value("endDate"), counts[0]["counted"]

        def listed(state):
            return [{"week": d["week"], "day": d["day"], "date": d["date"]}
                    for d in days if d["state"] == state]
        missed = {}
        for d in listed("missed"):
            missed.setdefault(d["week"], []).append({"day": d["day"], "date": d["date"]})
        weeks = []
        for week, lost_days in missed.items():
            given = reasons.get((key, week))
            reason, how = _reason(given and given[1], consent, "no answer")
            # By week, because a session is only missed once its week is over. One with no dates
            # is missed when the programme ends.
            over = max((week_end(d["date"]) for d in lost_days if day(d["date"])), default="") or end
            weeks.append({"week": week, "inWindow": not since or not day(over) or over > since,
                          "sessions": lost_days, "reason": reason, "reasonIs": how})
        unknown = listed(UNKNOWN)
        meta = block["payload"].get("meta") or {}
        entry = {
            "block": text(meta.get("block")), "programKey": key, "version": whole(meta.get("version"), 0),
            "status": status, "startDate": value("startDate"), "endDate": end,
            "plannedEnd": value("plannedEnd"),
            "runsInOrder": UNKNOWN if orders[key] is None and status != "waiting" else worlds[0][0][key],
            "done": sum(d["state"] == "done" for d in days),
            "planned": UNKNOWN if unknown else sum(d["state"] != "not-reached" for d in days),
            "partDone": [{"week": d["week"], "day": d["day"], "date": s["date"],
                          "finish": finish[s["date"], s["day"]]}
                         for d in days if d["state"] == "part" for s in [counted[d["week"], d["day"]]]],
            "missed": weeks, "notReached": listed("not-reached"), "notKnown": unknown,
            "extras": [{"week": x["week"], "day": x["day"], "date": x["date"], "state": x["state"],
                        "repeatOf": counted[x["week"], x["day"]]["date"]} for x in counts[0]["extras"]]}
        if status in ("stopped", UNKNOWN) or (record and record["stopReason"]):
            given = record["stopReason"] or None if record else None
            entry["stopReason"], entry["stopReasonIs"] = _reason(given, consent if sure else None, "none given")
        out.append(entry)

    place = ["running", "waiting", UNKNOWN, "stopped", "ended", "never-started"]
    out.sort(key=lambda e: e["startDate"] if day(e["startDate"]) else "", reverse=True)
    out.sort(key=lambda e: min(place.index(e["status"]), 3))
    return {"schema": SCHEMA, "asOf": today, "reviewedThrough": since,
            "reasonsShared": consent if account else UNKNOWN, "sessionsWithNoProgramme": lost,
            "programmes": out}
