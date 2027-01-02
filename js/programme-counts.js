(function (root, factory) {
  "use strict";
  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }
  root.TPProgrammeCounts = exported;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* What counts in a programme: done, part done, missed, not reached, and the extras. Pure, and
     the only place that decides. samples/programme-counts.cases.json holds the coach's side to the
     same answers, so a rule changes there too. `count()` takes

       status    as TPProgrammeRecords.arrange() gives it
       inOrder   it has no set days
       today     YYYY-MM-DD, as every date here, or ""
       endDate   its last day, inclusive (`startDate` is taken and not needed)
       days      [{ week, day, date }] the planned sessions, in plan order
       sessions  [{ week, day, date, state }] "done" | "part" | "open", in any order.
                 "open" has nothing logged in it, so it counts for nothing

     and returns { done, planned, days, extras, missedWeeks }. Every logged session in the
     programme's weeks is in `days` or in `extras`, once. */
  const DAY_MS = 864e5;

  // The Sunday of a date's week, on UTC midnights so a clock change cannot move it.
  function weekEnd(iso) {
    const at = Date.parse(iso + "T00:00:00Z");
    if (!Number.isFinite(at)) return "";
    return new Date(at + (7 - (new Date(at).getUTCDay() || 7)) * DAY_MS).toISOString().slice(0, 10);
  }
  function compare(a, b) { return a < b ? -1 : a > b ? 1 : 0; }
  function keyOf(x) { return x.week + "|" + x.day; }

  function count(input) {
    const { status, inOrder, today, endDate } = input;
    const copy = x => ({ week: Number(x.week), day: x.day, date: x.date || "", state: x.state || "open" });
    const planned = (input.days || []).map(copy), lastWeek = Math.max(0, ...planned.map(d => d.week));
    const inPlan = new Set(planned.map(keyOf)), logged = new Map();
    (input.sessions || []).map(copy)
      .filter(s => (s.state === "done" || s.state === "part") && s.week >= 1 && s.week <= lastWeek)
      .sort((a, b) => compare(a.date, b.date) || a.week - b.week || compare(a.day, b.day))
      .forEach(s => { logged.set(keyOf(s), (logged.get(keyOf(s)) || []).concat(s)); });

    /* The planned one is the first that was finished, or the first of all if none was. So doing
       a part-done session again finishes it, and doing a finished one again changes nothing. */
    const extras = [], counted = new Map();
    logged.forEach((list, key) => {
      const pick = list.find(s => s.state === "done") || list[0];
      counted.set(key, pick.state);
      extras.push(...list.filter(s => s !== pick));
    });
    extras.sort((a, b) => compare(a.date, b.date) || a.week - b.week || compare(a.day, b.day));

    /* Without dates, an early stop reached as far down the plan as the furthest logged session. */
    const furthest = planned.reduce((far, d, i) => counted.has(keyOf(d)) ? i : far, -1);
    const over = status === "ended" || status === "stopped";
    function unlogged(d, index) {
      const date = inOrder ? "" : d.date;
      if (over) {
        const beyond = date && endDate ? date > endDate : status === "stopped" && index > furthest;
        return beyond ? "not-reached" : "missed";
      }
      return status === "running" && date && weekEnd(date) < today ? "missed" : "open";
    }
    const days = planned.map((d, i) => ({ ...d, state: counted.get(keyOf(d)) || unlogged(d, i) }));

    /* Logged under a day name the plan does not have that week: real training and no repeat, so it
       counts, at the end of its week. */
    logged.forEach((list, key) => {
      if (inPlan.has(key)) return;
      const { week, day } = list[0], after = days.findIndex(d => d.week > week);
      days.splice(after < 0 ? days.length : after, 0, { week, day, date: "", state: counted.get(key) });
    });

    return {
      done: days.filter(d => d.state === "done").length,
      planned: days.filter(d => d.state !== "not-reached").length,
      days, extras,
      missedWeeks: [...new Set(days.filter(d => d.state === "missed").map(d => d.week))].sort((a, b) => a - b)
    };
  }

  return { count };
});
