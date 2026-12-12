// Tabs, link checker, cleanup suggestions and stats.
// Shares globals (all, render, fmt, relative, dupKey, markDuplicates, linkStatus, ...) with dashboard.js.

function h(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}

// ---------- tabs ----------
function switchTab(name) {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  for (const v of ["bookmarks", "cleanup", "stats"]) $(`view-${v}`).hidden = v !== name;
  renderExtra();
}
document.querySelectorAll("#tabs button").forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
$("staleMonths").addEventListener("input", () => renderExtra());
$("keepStrategy").addEventListener("change", () => renderExtra());

// ---------- link checker ----------
const CHECK_TIMEOUT_MS = 10000;
const CHECK_CONCURRENCY = 8;
let checking = false;
let cancelChecks = false;

async function checkLink(b) {
  const attempt = async (method) => {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), CHECK_TIMEOUT_MS);
    try {
      return await fetch(b.url, { method, redirect: "follow", signal: ctl.signal, cache: "no-store", credentials: "omit" });
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    let r = await attempt("HEAD");
    // Plenty of servers reject HEAD; confirm with GET before calling a link dead.
    if (r.status >= 400) r = await attempt("GET");
    r.body?.cancel().catch(() => {});
    // 401/403/429 etc. mean the page exists but is gated, so they count as alive.
    let s = "ok";
    if (r.status === 404 || r.status === 410 || r.status >= 500) s = "broken";
    else if (r.redirected && dupKey(r.url) !== dupKey(b.url)) s = "redirect";
    return { url: b.url, s, code: r.status, to: r.redirected ? r.url : null, checked: Date.now() };
  } catch {
    return { url: b.url, s: "unreachable", code: 0, to: null, checked: Date.now() };
  }
}

async function toggleLinkCheck() {
  const btn = $("checkLinks");
  if (checking) {
    cancelChecks = true;
    btn.textContent = "Stopping…";
    return;
  }
  const targets = all.filter((b) => /^https?:/i.test(b.url));
  if (!targets.length) return;
  checking = true;
  cancelChecks = false;
  let done = 0, next = 0;
  const progress = () => (btn.textContent = `Checking ${done}/${targets.length} · Cancel`);
  progress();
  const worker = async () => {
    while (!cancelChecks && next < targets.length) {
      const b = targets[next++];
      linkStatus[b.id] = await checkLink(b);
      done++;
      progress();
    }
  };
  await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
  checking = false;
  btn.textContent = "Check links";
  await chrome.storage.local.set({ linkStatus });
  for (const b of all) {
    const ls = linkStatus[b.id];
    b.link = ls && ls.url === b.url ? ls : null;
  }
  render();
}
$("checkLinks").addEventListener("click", toggleLinkCheck);

// ---------- shared removal ----------
async function removeBookmarks(ids) {
  const gone = new Set(ids);
  await Promise.all(ids.map((id) => chrome.bookmarks.remove(id).catch(() => {})));
  all = all.filter((b) => !gone.has(b.id));
  for (const id of gone) selected.delete(id);
  markDuplicates();
  render();
}

// ---------- cleanup ----------
const cleanSel = {};   // card id -> Set of ticked bookmark ids
const cleanSeen = {};  // card id -> ids already offered (so defaults apply only once)
const openCards = new Set(["dups", "dead"]);

const monthsAgo = (n) => { const d = new Date(); d.setMonth(d.getMonth() - n); return d.getTime(); };

function pickKeeper(group, strategy) {
  const cmp = {
    oldest: (a, b) => a.dateAdded - b.dateAdded,
    newest: (a, b) => b.dateAdded - a.dateAdded,
    used: (a, b) => (b.lastUsed || 0) - (a.lastUsed || 0),
    visited: (a, b) => b.visits - a.visits,
  }[strategy];
  return [...group].sort((a, b) => cmp(a, b) || a.dateAdded - b.dateAdded)[0];
}

function cardShell(id, title, count) {
  const det = h("details", "card");
  det.open = openCards.has(id);
  det.ontoggle = () => (det.open ? openCards.add(id) : openCards.delete(id));
  const sum = h("summary", "card-head");
  sum.append(h("strong", null, title), h("span", "count", String(count)));
  det.append(sum);
  return det;
}

