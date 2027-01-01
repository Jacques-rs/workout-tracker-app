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
                grid: [{ week, label, current, days: [{ day, title, date, state }] }] }

     `date` is the day a session is planned for, which is what lets the grid name its columns.
     Every callback is optional, and a control whose callback is missing is not drawn:

       onDay(key, week, day)       a day in any grid
       onUseUpdate(key)            takes the coach's update
       onStartDate(key)            the start date of the running programme
       onRunInOrder(key, on)       with canRunInOrder(key) deciding who has the choice
       onRemove(key)  onAdd()
       onPlace({ tab, key })       the athlete moved: for the back button and the scroll
       mainAction(v)  endActions(v)   nodes for the programme's page: the one action that
                                   matters under its name, and the quiet ones above Remove */

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const TABS = [["now", "Now"], ["next", "Next"], ["past", "Past"]];
  const MARK = { done: "✓", part: "◐" };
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
  function range(from, to) {
    return [shortDate(from), shortDate(to)].filter(Boolean).join(" to ");
  }
  function plural(count, word) {
    return `${count} ${word}${count === 1 ? "" : "s"}`;
  }
  function gridOf(v) {
    return Array.isArray(v.grid) ? v.grid : [];
  }

  function isOver(v, today) {
    if (v.status !== "running") return false;
    const end = dayNumber(v.plannedEnd), now = dayNumber(today);
    return (end != null && now != null && end < now) || (v.planned > 0 && v.done >= v.planned);
  }
  // The line under a programme's name: where it is in time, and whether it is being trained.
  function statusWords(v, today) {
    const weeks = Number(v.weeks) > 0 ? plural(Number(v.weeks), "week") : "";
    let tone = "", lead = "", rest = [];
    if (v.status === "running") {
      const current = gridOf(v).find(row => row.current), end = v.endDate || v.plannedEnd;
      if (isOver(v, today)) {
        tone = "done"; lead = "All weeks done"; rest = [range(v.startDate, end)];
      } else {
        tone = "now"; lead = current ? `Week ${current.week} of ${v.weeks}` : weeks;
        rest = [longDate(end) && `ends ${longDate(end)}`];
      }
    } else if (v.status === "waiting") {
      lead = v.startDate ? `Planned for ${longDate(v.startDate)}` : "No start date yet";
      rest = [weeks];
    } else if (v.status === "never-started") {
      lead = "Never started"; rest = [weeks];
    } else {
      lead = range(v.startDate, v.endDate || v.plannedEnd) || weeks;
      if (v.status === "stopped") rest = [v.stoppedWeek ? `stopped early in week ${v.stoppedWeek}` : "stopped early"];
    }
    return { tone, lead, rest: rest.filter(Boolean) };
  }
  // The one count. A programme nobody trained has nothing to count.
  function countWords(v) {
    if (v.status === "waiting" || v.status === "never-started" || !(v.planned > 0)) return "";
    return `${v.done || 0} of ${plural(v.planned, "session")}`;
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
    const named = !v.inOrder && columns.every(c => c.weekday >= 0);
    if (named) columns.sort((a, b) => a.weekday - b.weekday);
    return columns.map(c => ({ day: c.day, name: named ? WEEKDAYS[c.weekday] : "" }));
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

    function move(next, focus) {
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
      const state = MARK[day.state] ? day.state : "open";
      const words = { done: "Done", part: "Part done",
        open: v.status === "running" || v.status === "waiting" ? "Planned" : "Not done" }[state];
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
      const legend = [["done", "Done"], ["part", "Part done"]].filter(([state]) => states.has(state))
        .map(([state, words]) => node("span", {}, `${MARK[state]} ${words}`));
      return node("div", { className: "pt-grid" }, [heads, ...lines,
        legend.length ? node("div", { className: "pt-legend" }, legend) : null]);
    }

    function startRow(v) {
      const date = longDate(v.startDate) || "Not set";
      const change = v.status === "running" && options.onStartDate;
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
      if (!options.onRunInOrder || (options.canRunInOrder && !options.canRunInOrder(v.key))) return null;
      return node("div", { className: "mrow" }, [
        node("span", { className: "grow" }, [
          node("span", { className: "pt-label" }, "Run in order"),
          node("span", { className: "pt-small" }, "No set days, just the next session")
        ]),
        node("button", { className: "sw", onclick: () => options.onRunInOrder(v.key, !v.inOrder),
          attrs: { role: "switch", "aria-checked": String(!!v.inOrder), "aria-label": `Run in order: ${v.title}` } })
      ]);
    }
    function slot(name, v) {
      const content = options[name] ? options[name](v) : null;
      return content ? node("div", { className: name === "mainAction" ? "pt-action" : "pt-quiet" }, content) : null;
    }

    function page(v, today) {
      const live = v.status === "running" || v.status === "waiting", count = countWords(v), reason = text(v.stopReason);
      return node("article", { className: "pt-page" }, [
        node("h2", { className: "prog-name" }, v.title),
        statusLine(v, today),
        count ? node("div", { className: "pt-count" }, count) : null,
        updateBox(v),
        slot("mainAction", v),
        grid(v, today),
        live ? node("div", { className: "mrows pt-settings" }, [startRow(v), orderRow(v)]) : null,
        !live && reason ? node("p", { className: "page-copy" }, "Reason: " + reason) : null,
        slot("endActions", v),
        options.onRemove ? node("div", { className: "pt-quiet" },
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
        out.push(listRow(tab, v, today));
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
        if (view.now) return [page(view.now, today)];
        return [empty("Nothing running."), view.next.length
          ? button("See what’s next", "primary pt-wide", () => move({ tab: "next" }, "next")) : addLink()];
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
      // Where the athlete is, and how the app puts them somewhere, without a callback.
      place: () => ({ ...place }),
      show(tab, key) {
        place = { tab: TABS.some(([name]) => name === tab) ? tab : "now", key: text(key) };
        if (drawn) render(...drawn);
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

/* ===== STYLES TO MOVE INTO index.html IN STEP B2 (issue 73), THEN DELETE THIS BLOCK =====

  .pt{min-width:0}
  .pt-tabs{margin:0 0 var(--s4)}
  .pt-tabs button{min-height:var(--h-tap);padding:0 var(--s1)}
  .pt-page>h2{margin:0}
  .pt-now{color:var(--accent-ink);font-weight:700}
  .pt-done{color:var(--good);font-weight:700}
  .pt-count{margin-top:2px;font-size:var(--t-sm);font-weight:700}
  .pt-update{margin-top:var(--s4);padding:var(--s3);border-radius:var(--r-sm);
    background:var(--accent-soft);font-size:var(--t-sm)}
  .pt-update p{margin:2px 0 0;overflow-wrap:anywhere}
  .pt-update button{display:block;width:100%;min-height:var(--h-tap);margin-top:var(--s3)}
  .pt-action{display:grid;gap:var(--s2);margin-top:var(--s4)}
  .pt-action button{min-height:var(--h-primary)}
  .pt-wide{width:100%;min-height:var(--h-primary)}
  .pt-grid{display:grid;gap:6px;margin-top:var(--s4)}
  .pt-week{display:grid;grid-template-columns:32px minmax(0,1fr);gap:var(--s1);align-items:center}
  .pt-days{display:grid;grid-template-columns:repeat(var(--pt-cols),minmax(0,1fr));gap:var(--s1)}
  .pt-head{color:var(--muted);font-size:var(--t-xs);text-align:center}
  .pt-weekno{color:var(--muted);font-size:var(--t-sm);font-weight:700}
  .pt-weekno[data-now="true"]{color:var(--accent-ink)}
  .pt-none{grid-column:1/-1;color:var(--muted);font-size:var(--t-sm)}
  .pt-day{min-width:0;min-height:var(--h-tap);padding:0;border:1px solid var(--line);
    background:transparent;font-size:var(--t-base);font-weight:800}
  .pt-day[data-state="done"]{border-color:var(--good-line);background:var(--good-soft);color:var(--good)}
  .pt-day[data-state="part"]{border-color:var(--accent);background:var(--accent-soft);color:var(--accent-ink)}
  .pt-day[data-today="true"]{box-shadow:inset 0 0 0 2px var(--accent)}
  .pt-tabs button:focus-visible,.pt-day:focus-visible,.pt-quiet button:focus-visible,
  .pt-back:focus-visible{box-shadow:var(--ring)}
  .pt-legend{display:flex;flex-wrap:wrap;gap:var(--s1) var(--s4);margin-top:var(--s1);
    color:var(--muted);font-size:var(--t-sm)}
  .pt-settings{margin-top:var(--s5)}
  .pt-label{display:block;font-weight:700;overflow-wrap:anywhere}
  .pt-small{display:block;margin-top:2px;color:var(--muted);font-size:var(--t-sm);font-weight:400}
  .pt-small.pt-now{color:var(--accent-ink);font-weight:700}
  .pt .prog-meta{display:block;font-weight:400}
  .pt-quiet{display:flex;flex-wrap:wrap;gap:0 var(--s4);margin-top:var(--s2)}
  .pt-quiet .quietaction,.pt-back{min-height:var(--h-tap)}
  .pt-gap{margin:0;padding:var(--s2) 2px;border-bottom:1px solid var(--line-soft);
    color:var(--muted);font-size:var(--t-sm);text-align:center}
  .pt-empty{padding:var(--s5) 0;color:var(--muted);text-align:center}
  .pt-empty p{margin:0}

===== END OF STYLES ===== */
