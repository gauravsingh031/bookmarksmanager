const $ = (id) => document.getElementById(id);
let all = [];
let sortKey = "lastUsed";
let sortDir = 1; // 1 = asc, -1 = desc
const selected = new Set();
let overrides = {}; // bookmark id -> category chosen by the user
const NEW_CAT = "__new__", RESET = "__reset__";
let linkStatus = {}; // bookmark id -> result of the last link check
const visitCache = new Map(); // url -> { last, count }; history does not change on bookmark edits
const expanded = new Set(); // category names the user has opened; groups start collapsed

// Website category by domain. First match wins; anything unmatched is "Other".
const CATEGORIES = [
  ["Development", ["github.com", "gitlab.com", "bitbucket.org", "stackoverflow.com", "stackexchange.com", "npmjs.com", "pypi.org", "dev.to", "codepen.io", "jsfiddle.net", "developer.mozilla.org", "learn.microsoft.com", "docs.", "azure.com", "dev.azure.com", "atlassian.net", "atlassian.com", "jira", "localhost", "w3schools.com", "geeksforgeeks.org", "postman.com", "docker.com", "kubernetes.io", "aws.amazon.com", "cloud.google.com", "vercel.com", "netlify.com", "medium.com"]],
  ["Social", ["facebook.com", "instagram.com", "twitter.com", "x.com", "linkedin.com", "reddit.com", "pinterest.com", "tumblr.com", "discord.com", "threads.net", "mastodon", "quora.com"]],
  ["Video & Music", ["youtube.com", "youtu.be", "netflix.com", "twitch.tv", "vimeo.com", "spotify.com", "soundcloud.com", "primevideo.com", "hotstar.com", "disneyplus.com", "hulu.com"]],
  ["Shopping", ["amazon.", "ebay.", "flipkart.com", "etsy.com", "walmart.com", "aliexpress.com", "myntra.com", "target.com", "bestbuy.com", "shopify.com"]],
  ["News & Reading", ["news", "bbc.", "cnn.com", "nytimes.com", "theguardian.com", "reuters.com", "bloomberg.com", "techcrunch.com", "theverge.com", "wired.com", "hackernews", "ycombinator.com", "substack.com", "washingtonpost.com", "timesofindia", "ndtv.com"]],
  ["Reference & Learning", ["wikipedia.org", "coursera.org", "udemy.com", "edx.org", "khanacademy.org", "wolframalpha.com", "britannica.com", "archive.org", "arxiv.org", "scholar.google"]],
  ["Productivity & Work", ["docs.google.com", "drive.google.com", "mail.google.com", "calendar.google.com", "outlook.", "office.com", "microsoft.com", "sharepoint.com", "notion.so", "slack.com", "trello.com", "asana.com", "zoom.us", "teams.microsoft.com", "dropbox.com", "onedrive", "ivanti.com", "figma.com", "canva.com"]],
  ["Finance", ["paypal.com", "bank", "chase.com", "stripe.com", "coinbase.com", "binance.com", "zerodha.com", "moneycontrol.com", "investing.com", "finance.yahoo.com", "tradingview.com"]],
  ["Travel & Maps", ["booking.com", "airbnb.", "expedia.", "tripadvisor.", "maps.google.com", "makemytrip.com", "goibibo.com", "skyscanner.", "uber.com", "irctc.co.in"]],
  ["Search & AI", ["google.com", "bing.com", "duckduckgo.com", "yahoo.com", "claude.ai", "anthropic.com", "openai.com", "chatgpt.com", "perplexity.ai", "gemini.google.com"]],
];

function categorize(url) {
  let u;
  try { u = new URL(url); } catch { return "Other"; }
  if (!/^https?:$/.test(u.protocol)) return "Browser & Local";
  const host = u.hostname.toLowerCase().replace(/^www\./, "");
  // "example.com" matches the domain and subdomains; "amazon." (trailing dot)
  // matches any TLD / subdomain label; a bare word ("news") matches anywhere in the host.
  const matches = (k) =>
    k.endsWith(".") ? (host.startsWith(k) || host.includes("." + k))
    : k.includes(".") ? (host === k || host.endsWith("." + k))
    : host.includes(k);
  for (const [name, keys] of CATEGORIES) {
    if (keys.some(matches)) return name;
  }
  return "Other";
}

