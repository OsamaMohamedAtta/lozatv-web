const $ = (s) => document.querySelector(s);
const $$ = (s) => document.querySelectorAll(s);

let playlists = [];
let editingId = null;
let playlistsLocked = false;
// Passwords of protected playlists unlocked in this visit (kept in memory
// only, never stored), keyed by playlist id.
const unlocked = new Map();
let pendingUnlock = null;

document.addEventListener("DOMContentLoaded", async () => {
  if (!$("#loginView")) return;
  const token = localStorage.getItem("lozatv_token");
  if (token) {
    try { await loadDashboard(); } catch (_) { logout(false); }
  } else showLogin();

  $("#loginForm")?.addEventListener("submit", login);
  $("#playlistForm")?.addEventListener("submit", savePlaylist);
  $("#unlockForm")?.addEventListener("submit", submitUnlock);
  $("#openAdd")?.addEventListener("click", () => openModal());
  $("#emptyAdd")?.addEventListener("click", () => openModal());
  $("#logoutBtn")?.addEventListener("click", () => logout(true));
  document.addEventListener("click", e => {
    const close = e.target.closest("[data-close='modal']");
    if (close) closeModal();
    if (e.target.closest("[data-close='unlock']")) closeUnlock();
    const edit = e.target.closest("[data-edit]");
    if (edit) withUnlock(edit.dataset.edit, editPlaylist);
    const del = e.target.closest("[data-delete]");
    if (del) withUnlock(del.dataset.delete, deletePlaylist);
    const reveal = e.target.closest("[data-reveal]");
    if (reveal) withUnlock(reveal.dataset.reveal, renderPlaylists);
  });
});

function showLogin() {
  $("#loginView").classList.remove("hidden");
  $("#appView").classList.add("hidden");
  $("#logoutBtn").classList.add("hidden");
}

const macInput = document.getElementById("macAddress");

if (macInput) {
  macInput.addEventListener("input", function (e) {
    let value = e.target.value;

    // Remove everything except hexadecimal characters
    value = value.replace(/[^a-zA-Z0-9]/g, "");

    // Maximum 20 characters
    value = value.substring(0, 20);

    // Add : after every 2 characters
    value = value.match(/.{1,2}/g)?.join(":") || "";

    e.target.value = value;
  });
}

async function login(e) {
  e.preventDefault();
  const error = $("#loginError");
  error.textContent = "";
  const button = e.submitter;
  button.disabled = true; button.innerHTML = "Connecting…";
  try {
    const data = await apiRequest("/user/login", {
      method: "POST",
      body: JSON.stringify({
        macAddress: $("#macAddress").value.trim().toLowerCase(),
        deviceKey: $("#deviceKey").value.trim()
      })
    });
    localStorage.setItem("lozatv_token", data.token);
    await loadDashboard();
  } catch (err) {
    error.textContent = err.message === "User not found" ? "Invalid MAC address or device key." : err.message;
  } finally {
    button.disabled = false; button.innerHTML = "Login to Dashboard <span>→</span>";
  }
}

async function loadDashboard() {
  const [infoResult, listResult] = await Promise.allSettled([
    apiRequest("/user/userInfo"),
    apiRequest("/playList/get")
  ]);
  let info;
  if (infoResult.status === "fulfilled") info = infoResult.value;
  else if (infoResult.reason.status === 403) {
    // Trial or subscription ended: the backend blocks /user/userInfo, but the
    // account can still sign in to see its status and renew.
    info = (await apiRequest("/payment/subscription")).subscription;
  } else throw infoResult.reason;
  if (listResult.status === "rejected" && listResult.reason.status !== 403) throw listResult.reason;
  playlistsLocked = listResult.status === "rejected";
  playlists = playlistsLocked ? [] : listResult.value.allPlaylists || [];
  $("#loginView").classList.add("hidden");
  $("#appView").classList.remove("hidden");
  $("#logoutBtn").classList.remove("hidden");
  renderUser(info);
  renderPlaylists();
  if (typeof loadSubscription === "function") loadSubscription(info);
}

