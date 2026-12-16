const MAX_UPLOAD_SIZE = 20 * 1024 * 1024;
const MAX_FILES = 100;
const CATEGORY_RULES = {
  Images: ["jpg","jpeg","png","gif","webp","svg","bmp","tif","tiff","heic"],
  Documents: ["pdf","doc","docx","odt","rtf","txt","md"],
  Spreadsheets: ["csv","xls","xlsx","ods"],
  Presentations: ["ppt","pptx","odp","key"],
  Videos: ["mp4","mkv","mov","avi","webm"],
  Audio: ["mp3","wav","aac","ogg","flac","m4a"],
  Archives: ["zip","rar","7z","tar","gz"],
  Code: ["py","js","ts","html","css","json","java","c","cpp","cs","go","rs","php","rb","sh","sql","xml","yaml","yml","toml"]
};

let queuedFiles = [];
let organizedFiles = [];
let stats = null;
let toastTimer;
let previewReady = false;
let selectedFiles = new Set();
let lastPreviewFile = null;
let confirmAction = null;
let folders = [];
let activeFileFilter = "all";
let customRules = [];
let sharedFiles = [];
let shareTarget = null;
let versionTarget = null;

const $ = (id) => document.getElementById(id);

function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
  return `${(bytes / 1073741824).toFixed(1)} GB`;
}

function extensionOf(name) {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#039;"
  })[character]);
}

function categoryFor(name, size = 0) {
  for (const rule of customRules) {
    const value = String(rule.value || "");
    if (rule.match_type === "keyword" && name.toLowerCase().includes(value.toLowerCase())) return rule.category;
    if (rule.match_type === "regex" && new RegExp(value, "i").test(name)) return rule.category;
    if (rule.match_type === "extension" && extensionOf(name) === value.toLowerCase()) return rule.category;
    if (rule.match_type === "min_size" && size >= Number(value)) return rule.category;
    if (rule.match_type === "max_size" && size <= Number(value)) return rule.category;
  }
  const extension = extensionOf(name);
  for (const [category, extensions] of Object.entries(CATEGORY_RULES)) {
    if (extensions.includes(extension)) return category;
  }
  return "Other";
}