// Two bookmarks are duplicates if they point at the same page after ignoring
// www, #fragment, trailing slash, scheme and tracking params.
function dupKey(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    for (const p of [...u.searchParams.keys()]) {
      if (/^(utm_|fbclid$|gclid$)/i.test(p)) u.searchParams.delete(p);
    }
    const path = u.pathname.replace(/\/+$/, "");
    return `${host}${u.port ? ":" + u.port : ""}${path}${u.search}`;
  } catch {
    return url;
  }
}

// Walk the bookmark tree, collecting leaf bookmarks with their folder path.
function flatten(nodes, path = [], out = []) {
  for (const n of nodes) {
    if (n.url) {
      out.push({
        id: n.id,
        title: n.title || n.url,
        url: n.url,
        folder: path.join(" / "),
        autoCategory: categorize(n.url),
        category: categorize(n.url),
        dateAdded: n.dateAdded || 0,
        lastUsed: null,
        visits: 0,
        link: null,
        dupCount: 1,
      });
    } else if (n.children) {
      flatten(n.children, n.title ? [...path, n.title] : path, out);
    }
  }
  return out;
}

function markDuplicates() {
  const counts = new Map();
  for (const b of all) {
    b.key = dupKey(b.url);
    counts.set(b.key, (counts.get(b.key) || 0) + 1);
  }
  for (const b of all) b.dupCount = counts.get(b.key);
}

// Chrome has no "last opened" field for bookmarks; the most recent history visit
// of the bookmarked URL is the closest equivalent.
async function visitInfo(url) {
  if (visitCache.has(url)) return visitCache.get(url);
  let info = { last: null, count: 0 };
  try {
    const visits = await chrome.history.getVisits({ url });
    info = { last: visits.reduce((m, v) => Math.max(m, v.visitTime), 0) || null, count: visits.length };
  } catch {}
  visitCache.set(url, info);
  return info;
}

let loadSeq = 0;
async function load() {
  const seq = ++loadSeq;
  const tree = await chrome.bookmarks.getTree();
  const items = flatten(tree);
  const store = await chrome.storage.local.get(["overrides", "linkStatus"]);
  overrides = store.overrides || {};
  linkStatus = store.linkStatus || {};
  for (const b of items) {
    if (overrides[b.id]) b.category = overrides[b.id];
    const ls = linkStatus[b.id];
    if (ls && ls.url === b.url) b.link = ls;
  }
  await Promise.all(items.map(async (b) => {
    const v = await visitInfo(b.url);
    b.lastUsed = v.last;
    b.visits = v.count;
  }));
  if (seq !== loadSeq) return; // a newer load superseded this one
  all = items;
  markDuplicates();
  selected.clear();
  render();
}

const fmt = (ts) => ts ? new Date(ts).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : null;

function relative(ts) {
  const days = Math.floor((Date.now() - ts) / 86400000);
  if (days < 1) return "today";
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  if (days < 365) return `${Math.floor(days / 30)} mo ago`;
  return `${Math.floor(days / 365)} yr ago`;
}

function visible() {
  const q = $("search").value.trim().toLowerCase();
  const dupOnly = $("dupOnly").checked;
  const list = all.filter((b) =>
    (!dupOnly || b.dupCount > 1) &&
    (!q || [b.title, b.url, b.folder, b.category].some((s) => s.toLowerCase().includes(q))));
  list.sort((a, b) => {
    let x = a[sortKey], y = b[sortKey];
    if (typeof x === "string") { x = x.toLowerCase(); y = y.toLowerCase(); }
    // Never-used (null) always sorts as oldest.
    x ??= 0; y ??= 0;
    const c = (x > y ? 1 : x < y ? -1 : 0) * sortDir;
    // Keep duplicates of the same page next to each other on ties.
    return c || (a.key > b.key ? 1 : a.key < b.key ? -1 : 0);
  });
  return list;
}