function itemRow(b, reason, cls) {
  const row = h("label", `item ${cls || ""}`);
  const t = h("span", "t", b.title);
  t.title = b.title;
  const u = h("span", "u", b.url);
  u.title = b.url;
  return { row, parts: [t, u, h("span", "r", reason)] };
}

function dupCard() {
  const strategy = $("keepStrategy").value;
  const groups = new Map();
  for (const b of all) if (b.dupCount > 1) {
    if (!groups.has(b.key)) groups.set(b.key, []);
    groups.get(b.key).push(b);
  }
  const plan = [...groups.values()].map((g) => {
    const keep = pickKeeper(g, strategy);
    return { keep, drop: g.filter((x) => x !== keep) };
  });
  const toRemove = plan.flatMap((p) => p.drop.map((b) => b.id));

  const det = cardShell("dups", "Duplicates", `${plan.length} groups · ${toRemove.length} extra copies`);
  det.append(h("p", "desc", "Each group points at the same page. Resolving keeps one copy (chosen above) and removes the rest."));
  if (!plan.length) { det.append(h("p", "none", "No duplicates found.")); return det; }

  const actions = h("div", "card-actions");
  const btn = h("button", "danger", `Resolve all (remove ${toRemove.length})`);
  btn.onclick = async () => {
    if (confirm(`Keep one bookmark per group and remove ${toRemove.length} duplicate(s)?`)) await removeBookmarks(toRemove);
  };
  actions.append(btn);
  det.append(actions);

  const list = h("div", "items");
  for (const { keep, drop } of plan) {
    const g = h("div", "dupgroup");
    for (const [b, role] of [[keep, "keep"], ...drop.map((d) => [d, "drop"])]) {
      const used = b.lastUsed ? `used ${relative(b.lastUsed)}` : "never used";
      const { row, parts } = itemRow(b, `${role === "keep" ? "Keep" : "Remove"} · ${used} · ${b.visits} visits`, role);
      row.prepend(h("span"));
      row.append(...parts);
      g.append(row);
    }
    list.append(g);
  }
  det.append(list);
  return det;
}

// A card with per-item checkboxes and a "Remove selected" button.
function listCard({ id, title, desc, items, isDefault, empty }) {
  const sel = (cleanSel[id] ||= new Set());
  const seen = (cleanSeen[id] ||= new Set());
  const present = new Set(items.map((x) => x.b.id));
  for (const k of [...sel]) if (!present.has(k)) sel.delete(k);
  for (const { b } of items) if (!seen.has(b.id)) { seen.add(b.id); if (isDefault(b)) sel.add(b.id); }

  const det = cardShell(id, title, items.length);
  det.append(h("p", "desc", desc));
  if (!items.length) { det.append(h("p", "none", empty)); return det; }

  const boxes = [];
  const rm = h("button", "danger");
  const upd = () => { rm.textContent = `Remove selected (${sel.size})`; rm.disabled = sel.size === 0; };
  const all_ = h("button", null, "Select all");
  all_.onclick = () => { items.forEach((x) => sel.add(x.b.id)); boxes.forEach((c) => (c.checked = true)); upd(); };
  const none = h("button", null, "Select none");
  none.onclick = () => { sel.clear(); boxes.forEach((c) => (c.checked = false)); upd(); };
  rm.onclick = async () => {
    if (confirm(`Remove ${sel.size} bookmark(s)?`)) await removeBookmarks([...sel]);
  };
  const actions = h("div", "card-actions");
  actions.append(all_, none, rm);
  det.append(actions);
  upd();

  const list = h("div", "items");
  for (const { b, reason } of items) {
    const { row, parts } = itemRow(b, reason);
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = sel.has(b.id);
    cb.onchange = () => { cb.checked ? sel.add(b.id) : sel.delete(b.id); upd(); };
    boxes.push(cb);
    row.append(cb, ...parts);
    list.append(row);
  }
  det.append(list);
  return det;
}

