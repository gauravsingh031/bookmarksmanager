const $ = (id) => document.getElementById(id);
let all = [];
let sortKey = "lastUsed";
let sortDir = 1; // 1 = asc, -1 = desc
const selected = new Set();

// Walk the bookmark tree, collecting leaf bookmarks with their folder path.
function flatten(nodes, path = [], out = []) {
  for (const n of nodes) {
    if (n.url) {
      out.push({
        id: n.id,
        title: n.title || n.url,
        url: n.url,
        folder: path.join(" / "),
        dateAdded: n.dateAdded || 0,
        lastUsed: null,
      });
    } else if (n.children) {
      flatten(n.children, n.title ? [...path, n.title] : path, out);
    }
  }
  return out;
}

// Chrome has no "last opened" field for bookmarks; the most recent history visit
// of the bookmarked URL is the closest equivalent.
async function lastVisit(url) {
  try {
    const visits = await chrome.history.getVisits({ url });
    return visits.reduce((m, v) => Math.max(m, v.visitTime), 0) || null;
  } catch {
    return null;
  }
}

async function load() {
  const tree = await chrome.bookmarks.getTree();
  all = flatten(tree);
  await Promise.all(all.map(async (b) => { b.lastUsed = await lastVisit(b.url); }));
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
  const list = all.filter((b) =>
    !q || [b.title, b.url, b.folder].some((s) => s.toLowerCase().includes(q)));
  list.sort((a, b) => {
    let x = a[sortKey], y = b[sortKey];
    if (typeof x === "string") { x = x.toLowerCase(); y = y.toLowerCase(); }
    // Never-used (null) always sorts as oldest.
    x ??= 0; y ??= 0;
    return (x > y ? 1 : x < y ? -1 : 0) * sortDir;
  });
  return list;
}

function render() {
  const list = visible();
  const rows = $("rows");
  rows.textContent = "";
  for (const b of list) {
    const tr = document.createElement("tr");

    const cbTd = document.createElement("td");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = selected.has(b.id);
    cb.onchange = () => { cb.checked ? selected.add(b.id) : selected.delete(b.id); updateBulk(); };
    cbTd.append(cb);

    const titleTd = document.createElement("td");
    titleTd.className = "title";
    titleTd.textContent = b.title;

    const urlTd = document.createElement("td");
    urlTd.className = "url";
    const a = document.createElement("a");
    a.href = b.url; a.target = "_blank"; a.rel = "noopener"; a.textContent = b.url; a.title = b.url;
    urlTd.append(a);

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
      selected.delete(b.id);
      render();
    };
    actTd.append(del);

    tr.append(cbTd, titleTd, urlTd, folderTd, addedTd, usedTd, actTd);
    rows.append(tr);
  }
  $("empty").hidden = list.length > 0;
  const unused = all.filter((b) => !b.lastUsed).length;
  $("summary").textContent =
    `${list.length} of ${all.length} bookmarks shown · ${unused} with no visit in history`;
  $("selectAll").checked = list.length > 0 && list.every((b) => selected.has(b.id));
  updateBulk();
}

function updateBulk() {
  const btn = $("deleteSelected");
  btn.disabled = selected.size === 0;
  btn.textContent = `Delete selected (${selected.size})`;
}

$("search").addEventListener("input", render);

$("selectAll").addEventListener("change", (e) => {
  for (const b of visible()) e.target.checked ? selected.add(b.id) : selected.delete(b.id);
  render();
});

$("deleteSelected").addEventListener("click", async () => {
  if (!confirm(`Remove ${selected.size} selected bookmark(s)?`)) return;
  await Promise.all([...selected].map((id) => chrome.bookmarks.remove(id).catch(() => {})));
  all = all.filter((b) => !selected.has(b.id));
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
["onCreated", "onRemoved", "onChanged", "onMoved"].forEach((ev) =>
  chrome.bookmarks[ev].addListener(() => load()));

load();