function allCategories() {
  const set = new Set([...CATEGORIES.map((c) => c[0]), "Browser & Local", "Other"]);
  for (const b of all) set.add(b.category);
  return [...set].sort((a, b) => (a === "Other") - (b === "Other") || a.localeCompare(b));
}

// Fill a <select> with every category plus "new" / "reset" actions.
function fillCategorySelect(sel, current, placeholder) {
  sel.textContent = "";
  if (placeholder) sel.append(new Option(placeholder, ""));
  for (const c of allCategories()) {
    const o = new Option(c, c);
    if (c === current) o.selected = true;
    sel.append(o);
  }
  sel.append(new Option("＋ New category…", NEW_CAT));
  sel.append(new Option("↺ Reset to automatic", RESET));
}

// Move bookmarks to a category (or back to automatic) and persist the choice.
async function moveTo(items, choice) {
  let cat = choice;
  if (choice === NEW_CAT) {
    cat = (prompt("New category name:") || "").trim();
    if (!cat) return render();
  }
  for (const b of items) {
    if (choice === RESET || cat === b.autoCategory) {
      delete overrides[b.id];
      b.category = b.autoCategory;
    } else {
      overrides[b.id] = cat;
      b.category = cat;
    }
  }
  await chrome.storage.local.set({ overrides });
  if (cat && choice !== RESET) expanded.add(cat);
  render();
}

function buildRow(b) {
  const tr = document.createElement("tr");
  if (b.dupCount > 1) tr.classList.add("dup");

  const cbTd = document.createElement("td");
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.checked = selected.has(b.id);
  cb.onchange = () => { cb.checked ? selected.add(b.id) : selected.delete(b.id); updateBulk(); };
  cbTd.append(cb);

  const titleTd = document.createElement("td");
  titleTd.className = "title";
  titleTd.textContent = b.title;
  if (b.dupCount > 1) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = `Duplicate ×${b.dupCount}`;
    titleTd.append(badge);
  }
  if (b.link && b.link.s !== "ok") {
    const lb = document.createElement("span");
    lb.className = `badge ${b.link.s}`;
    lb.textContent = { broken: `Broken (${b.link.code})`, redirect: "Redirects", unreachable: "Unreachable" }[b.link.s] || b.link.s;
    if (b.link.to) lb.title = `Now redirects to ${b.link.to}`;
    titleTd.append(lb);
  }

  const urlTd = document.createElement("td");
  urlTd.className = "url";
  const a = document.createElement("a");
  a.href = b.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = b.url; a.title = b.url;
  urlTd.append(a);

  const catTd = document.createElement("td");
  const catSel = document.createElement("select");
  catSel.title = overrides[b.id] ? "Moved manually" : "Automatic category";
  fillCategorySelect(catSel, b.category);
  if (overrides[b.id]) catSel.classList.add("manual");
  catSel.onchange = () => moveTo([b], catSel.value);
  catTd.append(catSel);

  const folderTd = document.createElement("td");
  folderTd.textContent = b.folder;

  const addedTd = document.createElement("td");
  addedTd.className = "date";
  addedTd.textContent = fmt(b.dateAdded) || "—";

  const usedTd = document.createElement("td");
  usedTd.className = "date";
  if (b.lastUsed) {
    usedTd.textContent = `${fmt(b.lastUsed)} (${relative(b.lastUsed)})`;
  } else {
    usedTd.textContent = "No visit in history";
    usedTd.classList.add("never");
  }

  const actTd = document.createElement("td");
  const del = document.createElement("button");
  del.className = "danger";
  del.textContent = "Remove";
  del.onclick = async () => {
    if (!confirm(`Remove bookmark "${b.title}"?`)) return;
    await chrome.bookmarks.remove(b.id);
    all = all.filter((x) => x.id !== b.id);
    markDuplicates();
    selected.delete(b.id);
    render();
  };
  actTd.append(del);

  tr.append(cbTd, titleTd, urlTd, catTd, folderTd, addedTd, usedTd, actTd);
  return tr;
}