function renderUser(info, sub = subscriptionFromUserInfo(info)) {
  const status = sub.active
    ? `<span class="status active">● Active</span>`
    : sub.isTrialActive
      ? `<span class="status active">● Trial</span>`
      : `<span class="status inactive">● ${sub.isSubscribed || sub.expired ? "Expired" : "Not subscribed"}</span>`;
  const validUntil = sub.active ? (sub.isLifetime ? "Lifetime" : sub.endDate ? formatDate(sub.endDate) : "—") : null;
  $("#userInfo").innerHTML = `
    <div><small>PLAYER MAC ADDRESS</small><strong>${escapeHtml(info.macAddress || "—")}</strong></div>
    <div><small>SUBSCRIPTION</small>${status}</div>
    ${validUntil ? `<div><small>VALID UNTIL</small><strong>${escapeHtml(validUntil)}</strong></div>` : ""}
  `;
}

// Lifetime subscriptions are stored with an end date ~100 years ahead.
function isLifetimeDate(v) {
  if (!v) return false;
  const limit = new Date(); limit.setFullYear(limit.getFullYear() + 50);
  return new Date(v) > limit;
}

function subscriptionFromUserInfo(info) {
  if (typeof info.active === "boolean") return info; // already a backend summary (/payment/subscription)
  const end = info.endDate ? new Date(info.endDate) : null;
  const active = Boolean(info.isSubscribed) && (!end || isNaN(end) || end > new Date());
  const isLifetime = active && isLifetimeDate(info.endDate);
  return { active, isLifetime, plan: isLifetime ? "lifetime" : null, startDate: info.startDate || null, endDate: isLifetime ? null : info.endDate || null, isTrialActive: Boolean(info.isTrialActive), isSubscribed: Boolean(info.isSubscribed) };
}

function renderPlaylists() {
  const grid = $("#playlistGrid");
  $("#playlistsLocked").classList.toggle("hidden", !playlistsLocked);
  $("#openAdd").classList.toggle("hidden", playlistsLocked);
  $("#emptyState").classList.toggle("hidden", playlists.length !== 0 || playlistsLocked);
  grid.classList.toggle("hidden", playlists.length === 0);
  grid.innerHTML = playlists.map((p, i) => {
    const hidden = p.isProtected && !unlocked.has(p._id);
    const url = hidden
      ? `<button type="button" class="playlist-url playlist-url-hidden" data-reveal="${escapeHtml(p._id)}">🔒 URL hidden — enter password to view</button>`
      : `<div class="playlist-url">${escapeHtml(p.url || "")}</div>`;
    return `
    <article class="playlist-card">
      <div class="playlist-head"><div class="playlist-number">${String(i + 1).padStart(2, "0")}</div><div class="playlist-actions">
        <button title="Edit" data-edit="${p._id}">✎</button><button title="Delete" data-delete="${p._id}">⌫</button>
      </div></div>
      <h3>${escapeHtml(p.name || "Untitled playlist")}</h3>
      ${url}
      <div class="playlist-meta"><span>${p.isProtected ? "🔒 Password protected" : "🔓 No password"}</span><span class="${p.isActive ? "active-text" : ""}">${p.isActive ? "● Active" : "○ Inactive"}</span></div>
    </article>
  `;
  }).join("");
}

function openModal(p = null) {
  editingId = p?._id || null;
  $("#modalEyebrow").textContent = p ? "EDIT PLAYLIST" : "NEW PLAYLIST";
  $("#modalTitle").textContent = p ? "Edit playlist" : "Add playlist";
  $("#playlistId").value = p?._id || "";
  $("#playlistName").value = p?.name || "";
  $("#playlistUrl").value = p?.url || "";
  // Keep the password of an unlocked protected playlist, so saving does not
  // remove its protection; the user can still change or clear it.
  $("#playlistPassword").value = (p && unlocked.get(p._id)) || "";
  $("#playlistMessage").textContent = "";
  $("#modal").classList.remove("hidden");
  setTimeout(() => $("#playlistName").focus(), 50);
}

function editPlaylist(id) {
  const p = playlists.find(x => x._id === id);
  if (p) openModal(p);
}

function closeModal() { $("#modal").classList.add("hidden"); }