function fileIcon(name, size = 0) {
  const category = categoryFor(name, size);
  return { Images:"▧", Documents:"▤", Spreadsheets:"⊞", Presentations:"▰", Videos:"▶", Audio:"♫", Archives:"▦", Code:"</>", Other:"•" }[category] || "•";
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

function setDropState(state) {
  $("dropZone").classList.remove("is-sorting", "is-complete");
  if (state) $("dropZone").classList.add(state);
}

function navigate(page) {
  activeFileFilter = page === "favorites" || page === "recent" ? page : "all";
  const activePanel = activeFileFilter === "all" ? page : "explorer";
  document.querySelectorAll(".nav-item").forEach(item => item.classList.toggle("active", item.dataset.page === page));
  document.querySelectorAll("[data-page-panel]").forEach(panel => panel.classList.toggle("active", panel.dataset.pagePanel === activePanel));
  const labels = { dashboard:"Dashboard", explorer:"File Explorer", recent:"Recently opened", favorites:"Favorites", shared:"Shared files", folders:"My folders", trash:"Trash", organize:"Organize Files", categories:"Categories", history:"Activity History", analytics:"Analytics", settings:"Settings" };
  $("pageTitle").textContent = labels[page] || "Dashboard";
  document.body.dataset.page = page;
  $("sidebar").classList.remove("open");
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (activePanel === "explorer") renderExplorer();
  if (page === "categories") renderCategories();
  if (page === "history") renderHistory();
  if (page === "analytics") renderAnalytics();
  if (page === "folders") loadFolders();
  if (page === "trash") loadTrash();
  if (page === "shared") loadShares();
}

async function loadStats() {
  try {
    const response = await fetch("/api/stats");
    if (!response.ok) throw new Error("Unable to load dashboard data");
    stats = await response.json();
    renderDashboard(stats);
  } catch (error) {
    showToast(error.message);
  }
}

async function loadRules() {
  try {
    const response = await fetch("/api/rules");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load organization rules");
    customRules = data.rules || [];
    renderRules();
    updateQueue();
  } catch (error) {
    showToast(error.message);
  }
}

async function loadFiles() {
  if (!organizedFiles.length) showFileSkeletons();
  try {
    const response = await fetch("/api/files");
    if (!response.ok) throw new Error("Unable to load files");
    const data = await response.json();
    organizedFiles = data.files || [];
    populateExplorerFilters();
    selectedFiles = new Set([...selectedFiles].filter(path => organizedFiles.some(file => file.relative_path === path)));
    renderExplorer();
    renderDirectoryTree();
  } catch (error) {
    showToast(error.message);
  }
}

function showFileSkeletons() {
  const grid = $("fileExplorer");
  if (!grid) return;
  grid.replaceChildren();
  for (let index = 0; index < 8; index += 1) {
    const tile = document.createElement("div");
    tile.className = "file-skeleton";
    tile.innerHTML = '<span></span><i></i><b></b>';
    grid.appendChild(tile);
  }
}

async function loadFolders() {
  try {
    const response = await fetch("/api/folders");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load folders");
    folders = data.folders || [];
    renderFolders();
  } catch (error) {
    showToast(error.message);
  }
}

async function loadTrash() {
  try {
    const response = await fetch("/api/trash");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load trash");
    renderTrash(data.files || []);
  } catch (error) {
    showToast(error.message);
  }
}

async function loadShares() {
  try {
    const response = await fetch("/api/shares");
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load shared files");
    sharedFiles = data.shares || [];
    renderShares();
  } catch (error) {
    showToast(error.message);
  }
}

function renderShares() {
  const container = $("sharedList");
  container.replaceChildren();
  if (!sharedFiles.length) {
    container.innerHTML = '<div class="empty-state"><div><strong>No active share links</strong><p>Create a link from a file preview to share it securely.</p></div></div>';
    return;
  }
  sharedFiles.forEach(share => {
    const row = document.createElement("article");
    row.className = "folder-row";
    row.innerHTML = `<span class="folder-row-icon">↗</span><div><strong>${escapeHtml(share.filename)}</strong><small>${escapeHtml(share.path)} · expires ${escapeHtml(new Date(share.expires_at).toLocaleString())}</small></div><div class="folder-actions"><button class="danger-button revoke-share" type="button">Revoke link</button></div>`;
    row.querySelector(".revoke-share").addEventListener("click", () => revokeShare(share.id));
    container.appendChild(row);
  });
}

async function revokeShare(shareId) {
  try {
    const response = await fetch(`/api/shares/${encodeURIComponent(shareId)}`, {
      method: "DELETE",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not revoke share link");
    showToast(data.message);
    await loadShares();
  } catch (error) {
    showToast(error.message);
  }
}

function setText(id, value) { $(id).textContent = value; }

function animateCount(id, target, duration = 600) {
  const element = $(id);
  if (!element) return;
  const numeric = Number.parseInt(String(target).replace(/[^0-9]/g, ""), 10) || 0;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    element.textContent = target;
    return;
  }
  const start = performance.now();
  function update(now) {
    const progress = Math.min((now - start) / duration, 1);
    const eased = 1 - Math.pow(1 - progress, 3);
    element.textContent = Math.round(numeric * eased).toLocaleString();
    if (progress < 1) requestAnimationFrame(update);
  }
  requestAnimationFrame(update);
}

function renderDashboard(data) {
  animateCount("statTotal", data.total_files);
  animateCount("statOrganized", data.favorites || 0);
  setText("statStorage", data.storage_used_label);
  setText("statCategories", (data.folders || 0).toLocaleString());
  setText("analyticsTotal", data.total_files.toLocaleString());
  setText("analyticsOrganized", (data.favorites || 0).toLocaleString());
  setText("analyticsStorage", data.storage_used_label);
  setText("analyticsCategories", (data.folders || 0).toLocaleString());

  const chart = $("categoryChart");
  const counts = data.category_counts || {};
  chart.replaceChildren();
  const maxCount = Math.max(1, ...Object.values(counts));
  if (!Object.keys(counts).length) chart.innerHTML = '<p class="muted">No organized files yet.</p>';
  Object.entries(counts).sort((a,b) => b[1]-a[1]).forEach(([category,count]) => {
    const row = document.createElement("div");
    row.className = "bar-row";
    row.innerHTML = `<span>${escapeHtml(category)}</span><div class="bar-track"><div class="bar-fill" style="width:${count/maxCount*100}%"></div></div><strong>${count}</strong>`;
    chart.appendChild(row);
  });

  const organizedRatio = data.total_files ? Math.round(data.organized_files / Math.max(data.total_files, data.organized_files) * 100) : 0;
  setText("ringValue", `${organizedRatio}%`);
  $("storageRing").style.setProperty("--ring", `${organizedRatio}%`);
  $("storageLegend").innerHTML = `<span>${data.organized_files} organized</span><span>${data.total_files} uploaded</span>`;

  const activity = $("recentActivity");
  activity.replaceChildren();
  if (!data.history?.length) activity.innerHTML = '<p class="muted">No organization activity yet.</p>';
  data.history.slice(0,5).forEach(run => {
    const row = document.createElement("div");
    row.className = "activity-row";
    row.innerHTML = `<span class="dot"></span><div><strong>${Number(run.files_organized) || 0} files organized</strong><small>${escapeHtml(new Date(run.date).toLocaleString())}</small></div>`;
    activity.appendChild(row);
  });

  const recent = $("recentFiles");
  recent.replaceChildren();
  if (!data.recent_organized?.length) recent.innerHTML = '<p class="muted">No organized files yet.</p>';
  data.recent_organized.slice(0,5).forEach(file => {
    const row = document.createElement("div");
    row.className = "recent-row";
    row.innerHTML = `<span class="file-mini-icon">${fileIcon(file.filename)}</span><div><strong title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</strong><small>${escapeHtml(file.category)}</small></div><span class="size">${escapeHtml(file.size_label)}</span>`;
    recent.appendChild(row);
  });
  renderAnalytics();
}

function populateExplorerFilters() {
  const categorySelect = $("explorerCategory");
  const extensionSelect = $("explorerExtension");
  if (categorySelect) {
    const category = categorySelect.value || "all";
    categorySelect.replaceChildren(new Option("All categories", "all"));
    [...new Set(organizedFiles.map(file => file.category))].sort().forEach(name => categorySelect.add(new Option(name, name)));
    if ([...categorySelect.options].some(option => option.value === category)) categorySelect.value = category;
  }
  if (extensionSelect) {
    const current = extensionSelect.value || "all";
    extensionSelect.replaceChildren(new Option("All extensions", "all"));
    [...new Set(organizedFiles.map(file => extensionOf(file.filename)).filter(Boolean))].sort().forEach(name => extensionSelect.add(new Option(`.${name}`, name)));
    if ([...extensionSelect.options].some(option => option.value === current)) extensionSelect.value = current;
  }
}

function updateBulkBar() {
  const visibleCount = selectedFiles.size;
  $("bulkBar").hidden = visibleCount === 0;
  $("selectedCount").textContent = `${visibleCount} selected`;
  const visiblePaths = new Set([...$("fileExplorer").querySelectorAll(".file-select input")].map(input => input.closest(".file-tile")?.dataset.path).filter(Boolean));
  const visibleSelected = [...selectedFiles].filter(path => visiblePaths.has(path)).length;
  $("selectAllFiles").checked = visibleSelected > 0 && visibleSelected === visiblePaths.size;
  $("selectAllFiles").indeterminate = visibleSelected > 0 && visibleSelected < visiblePaths.size;
}

async function bulkUpdate(action, value = null) {
  if (!selectedFiles.size) return;
  try {
    const response = await fetch("/api/files/bulk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify({
        action,
        value,
        paths: [...selectedFiles]
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not update selected files");
    showToast(data.message);
    await Promise.all([loadFiles(), loadStats(), loadFolders(), loadTrash()]);
  } catch (error) {
    showToast(error.message);
  }
}

function openConfirm(title, message, fieldType, callback) {
  $("confirmModalTitle").textContent = title;
  $("confirmModalMessage").textContent = message;
  const field = $("confirmModalField");
  field.replaceChildren();
  if (fieldType === "tag" || fieldType === "collection" || fieldType === "name" || fieldType === "pattern") {
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = fieldType === "tag" ? "Tag name" : fieldType === "name" ? "New name" : fieldType === "pattern" ? "{category}_{date}_{index}_{original_name}" : "Collection name";
    input.maxLength = fieldType === "tag" ? 40 : fieldType === "name" ? 200 : fieldType === "pattern" ? 160 : 50;
    field.appendChild(input);
  } else if (fieldType === "folder") {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Destination folder");
    folders.forEach(folder => select.add(new Option(folder.name, folder.name)));
    field.appendChild(select);
  }
  confirmAction = callback;
  $("confirmModal").hidden = false;
  const control = field.querySelector("input, select");
  if (control) setTimeout(() => control.focus(), 0);
}

async function openFilePreview(file) {
  lastPreviewFile = file;
  file.last_opened = new Date().toISOString();
  $("filePreviewModal").hidden = false;
  $("previewModalTitle").textContent = file.filename;
  const dimensions = file.image_dimensions
    ? `${file.image_dimensions.width} × ${file.image_dimensions.height}px`
    : "";
  $("previewModalMeta").innerHTML = `<span>${escapeHtml(file.category)}</span><span>${escapeHtml(file.size_label)}</span><span>${escapeHtml(file.extension || "No extension")}</span>${dimensions ? `<span>${escapeHtml(dimensions)}</span>` : ""}<span>${escapeHtml(file.relative_path)}</span>`;
  $("previewFavoriteBtn").textContent = file.favorite ? "★ Favorited" : "☆ Favorite";
  $("previewDownloadBtn").href = `/files/download/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}`;
  const body = $("previewModalBody");
  body.replaceChildren();

  if (file.preview_type === "image") {
    const image = document.createElement("img");
    image.src = `/preview/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}?opened=1`;
    image.alt = file.filename;
    body.appendChild(image);
  } else if (file.preview_type === "pdf") {
    const frame = document.createElement("iframe");
    frame.src = `/preview/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}?opened=1`;
    frame.title = file.filename;
    body.appendChild(frame);
  } else if (file.preview_type === "text") {
    try {
      const response = await fetch(`/preview/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}?opened=1`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Could not preview this file");
      const pre = document.createElement("pre");
      pre.textContent = data.content;
      body.replaceChildren(pre);
    } catch (error) {
      body.innerHTML = `<div class="preview-empty"><strong>Preview unavailable</strong><p class="muted">${escapeHtml(error.message)}</p></div>`;
    }
  } else {
    body.innerHTML = '<div class="preview-empty"><strong>No inline preview for this file type</strong><p class="muted">Use Open / download to view or save the original file.</p></div>';
  }
}

function openShareDialog(file = lastPreviewFile) {
  if (!file) return;
  shareTarget = file;
  $("shareTargetName").textContent = file.filename;
  $("shareForm").reset();
  $("shareExpiry").value = "7";
  $("shareResult").hidden = true;
  $("shareModal").hidden = false;
  $("sharePassword").focus();
}

async function loadVersionHistory() {
  if (!versionTarget) return;
  const query = new URLSearchParams({ path: versionTarget.relative_path });
  try {
    const response = await fetch(`/api/files/versions?${query}`);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Unable to load version history");
    renderVersionHistory(data.versions || []);
  } catch (error) {
    $("versionList").textContent = error.message;
  }
}

function renderVersionHistory(versions) {
  const container = $("versionList");
  container.replaceChildren();
  if (!versions.length) {
    container.innerHTML = '<p class="muted">No previous versions. Upload a new version to start this file’s history.</p>';
    return;
  }
  versions.forEach(version => {
    const row = document.createElement("article");
    row.className = "version-row";
    row.innerHTML = `<div><strong>${escapeHtml(new Date(version.created_at).toLocaleString())}</strong><small>${escapeHtml(version.size_label)}</small></div><button class="secondary-button restore-version" type="button">Restore</button>`;
    row.querySelector(".restore-version").addEventListener("click", () => restoreVersion(version.id));
    container.appendChild(row);
  });
}

async function openVersionHistory(file = lastPreviewFile) {
  if (!file) return;
  versionTarget = file;
  $("versionTargetName").textContent = file.filename;
  $("versionModal").hidden = false;
  $("versionList").textContent = "Loading version history…";
  $("versionFile").value = "";
  await loadVersionHistory();
}

async function restoreVersion(versionId) {
  if (!versionTarget || !window.confirm(`Restore an earlier version of "${versionTarget.filename}"? The current file will be kept in the history.`)) return;
  try {
    const response = await fetch("/api/files/versions/restore", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify({ path: versionTarget.relative_path, version_id: versionId })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not restore this version");
    showToast(data.message);
    await Promise.all([loadVersionHistory(), loadFiles(), loadStats()]);
    const refreshed = organizedFiles.find(file => file.relative_path === versionTarget.relative_path);
    if (refreshed) {
      versionTarget = refreshed;
      lastPreviewFile = refreshed;
    }
  } catch (error) {
    showToast(error.message);
  }
}

function renderExplorer() {
  const search = $("explorerSearch")?.value.trim().toLowerCase() || "";
  const category = $("explorerCategory")?.value || "all";
  const extension = $("explorerExtension")?.value || "all";
  const sizeFilter = $("explorerSize")?.value || "all";
  const dateFilter = $("explorerDate")?.value || "all";
  const sort = $("explorerSort")?.value || "date-desc";
  const now = Date.now();
  let files = organizedFiles.filter(file => {
    const fileExtension = extensionOf(file.filename);
    const matchesSearch = !search ||
      file.filename.toLowerCase().includes(search) ||
      file.category.toLowerCase().includes(search) ||
      (file.tags || []).some(tag => tag.toLowerCase().includes(search)) ||
      (file.collection || "").toLowerCase().includes(search);
    const matchesSize =
      sizeFilter === "all" ||
      (sizeFilter === "small" && file.size < 100 * 1024) ||
      (sizeFilter === "medium" && file.size >= 100 * 1024 && file.size <= 5 * 1024 * 1024) ||
      (sizeFilter === "large" && file.size > 5 * 1024 * 1024);
    const age = now - new Date(file.modified).getTime();
    const matchesDate =
      dateFilter === "all" ||
      (dateFilter === "today" && age < 24 * 60 * 60 * 1000) ||
      (dateFilter === "week" && age < 7 * 24 * 60 * 60 * 1000) ||
      (dateFilter === "month" && age < 30 * 24 * 60 * 60 * 1000);
    const matchesPage = activeFileFilter === "favorites"
      ? file.favorite
      : activeFileFilter === "recent" ? Boolean(file.last_opened) : true;
    return matchesPage && matchesSearch &&
      (category === "all" || file.category === category) &&
      (extension === "all" || fileExtension === extension) &&
      matchesSize &&
      matchesDate;
  });
  files.sort((a,b) => {
    if (activeFileFilter === "recent") return new Date(b.last_opened)-new Date(a.last_opened);
    if (sort === "name") return a.filename.localeCompare(b.filename);
    if (sort === "size-desc") return b.size-a.size;
    if (sort === "size-asc") return a.size-b.size;
    return new Date(b.modified)-new Date(a.modified);
  });

  const grid = $("fileExplorer");
  grid.replaceChildren();
  if (!files.length) {
    const emptyMessage = activeFileFilter === "favorites" ? "No favorite files yet" : activeFileFilter === "recent" ? "No recently opened files yet" : "No files match these filters";
    grid.innerHTML = `<div class="empty-state"><div><strong>${emptyMessage}</strong><p>Clear a filter or upload more files to continue.</p></div></div>`;
    updateBulkBar();
    return;
  }
  files.forEach(file => {
    const tile = document.createElement("article");
    tile.className = `file-tile${selectedFiles.has(file.relative_path) ? " selected" : ""}`;
    tile.dataset.path = file.relative_path;
    const preview = file.preview_type === "image"
      ? `<img src="/preview/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}" alt="" loading="lazy">`
      : fileIcon(file.filename, file.size);
    const tags = (file.tags || []).slice(0, 3).map(tag => `<span class="file-tag">${escapeHtml(tag)}</span>`).join("");
    tile.innerHTML = `
      <label class="file-select" title="Select ${escapeHtml(file.filename)}"><input type="checkbox" ${selectedFiles.has(file.relative_path) ? "checked" : ""}></label>
      ${file.favorite ? '<span class="favorite-badge" title="Favorite">★</span>' : ""}
      <div class="file-preview">${preview}</div>
      <strong title="${escapeHtml(file.filename)}">${escapeHtml(file.filename)}</strong>
      <small>${escapeHtml(file.category)} · ${escapeHtml(file.size_label)}</small>
      ${tags ? `<div class="file-tags">${tags}</div>` : ""}
    `;
    tile.querySelector(".file-select input").addEventListener("change", event => {
      event.stopPropagation();
      if (event.target.checked) selectedFiles.add(file.relative_path);
      else selectedFiles.delete(file.relative_path);
      updateBulkBar();
      renderExplorer();
    });
    tile.addEventListener("dblclick", () => openFilePreview(file));
    tile.addEventListener("click", event => {
      if (!event.target.closest(".file-select")) openFilePreview(file);
    });
    grid.appendChild(tile);
  });
  updateBulkBar();
}

function renderCategories() {
  const container = $("categoryCards");
  container.replaceChildren();
  const counts = stats?.category_counts || {};
  const categories = ["Images","Documents","Spreadsheets","Presentations","Videos","Audio","Archives","Code","Other"];
  categories.forEach(category => {
    const count = counts[category] || 0;
    const card = document.createElement("article");
    card.className = "category-card";
    card.innerHTML = `<div class="category-card-head"><span class="category-card-icon">${categoryIcon(category)}</span><strong>${category}</strong></div><p>Organized files</p><strong>${count}</strong>`;
    container.appendChild(card);
  });
}

function renderRules() {
  const container = $("ruleList");
  container.replaceChildren();
  if (!customRules.length) {
    container.innerHTML = '<p class="muted">No custom rules yet. Add one above; rules are checked in order before the built-in categories.</p>';
    return;
  }
  customRules.forEach(rule => {
    const row = document.createElement("div");
    row.className = "rule-row";
    row.innerHTML = `<div><strong>${escapeHtml(rule.name)}</strong><small>${escapeHtml(rule.match_type)}: ${escapeHtml(rule.value)} → ${escapeHtml(rule.category)}</small></div><button class="secondary-button" type="button" aria-label="Delete ${escapeHtml(rule.name)}">Remove</button>`;
    row.querySelector("button").addEventListener("click", () => deleteRule(rule.id));
    container.appendChild(row);
  });
}

async function deleteRule(ruleId) {
  try {
    const response = await fetch(`/api/rules/${encodeURIComponent(ruleId)}`, {
      method: "DELETE",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not delete the rule");
    customRules = data.rules || [];
    renderRules();
    updateQueue();
    showToast(data.message);
  } catch (error) {
    showToast(error.message);
  }
}

function categoryIcon(category) {
  return { Images:"▧", Documents:"▤", Spreadsheets:"⊞", Presentations:"▰", Videos:"▶", Audio:"♫", Archives:"▦", Code:"</>", Other:"•" }[category];
}

function renderHistory() {
  const container = $("historyList");
  container.replaceChildren();
  const history = stats?.history || [];
  if (!history.length) { container.innerHTML = '<p class="muted">No organization sessions recorded.</p>'; return; }
  const undoBatchId = history.find(run => run.undoable)?.id;
  history.forEach(run => {
    const row = document.createElement("article");
    row.className = "history-row";
    const description = run.filenames?.length
      ? run.filenames.map(escapeHtml).join(", ")
      : (run.categories_created || []).map(escapeHtml).join(", ") || "Organization completed";
    const undoButton = run.id === undoBatchId
      ? '<button class="secondary-button undo-batch" type="button">Undo batch</button>'
      : "";
    const status = run.undone ? "↶" : "✓";
    row.innerHTML = `<span class="history-status">${status}</span><div><strong>${run.undone ? "Batch undone" : `${run.files_organized} files organized`}</strong><p>${description}</p></div><div class="history-actions"><time>${new Date(run.date).toLocaleString()}</time>${undoButton}</div>`;
    row.querySelector(".undo-batch")?.addEventListener("click", undoOrganizationBatch);
    container.appendChild(row);
  });
}

async function undoOrganizationBatch() {
  try {
    const response = await fetch("/api/organize/undo", {
      method: "POST",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not undo the batch");
    showToast(data.skipped ? `${data.message} ${data.skipped} changed or missing file(s) were left untouched.` : data.message);
    await Promise.all([loadFiles(), loadStats(), loadTrash()]);
    renderHistory();
  } catch (error) {
    showToast(error.message);
  }
}

function renderFolders() {
  const container = $("folderList");
  container.replaceChildren();
  if (!folders.length) {
    container.innerHTML = '<div class="empty-state"><div><strong>No folders yet</strong><p>Create a folder to group related files.</p></div></div>';
    return;
  }
  folders.forEach(folder => {
    const row = document.createElement("article");
    row.className = "folder-row";
    row.innerHTML = `<span class="folder-row-icon">▱</span><div><strong>${escapeHtml(folder.name)}</strong><small>${folder.files} files · ${formatBytes(folder.size)}</small></div><div class="folder-actions"><button class="secondary-button folder-rename" type="button">Rename</button><button class="danger-button folder-delete" type="button">Delete</button></div>`;
    row.querySelector(".folder-rename").addEventListener("click", () => openConfirm(
      "Rename folder",
      `Rename "${folder.name}". Files inside stay in this folder.`,
      "name",
      name => name ? requestFolderRename(folder.name, name) : showToast("Enter a folder name")
    ));
    row.querySelector(".folder-delete").addEventListener("click", () => requestFolderDelete(folder.name));
    container.appendChild(row);
  });
}

function renderDirectoryTree() {
  const container = $("folderTree");
  if (!container) return;
  container.replaceChildren();
  if (!organizedFiles.length) {
    container.innerHTML = '<div class="empty-state"><div><strong>No organized files yet</strong><p>Upload files to build your directory.</p></div></div>';
    return;
  }
  const root = { children: new Map(), files: [] };
  organizedFiles.forEach(file => {
    const parts = file.relative_path.split("/");
    let node = root;
    parts.slice(0, -1).forEach(part => {
      if (!node.children.has(part)) node.children.set(part, { children: new Map(), files: [] });
      node = node.children.get(part);
    });
    node.files.push(file);
  });

  function countFiles(node) {
    return node.files.length + [...node.children.values()].reduce((count, child) => count + countFiles(child), 0);
  }

  function appendNode(name, node, parent, depth) {
    const details = document.createElement("details");
    details.className = "tree-node";
    details.open = depth === 0;
    const summary = document.createElement("summary");
    summary.textContent = `${name} · ${countFiles(node)} file${countFiles(node) === 1 ? "" : "s"}`;
    details.appendChild(summary);
    const children = document.createElement("div");
    children.className = "tree-children";
    [...node.children.entries()]
      .sort(([first], [second]) => first.localeCompare(second))
      .forEach(([childName, child]) => appendNode(childName, child, children, depth + 1));
    node.files
      .sort((first, second) => first.filename.localeCompare(second.filename))
      .forEach(file => {
        const row = document.createElement("div");
        row.className = "tree-file";
        const open = document.createElement("button");
        open.className = "tree-file-open";
        open.type = "button";
        open.textContent = `${fileIcon(file.filename, file.size)} ${file.filename}`;
        open.title = `${file.category} · ${file.size_label}`;
        open.addEventListener("click", () => openFilePreview(file));
        const download = document.createElement("a");
        download.className = "tree-file-download";
        download.textContent = "Download";
        download.href = `/files/download/${encodeURIComponent(file.relative_path).replace(/%2F/g, "/")}`;
        download.setAttribute("aria-label", `Download ${file.filename}`);
        row.append(open, download);
        children.appendChild(row);
      });
    details.appendChild(children);
    parent.appendChild(details);
  }

  [...root.children.entries()]
    .sort(([first], [second]) => first.localeCompare(second))
    .forEach(([name, node]) => appendNode(name, node, container, 0));
}

function renderTrash(files) {
  const container = $("trashList");
  container.replaceChildren();
  if (!files.length) {
    container.innerHTML = '<div class="empty-state"><div><strong>Trash is empty</strong><p>Files you move to trash will appear here.</p></div></div>';
    return;
  }
  files.forEach(file => {
    const row = document.createElement("article");
    row.className = "folder-row";
    const origin = file.quarantined_duplicate ? "Quarantined duplicate" : `deleted ${new Date(file.deleted_at).toLocaleString()}`;
    row.innerHTML = `<span class="folder-row-icon">▤</span><div><strong>${escapeHtml(file.filename)}</strong><small>${escapeHtml(file.original_path)} · ${escapeHtml(origin)} · ${escapeHtml(file.size_label)}</small></div><div class="folder-actions"><button class="secondary-button restore-file" type="button">Restore</button><button class="danger-button delete-file" type="button">Delete permanently</button></div>`;
    row.querySelector(".restore-file").addEventListener("click", () => updateTrashFile(file.id, "POST"));
    row.querySelector(".delete-file").addEventListener("click", () => {
      if (window.confirm(`Permanently delete "${file.filename}"? This cannot be undone.`)) updateTrashFile(file.id, "DELETE");
    });
    container.appendChild(row);
  });
}

async function updateTrashFile(id, method) {
  try {
    const response = await fetch(`/api/trash/${encodeURIComponent(id)}`, {
      method,
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not update the file");
    showToast(data.message);
    await Promise.all([loadTrash(), loadFiles(), loadStats(), loadFolders()]);
  } catch (error) {
    showToast(error.message);
  }
}

async function requestFolderRename(oldName, name) {
  try {
    const response = await fetch(`/api/folders/${encodeURIComponent(oldName)}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify({ name })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not rename folder");
    showToast(data.message);
    await Promise.all([loadFolders(), loadFiles()]);
  } catch (error) {
    showToast(error.message);
  }
}

async function requestFolderDelete(name) {
  try {
    const response = await fetch(`/api/folders/${encodeURIComponent(name)}`, {
      method: "DELETE",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not delete folder");
    showToast(data.message);
    await Promise.all([loadFolders(), loadStats()]);
  } catch (error) {
    showToast(error.message);
  }
}

function renderAnalytics() {
  if (!stats) return;
  const storage = $("storageChart");
  const types = $("typeChart");
  storage.replaceChildren(); types.replaceChildren();
  const sizes = stats.category_sizes || {};
  const maxSize = Math.max(1, ...Object.values(sizes));
  Object.entries(sizes).sort((a,b)=>b[1]-a[1]).forEach(([category,size]) => {
    storage.innerHTML += `<div class="chart-row"><span>${category}</span><div class="bar-track"><div class="bar-fill" style="width:${size/maxSize*100}%"></div></div><strong>${formatBytes(size)}</strong></div>`;
  });
  if (!Object.keys(sizes).length) storage.innerHTML = '<p class="muted">No storage data yet.</p>';
  const extensions = stats.extension_counts || {};
  const maxTypes = Math.max(1, ...Object.values(extensions));
  Object.entries(extensions).forEach(([extension,count]) => {
    types.innerHTML += `<div class="chart-row"><span>${extension}</span><div class="bar-track"><div class="bar-fill" style="width:${count/maxTypes*100}%"></div></div><strong>${count}</strong></div>`;
  });
  if (!Object.keys(extensions).length) types.innerHTML = '<p class="muted">No file type data yet.</p>';
}

function updateQueue() {
  $("queueSection").hidden = !queuedFiles.length;
  $("organizeBtn").disabled = !queuedFiles.length;
  $("queueTitle").textContent = `${queuedFiles.length} file${queuedFiles.length === 1 ? "" : "s"} · ${formatBytes(queuedFiles.reduce((sum,file)=>sum+file.size,0))}`;
  const queue = $("fileQueue");
  queue.replaceChildren();
  queuedFiles.forEach((file,index) => {
    const row = document.createElement("div");
    row.className = "queue-file";
    row.innerHTML = `<span class="file-mini-icon">${fileIcon(file.name, file.size)}</span><div><strong>${escapeHtml(file.name)}</strong><small>${formatBytes(file.size)} · ${categoryFor(file.name, file.size)}</small></div><button class="remove-file" type="button" aria-label="Remove ${escapeHtml(file.name)}">×</button>`;
    row.querySelector("button").addEventListener("click", () => { queuedFiles.splice(index,1); updateQueue(); renderCategoryPreview(); });
    queue.appendChild(row);
  });
  renderCategoryPreview();
  previewReady = false;
  $("organizationPreview").hidden = true;
}

function addFiles(files) {
  setDropState(null);
  let remaining = MAX_UPLOAD_SIZE - queuedFiles.reduce((sum,file)=>sum+file.size,0);
  let rejected = [];
  Array.from(files).forEach(file => {
    if (queuedFiles.length >= MAX_FILES) { rejected.push("The 100-file limit was reached"); return; }
    if (file.size > remaining) { rejected.push(`${file.name} exceeds the remaining upload size`); return; }
    queuedFiles.push(file); remaining -= file.size;
  });
  updateQueue();
  if (rejected.length) showToast(rejected[0]);
  else if (files.length) showToast(`${files.length} file${files.length === 1 ? "" : "s"} added to the queue`);
}

function readDirectoryEntries(reader) {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

function readDroppedFile(entry) {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

async function collectDroppedEntry(entry, collected) {
  if (queuedFiles.length + collected.length >= MAX_FILES) return;
  if (entry.isFile) {
    collected.push(await readDroppedFile(entry));
    return;
  }
  if (!entry.isDirectory) return;
  const reader = entry.createReader();
  while (queuedFiles.length + collected.length < MAX_FILES) {
    const entries = await readDirectoryEntries(reader);
    if (!entries.length) return;
    for (const child of entries) {
      await collectDroppedEntry(child, collected);
      if (queuedFiles.length + collected.length >= MAX_FILES) return;
    }
  }
}

function renderCategoryPreview() {
  const container = $("categoryPreview");
  container.replaceChildren();
  if (!queuedFiles.length) { container.innerHTML = '<p class="muted">Add files to preview their categories.</p>'; return; }
  const counts = {};
  queuedFiles.forEach(file => { const category = categoryFor(file.name, file.size); counts[category]=(counts[category]||0)+1; });
  Object.entries(counts).sort((a,b)=>b[1]-a[1]).forEach(([category,count]) => {
    const row = document.createElement("div");
    row.className = "preview-category-row";
    row.innerHTML = `<span>${categoryIcon(category)}</span><strong>${category}</strong><small>${count} file${count===1?"":"s"}</small>`;
    container.appendChild(row);
  });
}

function previewOrganization() {
  if (!queuedFiles.length) return;
  const counts = {};
  queuedFiles.forEach(file => { const category = categoryFor(file.name, file.size); counts[category]=(counts[category]||0)+1; });
  const container = $("previewFiles");
  container.replaceChildren();
  queuedFiles.forEach(file => {
    const row = document.createElement("div");
    row.className = "preview-file";
    row.innerHTML = `<span class="file-mini-icon">${fileIcon(file.name, file.size)}</span><div><strong>${escapeHtml(file.name)}</strong><small>${categoryFor(file.name, file.size)} · ${formatBytes(file.size)}</small></div>`;
    container.appendChild(row);
  });
  setText("previewSummary", `${queuedFiles.length} files · ${Object.keys(counts).length} categories`);
  $("organizationPreview").hidden = false;
  previewReady = true;
  $("organizationPreview").scrollIntoView({ behavior:"smooth", block:"center" });
}

async function applyOrganization() {
  if (!previewReady || !queuedFiles.length) return;
  const form = new FormData();
  queuedFiles.forEach(file => form.append("files", file));
  form.append("duplicate_action", $("duplicateAction").value);
  $("progressPanel").hidden = false;
  $("progressTrack").classList.remove("active");
  setDropState("is-sorting");
  $("progressFill").style.width = "8%";
  $("progressPercent").textContent = "8%";
  $("progressText").textContent = "Uploading files…";

  const request = new XMLHttpRequest();
  request.open("POST","/organize");
  request.setRequestHeader("X-CSRF-Token", document.querySelector('meta[name="csrf-token"]')?.content || "");
  request.timeout = 60000;
  request.upload.onprogress = event => {
    if (!event.lengthComputable) return;
    const percent = Math.round(event.loaded/event.total*100);
    $("progressFill").style.width = `${percent}%`;
    $("progressPercent").textContent = `${percent}%`;
  };
  request.upload.onload = () => {
    $("progressText").textContent = "Sorting files and checking duplicates…";
    $("progressTrack").classList.add("active");
  };
  request.onload = () => {
    let data;
    try { data = JSON.parse(request.responseText); } catch {
      $("progressPanel").hidden = true;
      setDropState(null);
      showToast("The server returned an unreadable response.");
      return;
    }
    if (request.status >= 200 && request.status < 300) {
      setDropState("is-complete");
      $("progressTrack").classList.remove("active");
      $("progressFill").style.width = "100%";
      $("progressPercent").textContent = "100%";
      $("progressText").textContent = "Organization complete";
      const duplicateNames = data.files
        .filter(file => file.duplicate)
        .slice(0, 3)
        .map(file => file.filename)
        .join(", ");
      const moreDuplicates = data.duplicates > 3 ? `, and ${data.duplicates - 3} more` : "";
      const duplicateSummary = data.duplicates
        ? ` ${data.duplicates} exact duplicate${data.duplicates === 1 ? "" : "s"} found${duplicateNames ? ` (${duplicateNames}${moreDuplicates})` : ""}; ${data.included} organized, ${data.quarantined || 0} quarantined.`
        : "";
      if (data.metadata_saved === false || data.history_saved === false) {
        showToast("Files were organized, but some metadata or activity could not be saved.");
      } else {
        showToast((data.message || "Files organized successfully") + duplicateSummary);
      }
      queuedFiles = [];
      updateQueue();
      $("organizationPreview").hidden = true;
      Promise.all([loadStats(), loadFiles(), loadFolders()]);
      setTimeout(() => { $("progressPanel").hidden = true; $("progressFill").style.width = "0%"; setDropState(null); }, 1400);
      return;
    }
    $("progressPanel").hidden = true;
    $("progressTrack").classList.remove("active");
    setDropState(null);
    showToast(data.error || "Unable to organize files");
  };
  request.onerror = () => {
    $("progressPanel").hidden = true;
    $("progressTrack").classList.remove("active");
    setDropState(null);
    showToast("Could not reach the server");
  };
  request.ontimeout = () => {
    $("progressPanel").hidden = true;
    $("progressTrack").classList.remove("active");
    setDropState(null);
    showToast("The upload took too long. Please try again.");
  };
  request.onabort = () => {
    $("progressPanel").hidden = true;
    $("progressTrack").classList.remove("active");
    setDropState(null);
  };
  request.send(form);
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  localStorage.setItem("fileflow-theme", theme);
  $("themeSetting").checked = theme === "light";
  $("themeToggle").textContent = theme === "light" ? "☾" : "☼";
}

document.querySelectorAll(".nav-item").forEach(item => item.addEventListener("click", () => navigate(item.dataset.page)));
document.querySelectorAll("[data-go]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.go)));
$("headerUploadBtn").addEventListener("click", () => {
  navigate("organize");
  setTimeout(() => $("fileInput").click(), 0);
});
$("sidebarCollapse").addEventListener("click", () => $("sidebar").classList.toggle("collapsed"));
$("mobileMenu").addEventListener("click", () => $("sidebar").classList.add("open"));
$("sidebarBackdrop").addEventListener("click", () => $("sidebar").classList.remove("open"));
$("themeToggle").addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light"));
$("themeSetting").addEventListener("change", event => applyTheme(event.target.checked ? "light" : "dark"));
$("themeSetting").checked = false;

["dragenter","dragover"].forEach(name => $("dropZone").addEventListener(name, event => { event.preventDefault(); $("dropZone").classList.add("drag-over"); }));
$("dropZone").addEventListener("dragleave", () => $("dropZone").classList.remove("drag-over"));
$("dropZone").addEventListener("drop", async event => {
  event.preventDefault();
  $("dropZone").classList.remove("drag-over");
  const items = Array.from(event.dataTransfer.items || []);
  const entries = items.map(item => item.webkitGetAsEntry?.()).filter(Boolean);
  if (!entries.some(entry => entry.isDirectory)) {
    addFiles(event.dataTransfer.files);
    return;
  }
  try {
    const collected = [];
    for (const entry of entries) await collectDroppedEntry(entry, collected);
    addFiles(collected);
  } catch {
    showToast("Could not read the dropped folder. Try choosing it with the folder picker.");
  }
});
$("dropIllustration").addEventListener("error", () => {
  $("dropIllustration").hidden = true;
  $("dropIllustrationFallback").hidden = false;
});
$("dropZone").addEventListener("click", event => {
  if (!event.target.closest("label")) $("fileInput").click();
});
$("dropZone").addEventListener("keydown", event => { if (event.key==="Enter" || event.key===" ") $("fileInput").click(); });
$("fileInput").addEventListener("change", event => { addFiles(event.target.files); event.target.value = ""; });
$("folderInput").addEventListener("change", event => { addFiles(event.target.files); event.target.value = ""; });
$("clearQueueBtn").addEventListener("click", () => { queuedFiles=[]; updateQueue(); });
$("organizeBtn").addEventListener("click", previewOrganization);
$("cancelPreviewBtn").addEventListener("click", () => { previewReady=false; $("organizationPreview").hidden=true; });
$("applyOrganizationBtn").addEventListener("click", applyOrganization);
$("ruleMatchType").addEventListener("change", () => {
  const sizeRule = ["min_size", "max_size"].includes($("ruleMatchType").value);
  $("ruleValue").type = sizeRule ? "number" : "text";
  $("ruleValue").min = sizeRule ? "0" : "";
  $("ruleValue").placeholder = sizeRule ? "Bytes" : "For example: invoice";
});
$("ruleForm").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const rule = Object.fromEntries(new FormData(form));
  try {
    const response = await fetch("/api/rules", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify(rule)
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save the rule");
    customRules = data.rules || [];
    form.reset();
    $("ruleValue").type = "text";
    $("ruleValue").min = "";
    $("ruleValue").placeholder = "For example: invoice";
    renderRules();
    updateQueue();
    showToast("Organization rule saved");
  } catch (error) {
    showToast(error.message);
  }
});

$("explorerSearch").addEventListener("input", renderExplorer);
$("explorerCategory").addEventListener("change", renderExplorer);
$("explorerExtension").addEventListener("change", renderExplorer);
$("explorerSize").addEventListener("change", renderExplorer);
$("explorerDate").addEventListener("change", renderExplorer);
$("explorerSort").addEventListener("change", renderExplorer);
$("gridViewBtn").addEventListener("click", () => { $("fileExplorer").classList.remove("list"); $("gridViewBtn").classList.add("active"); $("listViewBtn").classList.remove("active"); });
$("listViewBtn").addEventListener("click", () => { $("fileExplorer").classList.add("list"); $("listViewBtn").classList.add("active"); $("gridViewBtn").classList.remove("active"); });
$("selectAllFiles").addEventListener("change", event => {
  let visibleFiles = organizedFiles;
  const search = $("explorerSearch").value.trim().toLowerCase();
  const category = $("explorerCategory").value;
  const extension = $("explorerExtension").value;
  const sizeFilter = $("explorerSize").value;
  const dateFilter = $("explorerDate").value;
  visibleFiles = organizedFiles.filter(file => {
    const matchesSearch = !search || file.filename.toLowerCase().includes(search) || file.category.toLowerCase().includes(search) ||
      (file.tags || []).some(tag => tag.toLowerCase().includes(search)) || (file.collection || "").toLowerCase().includes(search);
    const age = Date.now() - new Date(file.modified).getTime();
    const matchesSize = sizeFilter === "all" || (sizeFilter === "small" && file.size < 100*1024) ||
      (sizeFilter === "medium" && file.size >= 100*1024 && file.size <= 5*1024*1024) ||
      (sizeFilter === "large" && file.size > 5*1024*1024);
    const matchesDate = dateFilter === "all" || (dateFilter === "today" && age < 86400000) ||
      (dateFilter === "week" && age < 604800000) || (dateFilter === "month" && age < 2592000000);
    return matchesSearch && (category === "all" || file.category === category) &&
      (extension === "all" || extensionOf(file.filename) === extension) && matchesSize && matchesDate;
  });
  visibleFiles = visibleFiles.filter(file => activeFileFilter === "favorites" ? file.favorite : activeFileFilter === "recent" ? Boolean(file.last_opened) : true);
  visibleFiles.forEach(file => event.target.checked ? selectedFiles.add(file.relative_path) : selectedFiles.delete(file.relative_path));
  renderExplorer();
});
$("clearSelectionBtn").addEventListener("click", () => { selectedFiles.clear(); renderExplorer(); });
$("favoriteSelectedBtn").addEventListener("click", () => bulkUpdate("favorite"));
$("unfavoriteSelectedBtn").addEventListener("click", () => bulkUpdate("unfavorite"));
$("renameSelectedBtn").addEventListener("click", () => {
  if (!selectedFiles.size) {
    showToast("Select at least one file to rename");
    return;
  }
  openConfirm(
    "Batch rename",
    "Use {category}, {date}, {index}, and {original_name}. The original extension is preserved.",
    "pattern",
    async pattern => {
      if (!pattern) return showToast("Enter a rename pattern");
      try {
        const response = await fetch("/api/files/batch-rename", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
          },
          body: JSON.stringify({ paths: [...selectedFiles], pattern })
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Could not rename files");
        showToast(data.message);
        selectedFiles.clear();
        await Promise.all([loadFiles(), loadStats()]);
      } catch (error) {
        showToast(error.message);
      }
    }
  );
});
$("moveSelectedBtn").addEventListener("click", () => {
  if (!folders.length) {
    showToast("Create a folder before moving files");
    navigate("folders");
    return;
  }
  openConfirm("Move files", "Move the selected files into this folder. Existing files will not be overwritten.", "folder", value => value && bulkUpdate("move", value));
});
$("trashSelectedBtn").addEventListener("click", () => openConfirm(
  "Move to trash",
  "The selected files can be restored later from Trash.",
  null,
  () => bulkUpdate("trash")
));
$("tagSelectedBtn").addEventListener("click", () => openConfirm(
  "Add tag",
  "A custom tag will be added to every selected file.",
  "tag",
  value => value ? bulkUpdate("add_tag", value) : showToast("Enter a tag name")
));
$("collectionSelectedBtn").addEventListener("click", () => openConfirm(
  "Add to collection",
  "Move the selected files into a named collection.",
  "collection",
  value => value ? bulkUpdate("collection", value) : showToast("Enter a collection name")
));
$("confirmCancelBtn").addEventListener("click", () => { confirmAction = null; $("confirmModal").hidden = true; });
$("confirmApplyBtn").addEventListener("click", () => {
  const input = $("confirmModalField").querySelector("input, select");
  const value = input ? (input.tagName === "SELECT" ? input.value : input.value.trim()) : null;
  const callback = confirmAction;
  confirmAction = null;
  $("confirmModal").hidden = true;
  if (callback) callback(value);
});
$("closePreviewModal").addEventListener("click", () => { $("filePreviewModal").hidden = true; lastPreviewFile = null; });
$("filePreviewModal").addEventListener("click", event => { if (event.target === $("filePreviewModal")) { $("filePreviewModal").hidden = true; lastPreviewFile = null; } });
$("previewFavoriteBtn").addEventListener("click", () => {
  if (!lastPreviewFile) return;
  selectedFiles = new Set([lastPreviewFile.relative_path]);
  bulkUpdate(lastPreviewFile.favorite ? "unfavorite" : "favorite").then(() => { $("filePreviewModal").hidden = true; });
});
$("previewShareBtn").addEventListener("click", () => openShareDialog());
$("previewVersionsBtn").addEventListener("click", () => openVersionHistory());
$("closeShareModal").addEventListener("click", () => { $("shareModal").hidden = true; shareTarget = null; });
$("shareModal").addEventListener("click", event => {
  if (event.target === $("shareModal")) $("closeShareModal").click();
});
$("shareForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!shareTarget) return;
  const button = $("createShareBtn");
  button.disabled = true;
  try {
    const response = await fetch("/api/shares", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify({
        path: shareTarget.relative_path,
        expires_in_days: Number($("shareExpiry").value),
        password: $("sharePassword").value
      })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not create a share link");
    $("shareUrl").value = data.url;
    $("shareResult").hidden = false;
    $("sharePassword").value = "";
    showToast("Secure share link created. Copy it now; it is only shown once.");
    await loadShares();
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
});
$("copyShareBtn").addEventListener("click", async () => {
  const url = $("shareUrl").value;
  try {
    await navigator.clipboard.writeText(url);
    showToast("Share link copied.");
  } catch {
    $("shareUrl").select();
    showToast("Copy the selected link.");
  }
});
$("closeVersionModal").addEventListener("click", () => { $("versionModal").hidden = true; versionTarget = null; });
$("versionModal").addEventListener("click", event => {
  if (event.target === $("versionModal")) $("closeVersionModal").click();
});
$("versionUploadForm").addEventListener("submit", async event => {
  event.preventDefault();
  if (!versionTarget || !$("versionFile").files.length) return;
  const form = new FormData();
  form.append("path", versionTarget.relative_path);
  form.append("file", $("versionFile").files[0]);
  const button = $("uploadVersionBtn");
  button.disabled = true;
  try {
    const response = await fetch("/api/files/versions", {
      method: "POST",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" },
      body: form
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not save this file version");
    $("versionFile").value = "";
    showToast(data.message);
    await Promise.all([loadVersionHistory(), loadFiles(), loadStats()]);
    const refreshed = organizedFiles.find(file => file.relative_path === versionTarget.relative_path);
    if (refreshed) {
      versionTarget = refreshed;
      lastPreviewFile = refreshed;
    }
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
  }
});
$("folderCreateForm").addEventListener("submit", async event => {
  event.preventDefault();
  const input = $("newFolderName");
  try {
    const response = await fetch("/api/folders", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || ""
      },
      body: JSON.stringify({ name: input.value })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "Could not create folder");
    input.value = "";
    showToast(data.message);
    await Promise.all([loadFolders(), loadStats()]);
  } catch (error) {
    showToast(error.message);
  }
});
window.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (!$("filePreviewModal").hidden) $("closePreviewModal").click();
    if (!$("confirmModal").hidden) $("confirmCancelBtn").click();
    if (!$("shareModal").hidden) $("closeShareModal").click();
    if (!$("versionModal").hidden) $("closeVersionModal").click();
  }
});

$("profileButton")?.addEventListener("click", () => window.location.assign("/profile"));
$("topbarProfileButton")?.addEventListener("click", () => window.location.assign("/profile"));
$("welcomeUploadBtn")?.addEventListener("click", () => {
  navigate("organize");
  setTimeout(() => $("fileInput").click(), 0);
});
$("sidebarLogoutBtn")?.addEventListener("click", async () => {
  try {
    const response = await fetch("/api/auth/logout", {
      method: "POST",
      headers: { "X-CSRF-Token": document.querySelector('meta[name="csrf-token"]')?.content || "" }
    });
    const data = await response.json();
    window.location.assign(data.redirect || "/signin");
  } catch {
    showToast("Unable to log out. Please try again.");
  }
});

$("duplicateSetting").addEventListener("change", event => {
  const action = event.target.checked ? "skip" : "keep";
  localStorage.setItem("fileflow-duplicate-action", action);
  $("duplicateAction").value = action;
});
$("duplicateAction").addEventListener("change", event => {
  localStorage.setItem("fileflow-duplicate-action", event.target.value);
  $("duplicateSetting").checked = event.target.value === "skip";
});
$("viewSetting").addEventListener("change", event => { localStorage.setItem("fileflow-grid-view", String(event.target.checked)); if(event.target.checked) $("gridViewBtn").click(); else $("listViewBtn").click(); });
$("resetSettingsBtn").addEventListener("click", () => {
  localStorage.removeItem("fileflow-theme"); localStorage.removeItem("fileflow-duplicates"); localStorage.removeItem("fileflow-duplicate-action"); localStorage.removeItem("fileflow-grid-view");
  applyTheme("dark"); $("duplicateSetting").checked=false; $("viewSetting").checked=true; $("duplicateAction").value="keep"; showToast("Settings reset");
});

window.addEventListener("scroll", () => $("backToTop").classList.toggle("show", window.scrollY > 400));
$("backToTop").addEventListener("click", () => window.scrollTo({top:0,behavior:"smooth"}));

const savedTheme = localStorage.getItem("fileflow-theme") || "dark";
applyTheme(savedTheme);
const savedDuplicatePreference = localStorage.getItem("fileflow-duplicate-action");
const duplicatePreference = ["keep", "skip", "quarantine"].includes(savedDuplicatePreference)
  ? savedDuplicatePreference
  : (localStorage.getItem("fileflow-duplicates") === "true" ? "skip" : "keep");
$("duplicateAction").value = duplicatePreference;
$("duplicateSetting").checked = duplicatePreference === "skip";
const gridPreference = localStorage.getItem("fileflow-grid-view");
$("viewSetting").checked = gridPreference !== "false";

Promise.all([loadStats(), loadFiles(), loadFolders(), loadTrash(), loadRules()]);