function renderCleanup() {
  const root = $("cleanupCards");
  root.textContent = "";
  const months = Math.max(1, Number($("staleMonths").value) || 12);
  const cutoff = monthsAgo(months);

  root.append(dupCard());

  const checked = all.filter((b) => b.link).length;
  root.append(listCard({
    id: "dead",
    title: "Dead links",
    desc: checked
      ? `Based on the last link check (${checked} of ${all.length} bookmarks checked). Broken links (404/410/5xx) are pre-selected; unreachable ones may only be offline, so review them first.`
      : "No link check yet. Click “Check links” at the top to find dead bookmarks.",
    items: all.filter((b) => b.link && (b.link.s === "broken" || b.link.s === "unreachable"))
      .map((b) => ({ b, reason: b.link.s === "broken" ? `Broken (HTTP ${b.link.code})` : "Unreachable / timed out" })),
    isDefault: (b) => b.link.s === "broken",
    empty: checked ? "No dead links found." : "Nothing to show yet.",
  }));

  root.append(listCard({
    id: "never",
    title: "Never visited",
    desc: "No visit in your browser history. History may have been cleared or expired, so nothing is pre-selected.",
    items: all.filter((b) => !b.lastUsed).map((b) => ({ b, reason: `Added ${fmt(b.dateAdded) || "unknown"}` })),
    isDefault: () => false,
    empty: "Every bookmark has a recorded visit.",
  }));

  root.append(listCard({
    id: "stale",
    title: `Not used in ${months}+ months`,
    desc: "Visited before, but not recently. Nothing is pre-selected.",
    items: all.filter((b) => b.lastUsed && b.lastUsed < cutoff)
      .sort((a, b) => a.lastUsed - b.lastUsed)
      .map((b) => ({ b, reason: `Last used ${relative(b.lastUsed)}` })),
    isDefault: () => false,
    empty: "No stale bookmarks.",
  }));
}

// ---------- stats ----------
function barList(rows, { sub = false } = {}) {
  const wrap = h("div");
  const max = Math.max(1, ...rows.map((r) => r.value));
  for (const r of rows) {
    const row = h("div", `bar-row${sub ? " sub" : ""}`);
    const lab = h("span", "lab", r.label);
    lab.title = r.label;
    row.append(lab);
    if (sub) {
      row.append(h("span", "val", r.text));
    } else {
      const track = h("span", "track");
      const fill = h("span", "fill");
      fill.style.width = `${(r.value / max) * 100}%`;
      track.append(fill);
      row.append(track, h("span", "val", r.text ?? String(r.value)));
    }
    wrap.append(row);
  }
  if (!rows.length) wrap.append(h("p", "none", "Nothing to show yet."));
  return wrap;
}

function panel(title, body) {
  const p = h("div", "panel");
  p.append(h("h3", null, title), body);
  return p;
}

function renderStats() {
  const root = $("statsRoot");
  root.textContent = "";
  const extra = all.filter((b) => b.dupCount > 1).length - new Set(all.filter((b) => b.dupCount > 1).map((b) => b.key)).size;
  const tiles = h("div", "tiles");
  for (const [n, l] of [
    [all.length, "Bookmarks"],
    [new Set(all.map((b) => b.category)).size, "Categories"],
    [extra, "Extra duplicate copies"],
    [all.filter((b) => b.link && b.link.s === "broken").length, "Broken links"],
    [all.filter((b) => !b.lastUsed).length, "Never visited"],
  ]) {
    const t = h("div", "tile");
    t.append(h("div", "n", String(n)), h("div", "l", l));
    tiles.append(t);
  }

  const top = [...all].filter((b) => b.visits > 0).sort((a, b) => b.visits - a.visits).slice(0, 10)
    .map((b) => ({ label: b.title, value: b.visits, text: `${b.visits}×` }));

  const counts = new Map();
  for (const b of all) counts.set(b.category, (counts.get(b.category) || 0) + 1);
  const cats = [...counts].sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));

  const forgotten = [...all]
    .sort((a, b) => (a.lastUsed ? 1 : 0) - (b.lastUsed ? 1 : 0) || (a.lastUsed || a.dateAdded) - (b.lastUsed || b.dateAdded))
    .slice(0, 10)
    .map((b) => ({ label: b.title, value: 0, text: b.lastUsed ? `${fmt(b.lastUsed)} (${relative(b.lastUsed)})` : "Never visited" }));

  const panels = h("div", "panels");
  panels.append(
    panel("Most visited", barList(top)),
    panel("Bookmarks by category", barList(cats)),
    panel("Forgotten bookmarks", barList(forgotten, { sub: true })),
  );
  root.append(tiles, panels);
}

function renderExtra() {
  if (!$("view-cleanup").hidden) renderCleanup();
  if (!$("view-stats").hidden) renderStats();
}