async function savePlaylist(e) {
  e.preventDefault();
  const btn = $("#savePlaylist"), msg = $("#playlistMessage");
  btn.disabled = true; btn.textContent = "Saving…"; msg.textContent = "";
  const payload = {
    name: $("#playlistName").value.trim(),
    url: $("#playlistUrl").value.trim(),
    password: $("#playlistPassword").value
  };
  try {
    const data = await apiRequest(editingId ? `/playList/update/${editingId}` : "/playList/add", {
      method: editingId ? "PUT" : "POST",
      body: JSON.stringify(payload)
    });
    if (editingId) {
      if (payload.password) unlocked.set(editingId, payload.password);
      else unlocked.delete(editingId);
    }
    playlists = data.allPlaylists || [];
    renderPlaylists(); closeModal(); toast(editingId ? "Playlist updated." : "Playlist added.");
  } catch (err) {
    msg.textContent = err.message; msg.className = "form-message error";
  } finally { btn.disabled = false; btn.textContent = "Save Playlist"; }
}

async function deletePlaylist(id) {
  const p = playlists.find(x => x._id === id);
  if (!p || !confirm(`Delete "${p.name}"?`)) return;
  try {
    const data = await apiRequest(`/playList/delete/${id}`, { method: "DELETE" });
    unlocked.delete(id);
    playlists = data.allPlaylists || [];
    renderPlaylists(); toast("Playlist deleted.");
  } catch (err) { toast(err.message, true); }
}

// ---------- Password-protected playlists ----------
// A protected playlist must be unlocked with its password (checked by
// POST /playList/checkPassword/:id) before it can be edited or deleted,
// or its URL shown.
function withUnlock(id, action) {
  const p = playlists.find(x => x._id === id);
  if (!p) return;
  if (!p.isProtected || unlocked.has(id)) { action(id); return; }
  pendingUnlock = { id, action };
  $("#unlockName").textContent = p.name || "Untitled playlist";
  $("#unlockPassword").value = "";
  $("#unlockMessage").textContent = "";
  $("#unlockMessage").className = "form-message";
  $("#unlockModal").classList.remove("hidden");
  setTimeout(() => $("#unlockPassword").focus(), 50);
}

function closeUnlock() {
  pendingUnlock = null;
  $("#unlockPassword").value = "";
  $("#unlockModal").classList.add("hidden");
}

async function submitUnlock(e) {
  e.preventDefault();
  if (!pendingUnlock) return;
  const { id, action } = pendingUnlock;
  const password = $("#unlockPassword").value;
  const btn = $("#unlockSubmit"), msg = $("#unlockMessage");
  if (!password) { msg.textContent = "Enter the playlist password."; msg.className = "form-message error"; return; }
  btn.disabled = true; btn.textContent = "Checking…"; msg.textContent = "";
  try {
    await apiRequest(`/playList/checkPassword/${encodeURIComponent(id)}`, {
      method: "POST",
      body: JSON.stringify({ password })
    });
    unlocked.set(id, password);
    closeUnlock();
    renderPlaylists();
    action(id);
  } catch (err) {
    msg.textContent = err.message === "Incorrect password" ? "Incorrect password. Please try again." : err.message;
    msg.className = "form-message error";
    $("#unlockPassword").select();
  } finally { btn.disabled = false; btn.textContent = "Unlock"; }
}

function logout(show = true) {
  localStorage.removeItem("lozatv_token");
  playlists = [];
  unlocked.clear();
  if (show) { showLogin(); toast("Logged out."); }
}

function toast(message, error = false) {
  const t = $("#toast"); t.textContent = message; t.className = "toast show" + (error ? " error" : "");
  setTimeout(() => t.classList.remove("show"), 2600);
}
function formatDate(v) { if (!v) return "—"; const d = new Date(v); return isNaN(d) ? v : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); }
function escapeHtml(v) { return String(v ?? "").replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;' }[c])); }


async function copyDownloaderCode(button) {
  try {
    await navigator.clipboard.writeText('6102530');

    const originalText = button.textContent;
    button.textContent = 'Copied Successfully ✓';

    setTimeout(() => {
      button.textContent = originalText;
    }, 2000);

  } catch (error) {
    alert('Your Downloader Code is: 6102530');
  }
}