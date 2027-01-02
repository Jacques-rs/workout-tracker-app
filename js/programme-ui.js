(function (root, factory) {
  "use strict";
  const exported = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = exported;
    return;
  }
  root.TPProgrammeUI = exported.createProgrammeUI(root.document);
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  /* The Programme screen: Now, Next and Past. It draws a plain view model and calls back; it
     never reads storage, the network or the app. `render(host, view, today)` takes

       view = { now: V | null, next: [V], past: [V] }   in the order they are listed
       V    = { key, title, weeks, inOrder, startDate, endDate, plannedEnd, stopReason,
                status: "running" | "waiting" | "ended" | "stopped" | "never-started",
                done, planned, stoppedWeek, update: null | { reason },
                picked: a waiting one's startDate was chosen by the athlete, not only planned,
                over: nothing is left to train, where the dates and the count cannot say so,
                grid: [{ week, label, current, days: [{ day, title, date, state }] }],
                extras: [{ week, day, title, date, state }], repeats in date order, or absent }

     A day's state is "done", "part", "missed", "not-reached" or "open", as
     js/programme-counts.js gives it, and an extra's is "done" or "part".
     In the grid `date` is the day a session is planned for, which is what lets it name its
     columns; an extra's is the day it was done.
     Every callback is optional, and a control whose callback is missing is not drawn:

       onDay(key, week, day)       a day in any grid
       onUseUpdate(key)            takes the coach's update
       onStartDate(key)            and canStartDate(key): without it the date is only shown
       onRunInOrder(key, on)       and canRunInOrder(key): without it there is no switch
       onRemove(key)               and canRemove(key)
       onAdd()
       onLeave()                   about to redraw on a tap, while the scroll is still the old one
       onPlace({ tab, key })       redrawn: for the back button and the new scroll
       mainAction(v, over)  endActions(v, over)   nodes for the programme's page: the one action
                                   that matters under its name, and the quiet ones above Remove.
                                   `over` is what "All weeks done" goes by
       rowAction(v)                a node under a programme's row in the Past list
       nowNote()                   a node for the bottom of Now */

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const TABS = [["now", "Now"], ["next", "Next"], ["past", "Past"]];
  const MARK = { done: "✓", part: "◐", missed: "–", "not-reached": "" };
  const WORDS = { done: "Done", part: "Part done", missed: "Missed", "not-reached": "Not reached" };
  const DAY_MS = 864e5;
  const MAX_COLUMNS = 7;

  function text(value) {
    return String(value == null ? "" : value).trim();
  }

  // Whole days since the epoch, so a clock change can never move a date. null if not a date.
  function dayNumber(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(iso));
    if (!m) return null;
    const time = Date.UTC(+m[1], +m[2] - 1, +m[3]);
    return new Date(time).getUTCDate() === +m[3] ? time / DAY_MS : null;
  }
  // 0 = Monday. Day 0 of the epoch was a Thursday.
  function weekdayOf(iso) {
    const n = dayNumber(iso);
    return n == null ? -1 : (((n + 3) % 7) + 7) % 7;
  }
  function shortDate(iso) {
    const n = dayNumber(iso);
    if (n == null) return "";
    const date = new Date(n * DAY_MS);
    return `${date.getUTCDate()} ${MONTHS[date.getUTCMonth()]}`;
  }
  function longDate(iso) {
    const short = shortDate(iso);
    return short && `${WEEKDAYS[weekdayOf(iso)]} ${short}`;
  }
  // A year is said only when it is not this one, and once when both ends share it.
  function range(from, to, today) {
    const ends = [from, to].filter(shortDate), year = iso => iso.slice(0, 4), now = text(today).slice(0, 4);
    const same = ends.every(iso => year(iso) === year(ends[0]));
    return ends.map((iso, i) => shortDate(iso) +
      (same ? (i === ends.length - 1 && year(iso) !== now ? " " + year(iso) : "") : " " + year(iso))).join(" to ");
  }
  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }
  function gridOf(v) {
    return Array.isArray(v.grid) ? v.grid : [];
  }
  function extrasOf(v) {
    return Array.isArray(v.extras) ? v.extras : [];
  }

  function isOver(v, today) {
    if (v.status !== "running") return false;
    const end = dayNumber(v.plannedEnd), now = dayNumber(today);
    return !!v.over || (end != null && now != null && end < now) || (v.planned > 0 && v.done >= v.planned);
  }
  // The line under a programme's name: where it is in time, and whether it is being trained.
  function statusWords(v, today) {
    const weeks = Number(v.weeks) > 0 ? plural(Number(v.weeks), "week") : "";
    let tone = "", lead = "", rest = [];
    if (v.status === "running") {
      const current = gridOf(v).find(row => row.current), end = v.endDate || v.plannedEnd;
      if (isOver(v, today)) {
        tone = "done"; lead = "All weeks done"; rest = [range(v.startDate, end, today)];
      } else {
        tone = "now"; lead = current ? `Week ${current.week} of ${v.weeks}` : weeks;
        rest = [longDate(end) && `ends ${longDate(end)}`];
      }
    } else if (v.status === "waiting") {
      tone = v.picked ? "now" : "";
      lead = v.picked ? `Starts ${longDate(v.startDate)}`
        : v.startDate ? `Planned for ${longDate(v.startDate)}` : "No start date yet";
      rest = [weeks];
    } else if (v.status === "never-started") {
      lead = "Never started"; rest = [weeks];
    } else {
      lead = range(v.startDate, v.endDate || v.plannedEnd, today) || weeks;
      if (v.status === "stopped") rest = [v.stoppedWeek ? `stopped early in week ${v.stoppedWeek}` : "stopped early"];
    }
    return { tone, lead, rest: rest.filter(Boolean) };
  }
  // The one count. A programme nobody trained has nothing to count.
  function countWords(v) {
    if (v.status === "waiting" || v.status === "never-started" || !(v.planned > 0)) return "";
    const extras = extrasOf(v).length;
    return `${v.done || 0} of ${plural(v.planned, "session")}${extras ? " · " + extras + " extra" : ""}`;
  }
  // "Day 2": the number its label gives, else its place in the week it repeats.
  function dayWords(v, extra) {
    const numbered = /^\s*Day\s+(\d+)/i.exec(text(extra.day));
    if (numbered) return "Day " + numbered[1];
    const row = gridOf(v).find(r => r.week === extra.week);
    const at = row ? row.days.findIndex(d => d.day === extra.day) : -1;
    return at < 0 ? text(extra.day) : "Day " + (at + 1);
  }
  // The empty weeks between two programmes that were trained. Less than one is not a gap.
  function gapWords(newer, older) {
    const from = dayNumber(older.endDate || older.plannedEnd), to = dayNumber(newer.startDate);
    const days = from == null || to == null ? 0 : to - from - 1;
    return days >= 7 ? `${plural(Math.round(days / 7), "week")} between` : "";
  }

  /* One column per training day, so a week without one leaves a hole rather than moving the
     rest along. Too many to tap at 320px, and each week wraps its own days instead. */
  function columnsOf(v) {
    const columns = [];
    gridOf(v).slice().sort((a, b) => b.days.length - a.days.length).forEach(row => row.days.forEach(day => {
      let column = columns.find(c => c.day === day.day);
      if (!column) columns.push(column = { day: day.day, weekday: weekdayOf(day.date) });
      if (column.weekday !== weekdayOf(day.date)) column.weekday = -1;
    }));
    if (columns.length > MAX_COLUMNS) return null;
    // A day logged under a label the programme no longer has is last, with no name.
    const order = c => c.weekday < 0 ? 7 : c.weekday;
    if (!v.inOrder) columns.sort((a, b) => order(a) - order(b));
    return columns.map(c => ({ day: c.day, name: !v.inOrder && WEEKDAYS[c.weekday] || "" }));
  }

  function createProgrammeUI(document) {
    let options = {};
    let place = { tab: "now", key: "" };
    let drawn = null;       // the last render's arguments, for a redraw on a tap
    let spots = {};         // the controls a tap can land focus back on

    function node(tag, props, children) {
      const element = document.createElement(tag);
      Object.entries(props || {}).forEach(([key, value]) => {
        if (key === "attrs") Object.entries(value).forEach(([name, attr]) => element.setAttribute(name, attr));
        else element[key] = value;
      });
      (Array.isArray(children) ? children : [children]).forEach(child => {
        if (child || child === 0) element.append(child.nodeType ? child : document.createTextNode(String(child)));
      });
      return element;
    }
    // `of` is what it acts on, for a name that makes sense away from the page it sits on.
    function button(label, className, onclick, of) {
      return node("button", { className, onclick, attrs: of ? { "aria-label": `${label}: ${of}` } : {} }, label);
    }

    function can(name, key) {
      return !options[name] || options[name](key);
    }

    function move(next, focus) {
      if (options.onLeave) options.onLeave();
      place = { tab: next.tab, key: next.key || "" };
      if (drawn) {
        render(...drawn);
        if (spots[focus] && spots[focus].focus) spots[focus].focus({ preventScroll: true });
      }
      if (options.onPlace) options.onPlace({ ...place });
    }

    function tabs(view) {
      const counts = { now: 0, next: view.next.length, past: view.past.length };
      return node("div", { className: "seg pt-tabs", attrs: { role: "group", "aria-label": "Programmes" } },
        TABS.map(([tab, label]) => spots[tab] = node("button", {
          onclick: () => move({ tab }, tab),
          attrs: { "aria-pressed": String(place.tab === tab) }
        }, counts[tab] ? `${label} · ${counts[tab]}` : label)));
    }

    function statusLine(v, today) {
      const words = statusWords(v, today);
      return node("span", { className: "prog-meta" }, [
        words.tone ? node("span", { className: "pt-" + words.tone }, words.lead) : words.lead,
        ...words.rest.map(part => " · " + part)
      ]);
    }

    function updateBox(v) {
      if (!v.update || (v.status !== "running" && v.status !== "waiting")) return null;
      const reason = text(v.update.reason);
      return node("section", { className: "pt-update" }, [
        node("strong", {}, "Your coach updated this"),
        reason ? node("p", {}, reason) : null,
        options.onUseUpdate ? button("Use the update", "primary", () => options.onUseUpdate(v.key), v.title) : null
      ]);
    }

    function dayCell(v, row, day, today) {
      const isToday = v.status === "running" && !v.inOrder && !!day.date && day.date === today;
      const state = WORDS[day.state] ? day.state : "open";
      const words = WORDS[state] || (v.status === "running" || v.status === "waiting" ? "Planned" : "Not done");
      const when = v.inOrder ? "" : longDate(day.date);
      return node("button", {
        className: "pt-day",
        onclick: () => { if (options.onDay) options.onDay(v.key, row.week, day.day); },
        attrs: {
          "data-state": state, ...(isToday ? { "data-today": "true" } : {}),
          "aria-label": [`Week ${row.week}`, text(day.title) || text(day.day), when, isToday ? "today" : ""]
            .filter(Boolean).join(", ") + ": " + words
        }
      }, MARK[state] || "");
    }
    function grid(v, today) {
      const rows = gridOf(v), columns = columnsOf(v), over = isOver(v, today);
      if (!rows.some(row => row.days.length)) return null;
      const wide = columns ? columns.length : MAX_COLUMNS;
      const line = (label, cells, attrs) => node("div", { className: "pt-week", attrs: attrs || {} }, [
        label, node("div", { className: "pt-days", attrs: { style: `--pt-cols:${wide}` } }, cells)]);
      const states = new Set();
      const lines = rows.map(row => {
        const now = !!row.current && v.status === "running" && !over;
        const cells = (columns || row.days).map(column => {
          const day = row.days.find(d => d.day === column.day);
          if (!day) return node("span", { attrs: { "aria-hidden": "true" } });
          states.add(day.state);
          return dayCell(v, row, day, today);
        });
        return line(
          node("span", { className: "pt-weekno", attrs: { "aria-hidden": "true", "data-now": String(now) } }, "W" + row.week),
          row.days.length ? cells : node("span", { className: "pt-none" }, "No sessions this week"),
          { role: "group", "aria-label": (text(row.label) || `Week ${row.week}`) + (now ? ", current week" : "") });
      });
      const heads = columns && columns.some(c => c.name)
        ? line(node("span"), columns.map(c => node("span", { className: "pt-head" }, c.name)), { "aria-hidden": "true" })
        : null;
      const legend = Object.keys(WORDS).filter(state => states.has(state))
        .map(state => node("span", {}, MARK[state] ? `${MARK[state]} ${WORDS[state]}` : `Faded: ${WORDS[state].toLowerCase()}`));
      return node("div", { className: "pt-grid" }, [heads, ...lines,
        legend.length ? node("div", { className: "pt-legend" }, legend) : null]);
    }

    // Outside the numbered weeks, because a repeat is in none of them.
    function extraRows(v) {
      const extras = extrasOf(v);
      if (!extras.length) return null;
      return node("section", { className: "pt-extras" }, [
        node("h3", {}, "Extra sessions"),
        node("div", { className: "mrows" }, extras.map(extra => node("div", { className: "mrow" }, node("span", { className: "grow" }, [
          node("span", { className: "pt-label" }, text(extra.title) || text(extra.day)),
          node("span", { className: "pt-small" }, [`Extra · repeat of Week ${extra.week}, ${dayWords(v, extra)}`,
            longDate(extra.date), extra.state === "part" ? WORDS.part : ""].filter(Boolean).join(" · "))
        ]))))
      ]);
    }

    function startRow(v) {
      const date = longDate(v.startDate) || "Not set";
      const change = options.onStartDate && can("canStartDate", v.key);
      return node("div", { className: "mrow" }, [
        node("span", { className: "mrow-l" }, "Start date"),
        change
          ? node("button", { className: "mrow-val", onclick: () => options.onStartDate(v.key),
              attrs: { "aria-label": `Start date, ${date}. Change` } },
            [date, node("span", { className: "mrow-c", attrs: { "aria-hidden": "true" } }, "›")])
          : node("span", { className: "mrow-v" }, date)
      ]);
    }
    function orderRow(v) {
      if (!options.onRunInOrder || !can("canRunInOrder", v.key)) return null;
      return node("div", { className: "mrow" }, [
        node("span", { className: "grow" }, [
          node("span", { className: "pt-label" }, "Run in order"),
          node("span", { className: "pt-small" }, "No set days, just the next session")
        ]),
        node("button", { className: "sw", onclick: () => options.onRunInOrder(v.key, !v.inOrder),
          attrs: { role: "switch", "aria-checked": String(!!v.inOrder), "aria-label": `Run in order: ${v.title}` } })
      ]);
    }
    function slot(name, v, today) {
      const content = options[name] ? options[name](v, isOver(v, today)) : null;
      return content && !(Array.isArray(content) && !content.some(Boolean)) ? node("div", { className: name === "mainAction" ? "pt-action" : "pt-quiet" }, content) : null;
    }

    function page(v, today) {
      const live = v.status === "running" || v.status === "waiting", count = countWords(v), reason = text(v.stopReason);
      return node("article", { className: "pt-page" }, [
        node("h2", { className: "prog-name" }, v.title),
        statusLine(v, today),
        count ? node("div", { className: "pt-count" }, count) : null,
        updateBox(v),
        slot("mainAction", v, today),
        grid(v, today),
        extraRows(v),
        live ? node("div", { className: "mrows pt-settings" }, [startRow(v), orderRow(v)]) : null,
        !live && reason ? node("p", { className: "page-copy" }, "Reason: " + reason) : null,
        slot("endActions", v, today),
        options.onRemove && can("canRemove", v.key) ? node("div", { className: "pt-quiet" },
          button(live ? "Remove programme" : "Remove from list", "quietaction", () => options.onRemove(v.key), v.title)) : null
      ]);
    }

    function listRow(tab, v, today) {
      const count = countWords(v);
      return spots[v.key] = node("button", { className: "mrow", onclick: () => move({ tab, key: v.key }, "back") }, [
        node("span", { className: "grow" }, [
          node("span", { className: "pt-label" }, v.title),
          statusLine(v, today),
          count ? node("span", { className: "pt-small" }, count) : null,
          tab === "next" && v.update ? node("span", { className: "pt-small pt-now" }, "Your coach updated this") : null
        ]),
        node("span", { className: "mrow-c", attrs: { "aria-hidden": "true" } }, "›")
      ]);
    }
    function list(tab, items, today) {
      let newer = null;
      const out = [];
      items.forEach(v => {
        if (tab === "past" && v.status !== "never-started" && v.startDate) {
          const gap = newer ? gapWords(newer, v) : "";
          if (gap) out.push(node("p", { className: "pt-gap" }, gap));
          newer = v;
        }
        out.push(listRow(tab, v, today), tab === "past" ? slot("rowAction", v, today) : null);
      });
      return node("div", { className: "mrows" }, out);
    }

    function empty(...lines) {
      return node("div", { className: "pt-empty" }, lines.map(line => node("p", {}, line)));
    }
    function addLink() {
      return options.onAdd ? node("div", { className: "pt-quiet" },
        button("Add a programme", "quietaction", () => options.onAdd())) : null;
    }

    function body(view, today) {
      const { tab, key } = place;
      if (tab === "now") {
        const note = options.nowNote ? options.nowNote() : null;
        if (view.now) return [page(view.now, today), note];
        return [empty("Nothing running."), view.next.length
          ? button("See what’s next", "primary pt-wide", () => move({ tab: "next" }, "next")) : addLink(), note];
      }
      const items = view[tab], open = items.find(v => v.key === key);
      if (open) {
        return [
          spots.back = button(tab === "past" ? "‹ All past" : "‹ All waiting", "quietaction pt-back",
            () => move({ tab }, open.key)),
          page(open, today)
        ];
      }
      if (tab === "past") return [items.length ? list(tab, items, today) : empty("Finished programmes will appear here.")];
      return [
        !items.length ? empty("Nothing waiting.", "Your coach will send your next programme.")
          : items.length === 1 ? page(items[0], today) : list(tab, items, today),
        addLink()
      ];
    }

    function render(host, view, today) {
      if (!host) return;
      const safe = { now: view && view.now || null, next: view && view.next || [], past: view && view.past || [] };
      drawn = [host, view, today];
      spots = {};
      // A programme that was removed, started or finished is no longer on the tab it was open in.
      if (place.key && (place.tab === "now" || !safe[place.tab].some(v => v.key === place.key) ||
        (place.tab === "next" && safe.next.length === 1))) place = { tab: place.tab, key: "" };
      host.innerHTML = "";
      host.append(node("div", { className: "pt" }, [tabs(safe), ...body(safe, today)]));
    }

    return {
      init(next) { options = { ...options, ...(next || {}) }; },
      render,
      isOver,
      // Where the athlete is, and where the next render puts them.
      place: () => ({ ...place }),
      show(tab, key) {
        place = { tab: TABS.some(([name]) => name === tab) ? tab : "now", key: text(key) };
      },
      // The back button: true if it closed an open programme.
      back() {
        if (!place.key) return false;
        move({ tab: place.tab }, place.key);
        return true;
      }
    };
  }

  return { createProgrammeUI };
});