function groupHeader(name, items, open) {
  const tr = document.createElement("tr");
  tr.className = "group";
  tr.onclick = () => {
    expanded.has(name) ? expanded.delete(name) : expanded.add(name);
    render();
  };
  const td = document.createElement("td");
  td.colSpan = 8;
  const dups = items.filter((b) => b.dupCount > 1).length;
  td.textContent = `${open ? "▼" : "▶"} ${name} (${items.length})` + (dups ? ` · ${dups} duplicate${dups > 1 ? "s" : ""}` : "");
  tr.append(td);
  return tr;
}

function render() {
  const list = visible();
  const rows = $("rows");
  rows.textContent = "";

  if ($("groupBy").checked) {
    const groups = new Map();
    for (const b of list) {
      if (!groups.has(b.category)) groups.set(b.category, []);
      groups.get(b.category).push(b);
    }
    const names = [...groups.keys()].sort((a, b) =>
      (a === "Other") - (b === "Other") || a.localeCompare(b));
    // While searching, open every matching group so results are visible.
    const searching = $("search").value.trim() !== "";
    for (const name of names) {
      const open = searching || expanded.has(name);
      rows.append(groupHeader(name, groups.get(name), open));
      if (open) for (const b of groups.get(name)) rows.append(buildRow(b));
    }
  } else {
    for (const b of list) rows.append(buildRow(b));
  }

  $("empty").hidden = list.length > 0;
  const unused = all.filter((b) => !b.lastUsed).length;
  const dupBookmarks = all.filter((b) => b.dupCount > 1).length;
  $("summary").textContent =
    `${list.length} of ${all.length} bookmarks shown · ${dupBookmarks} duplicates · ${unused} with no visit in history`;
  $("selectAll").checked = list.length > 0 && list.every((b) => selected.has(b.id));
  updateBulk();
  if (typeof renderExtra === "function") renderExtra();
}

function updateBulk() {
  const btn = $("deleteSelected");
  btn.disabled = selected.size === 0;
  btn.textContent = `Delete selected (${selected.size})`;
  const mv = $("moveSelected");
  mv.disabled = selected.size === 0;
  fillCategorySelect(mv, null, `Move selected (${selected.size}) to…`);
}

$("moveSelected").addEventListener("change", (e) => {
  const v = e.target.value;
  if (v && selected.size) moveTo(all.filter((b) => selected.has(b.id)), v);
  else render();
});

$("search").addEventListener("input", render);
$("groupBy").addEventListener("change", render);
$("dupOnly").addEventListener("change", render);

$("selectAll").addEventListener("change", (e) => {
  for (const b of visible()) e.target.checked ? selected.add(b.id) : selected.delete(b.id);
  render();
});

$("deleteSelected").addEventListener("click", async () => {
  if (!confirm(`Remove ${selected.size} selected bookmark(s)?`)) return;
  await Promise.all([...selected].map((id) => chrome.bookmarks.remove(id).catch(() => {})));
  all = all.filter((b) => !selected.has(b.id));
  markDuplicates();
  selected.clear();
  render();
});

document.querySelectorAll("th[data-sort]").forEach((th) => {
  th.addEventListener("click", () => {
    const k = th.dataset.sort;
    sortDir = sortKey === k ? -sortDir : 1;
    sortKey = k;
    render();
  });
});

// Keep in sync if bookmarks change elsewhere.
// Debounced: a bulk delete fires one event per bookmark.
let reloadTimer;
["onCreated", "onRemoved", "onChanged", "onMoved"].forEach((ev) =>
  chrome.bookmarks[ev].addListener(() => {
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(load, 300);
  }));

load();
