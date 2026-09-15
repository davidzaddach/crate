const state = {
  view: "library",
  tracks: [],
  selectedId: null,
  filters: { bpm_min: "", bpm_max: "", key: "", genre: "", mood: "", format: "", favorite: false },
  filterOptions: { keys: [], genres: [], moods: [] },
  importPoll: null,
  playing: false,
  albums: [],
  activeAlbum: null,
  currentAlbumId: null,
  currentAlbum: null,
  modalTrackId: null,
  hasTracks: false,
  openDropdown: null,
  sortBy: "display_name",
  sortDir: "asc",
};

const $ = (id) => document.getElementById(id);
const ALBUM_TRACK_PREFIX = "crate-album-track:";
const FORMAT_OPTIONS = [
  { value: "", label: "All" },
  { value: "wav", label: "WAV" },
  { value: "mp3", label: "MP3" },
];

function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return "0:00";
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return `${m}:${String(s).padStart(2, "0")}`;
}

function padPosition(n) {
  return String(n).padStart(2, "0");
}

function showError(el, message) {
  if (!message) { el.classList.add("hidden"); el.textContent = ""; return; }
  el.textContent = message;
  el.classList.remove("hidden");
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.add("hidden"), 2800);
}

async function api(method, ...args) {
  return await window.pywebview.api[method](...args);
}

// --- Navigation ---

function switchView(view) {
  state.view = view;
  $("nav-library").classList.toggle("active", view === "library");
  $("nav-albums").classList.toggle("active", view === "albums");
  closeAllDropdowns();
  updateMainView();
  if (view === "albums") {
    $("result-count").textContent = "";
    loadAlbums();
  } else if (state.hasTracks) {
    loadTracks();
  }
}

function updateMainView() {
  const { view, hasTracks } = state;
  $("empty-state").classList.toggle("hidden", hasTracks || view === "albums");
  $("library-view").classList.toggle("hidden", view !== "library" || !hasTracks);
  $("albums-view").classList.toggle("hidden", view !== "albums");
}

function updateResultCount(total) {
  if (state.view !== "library") return;
  $("result-count").textContent = total === 1 ? "1 beat" : `${total} beats`;
}

function showAlbumsView() {
  if (state.view === "albums") return;
  switchView("albums");
}

// --- Player ---

async function playTrack(trackId) {
  try {
    const track = await api("get_track", trackId);
    if (!track) return;
    $("player-track").textContent = track.display_name;
    const audio = $("audio");
    audio.src = track.audio_url;
    audio.load();
    $("play-btn").disabled = false;
    $("seek").disabled = false;
    state.playing = false;
    $("play-btn").textContent = "▶";
  } catch (err) {
    console.error(err);
  }
}

async function selectTrack(trackId) {
  state.selectedId = trackId;
  if (state.view === "library") renderTracks();
  await playTrack(trackId);
}

function bindPlayer() {
  const audio = $("audio");
  const playBtn = $("play-btn");
  const seek = $("seek");
  const volume = $("volume");

  playBtn.addEventListener("click", () => {
    if (!audio.src) return;
    if (audio.paused) { audio.play(); state.playing = true; playBtn.textContent = "⏸"; }
    else { audio.pause(); state.playing = false; playBtn.textContent = "▶"; }
  });

  audio.addEventListener("timeupdate", () => {
    if (!audio.duration) return;
    seek.value = (audio.currentTime / audio.duration) * 100;
    $("time-display").textContent = `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`;
  });

  seek.addEventListener("input", () => {
    if (!audio.duration) return;
    audio.currentTime = (seek.value / 100) * audio.duration;
  });

  volume.addEventListener("input", () => { audio.volume = volume.value / 100; });
  audio.volume = volume.value / 100;
  audio.addEventListener("ended", () => { state.playing = false; playBtn.textContent = "▶"; });
}

// --- Library ---

function renderChips(containerId, items, activeValue, filterKey) {
  const container = $(containerId);
  container.innerHTML = "";
  items.forEach((item) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip" + (state.filters[filterKey] === item ? " active" : "");
    btn.textContent = item;
    btn.addEventListener("click", () => {
      state.filters[filterKey] = state.filters[filterKey] === item ? "" : item;
      renderChips(containerId, items, state.filters[filterKey], filterKey);
      loadTracks();
    });
    container.appendChild(btn);
  });
}

function renderFilterOptions() {
  const keySelect = $("filter-key");
  keySelect.innerHTML = '<option value="">Any key</option>';
  state.filterOptions.keys.forEach((key) => {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = key;
    keySelect.appendChild(opt);
  });
  keySelect.value = state.filters.key;
  renderFormatChips();
  renderChips("genre-chips", state.filterOptions.genres, state.filters.genre, "genre");
  renderChips("mood-chips", state.filterOptions.moods, state.filters.mood, "mood");
}

function renderFormatChips() {
  const container = $("format-chips");
  container.innerHTML = "";
  FORMAT_OPTIONS.forEach(({ value, label }) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip" + (state.filters.format === value ? " active" : "");
    btn.textContent = label;
    btn.addEventListener("click", () => {
      state.filters.format = value;
      renderFormatChips();
      loadTracks();
    });
    container.appendChild(btn);
  });
}

function addButtonLabel() {
  if (state.activeAlbum) return `+ Add to “${state.activeAlbum.label}”`;
  return "+ Add to Tracklist";
}

function closeAllDropdowns() {
  document.querySelectorAll(".add-dropdown").forEach((el) => el.classList.add("hidden"));
  state.openDropdown = null;
}

function buildAddSplitButton(track) {
  const wrap = document.createElement("div");
  wrap.className = "add-split";

  const main = document.createElement("button");
  main.type = "button";
  main.className = "add-main";
  main.textContent = addButtonLabel();
  main.addEventListener("click", async (e) => {
    e.stopPropagation();
    await quickAddToTracklist(track);
  });

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "add-menu-btn";
  menuBtn.textContent = "▾";
  menuBtn.title = "Choose album or position";
  menuBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    closeAllDropdowns();
    const dropdown = wrap.querySelector(".add-dropdown");
    dropdown.classList.toggle("hidden");
    if (!dropdown.classList.contains("hidden")) {
      state.openDropdown = dropdown;
      await renderAddDropdown(dropdown, track);
    }
  });

  const dropdown = document.createElement("div");
  dropdown.className = "add-dropdown hidden";

  wrap.appendChild(main);
  wrap.appendChild(menuBtn);
  wrap.appendChild(dropdown);
  return wrap;
}

async function renderAddDropdown(dropdown, track) {
  const albums = await api("list_albums");
  dropdown.innerHTML = "";

  if (!albums.length) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dropdown-item";
    btn.textContent = "Create new album…";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCreateAlbumModal(track);
    });
    dropdown.appendChild(btn);
    return;
  }

  albums.forEach((album) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dropdown-item" + (state.activeAlbum?.id === album.id ? " active" : "");
    btn.innerHTML = `${album.label}<span>${album.track_count} tracks</span>`;
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const posSelect = dropdown.querySelector(".dropdown-pos-select");
      const pos = posSelect?.value ? parseInt(posSelect.value, 10) : null;
      await addTrackToAlbum(track.id, album.id, pos);
      closeAllDropdowns();
    });
    dropdown.appendChild(btn);
  });

  const newBtn = document.createElement("button");
  newBtn.type = "button";
  newBtn.className = "dropdown-item";
  newBtn.textContent = "Create new album…";
  newBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    openCreateAlbumModal(track);
  });
  dropdown.appendChild(newBtn);

  const posWrap = document.createElement("div");
  posWrap.className = "dropdown-position";
  posWrap.innerHTML = `
    <label>Position</label>
    <select class="dropdown-pos-select">
      <option value="">End of tracklist</option>
    </select>
  `;
  const select = posWrap.querySelector("select");
  const active = state.activeAlbum;
  if (active) {
    const album = albums.find((a) => a.id === active.id) || active;
    for (let i = 1; i <= (album.track_count || 0) + 1; i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = i === (album.track_count || 0) + 1 ? `${i} (end)` : String(i);
      select.appendChild(opt);
    }
  }
  dropdown.appendChild(posWrap);
}

async function quickAddToTracklist(track) {
  if (!state.activeAlbum) {
    const albums = await api("list_albums");
    if (!albums.length) {
      openCreateAlbumModal(track);
      return;
    }
    await addTrackToAlbum(track.id, albums[0].id);
    return;
  }
  await addTrackToAlbum(track.id, state.activeAlbum.id);
}

async function addTrackToAlbum(trackId, albumId, position = null) {
  const res = await api("add_to_tracklist", albumId, trackId, position);
  if (!res.ok) {
    showToast(res.error || "Could not add track");
    return;
  }
  if (res.already_exists) {
    showToast(`Already in ${res.album_label}`);
    return;
  }
  state.activeAlbum = { id: albumId, label: res.album_label };
  showToast(`Added to ${res.album_label}`);
  if (state.view === "albums" && state.currentAlbumId === albumId) {
    await loadAlbumDetail(albumId);
  }
}

function renderTracks() {
  const tbody = $("track-table-body");
  tbody.innerHTML = "";
  state.tracks.forEach((track) => {
    const tr = document.createElement("tr");
    tr.className = track.id === state.selectedId ? "selected" : "";

    const playTd = document.createElement("td");
    playTd.className = "col-play";
    const playBtn = document.createElement("button");
    playBtn.className = "btn-row-play";
    playBtn.textContent = "▶";
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      selectTrack(track.id);
    });
    playTd.appendChild(playBtn);

    const nameTd = document.createElement("td");
    nameTd.className = "col-name";
    nameTd.textContent = track.display_name;
    nameTd.addEventListener("click", () => selectTrack(track.id));

    const meta = [track.bpm || "—", track.key || "—", track.genre || "—", track.mood || "—"];
    const metaTds = meta.map((text) => {
      const td = document.createElement("td");
      td.textContent = text;
      td.addEventListener("click", () => selectTrack(track.id));
      return td;
    });

    const dateTd = document.createElement("td");
    dateTd.className = "col-date";
    dateTd.textContent = track.created_date || "—";
    dateTd.addEventListener("click", () => selectTrack(track.id));

    const starTd = document.createElement("td");
    starTd.className = "col-star";
    const star = document.createElement("button");
    star.className = "star" + (track.favorite ? " active" : "");
    star.textContent = track.favorite ? "★" : "☆";
    star.addEventListener("click", async (e) => {
      e.stopPropagation();
      const res = await api("toggle_favorite", track.id);
      if (res.ok) {
        track.favorite = res.favorite;
        star.className = "star" + (track.favorite ? " active" : "");
        star.textContent = track.favorite ? "★" : "☆";
      }
    });
    starTd.appendChild(star);

    const addTd = document.createElement("td");
    addTd.className = "col-add";
    addTd.appendChild(buildAddSplitButton(track));

    tr.appendChild(playTd);
    tr.appendChild(nameTd);
    metaTds.forEach((td) => tr.appendChild(td));
    tr.appendChild(dateTd);
    tr.appendChild(starTd);
    tr.appendChild(addTd);
    tbody.appendChild(tr);
  });
}

async function loadTracks() {
  showError($("library-error"), null);
  try {
    const payload = await api("get_tracks", {
      bpm_min: state.filters.bpm_min || null,
      bpm_max: state.filters.bpm_max || null,
      key: state.filters.key || null,
      genre: state.filters.genre || null,
      mood: state.filters.mood || null,
      format: state.filters.format || null,
      favorite: state.filters.favorite,
      sort_by: state.sortBy,
      sort_dir: state.sortDir,
    });
    state.tracks = payload.tracks;
    updateResultCount(payload.total);
    renderTracks();
  } catch (err) {
    showError($("library-error"), `Could not load tracks: ${err}`);
  }
}

function clearFilters() {
  state.filters = { bpm_min: "", bpm_max: "", key: "", genre: "", mood: "", format: "", favorite: false };
  $("bpm-min").value = "";
  $("bpm-max").value = "";
  $("filter-key").value = "";
  $("filter-favorite").checked = false;
  renderFilterOptions();
  loadTracks();
}

// --- Import ---

async function startImport(folderPath) {
  showError($("import-error"), null);
  $("import-done").classList.add("hidden");
  $("import-progress").classList.remove("hidden");
  const res = await api("start_import", folderPath, false);
  if (!res.ok) { showError($("import-error"), res.error || "Import failed"); return; }
  if (state.importPoll) clearInterval(state.importPoll);
  state.importPoll = setInterval(pollImport, 400);
}

async function pollImport() {
  const status = await api("get_import_status");
  const total = status.total || 1;
  $("import-bar").style.width = `${Math.round((status.done / total) * 100)}%`;
  $("import-current").textContent = status.current || "Preparing…";
  $("import-meta").textContent = `${status.done} / ${status.total}`;
  if (status.error) { clearInterval(state.importPoll); showError($("import-error"), status.error); return; }
  if (status.complete && !status.running) {
    clearInterval(state.importPoll);
    const stats = status.stats || {};
    $("import-done").textContent = `Done — ${stats.imported || 0} imported, ${stats.skipped || 0} skipped`;
    $("import-done").classList.remove("hidden");
    await initApp();
  }
}

async function chooseFolderAndImport() {
  const folder = await api("choose_folder");
  if (!folder) return;
  $("import-progress").classList.remove("hidden");
  await startImport(folder);
}

async function promptInitialFolder() {
  const folder = await api("choose_folder");
  if (!folder) return;
  $("import-progress").classList.remove("hidden");
  await startImport(folder);
}

// --- Create album modal ---

function openCreateAlbumModal(track) {
  state.modalTrackId = track.id;
  $("modal-title").textContent = "Create album";
  $("modal-track-name").textContent = track.display_name;
  $("modal-album-name").value = "";
  $("modal-album-artist").value = "";
  showError($("modal-error"), null);
  closeAllDropdowns();
  $("modal-overlay").classList.remove("hidden");
}

function closeModal() {
  $("modal-overlay").classList.add("hidden");
  state.modalTrackId = null;
}

async function confirmCreateAlbum() {
  showError($("modal-error"), null);
  const name = $("modal-album-name").value.trim();
  if (!name) { showError($("modal-error"), "Album name required"); return; }
  const artist = $("modal-album-artist").value.trim();
  const created = await api("create_album", name, artist);
  if (!created.id) { showError($("modal-error"), created.error || "Could not create album"); return; }
  if (state.modalTrackId) {
    await addTrackToAlbum(state.modalTrackId, created.id);
  }
  closeModal();
  if (state.view === "albums") await loadAlbumDetail(created.id);
}

// --- Albums ---

async function loadAlbums() {
  state.albums = await api("list_albums");
  renderAlbumList();
  if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
}

function renderAlbumList() {
  const list = $("album-list");
  list.innerHTML = "";
  if (state.albums.length === 0) {
    list.innerHTML = '<p class="muted" style="padding:8px">No albums yet</p>';
    return;
  }
  state.albums.forEach((album) => {
    const btn = document.createElement("button");
    btn.className = "album-list-item" + (album.id === state.currentAlbumId ? " active" : "");
    btn.innerHTML = `${album.label}<span>${album.track_count} track${album.track_count === 1 ? "" : "s"}</span>`;
    btn.addEventListener("click", () => loadAlbumDetail(album.id));
    list.appendChild(btn);
  });
}

async function loadAlbumDetail(albumId) {
  showAlbumsView();
  state.currentAlbumId = albumId;
  await api("set_active_album", albumId);
  const album = await api("get_album", albumId);
  if (!album) return;
  state.currentAlbum = album;
  state.activeAlbum = { id: album.id, label: album.label };

  $("album-empty").classList.add("hidden");
  $("album-detail").classList.remove("hidden");
  $("album-name").value = album.name;
  $("album-artist").value = album.artist || "";
  $("album-notes").value = album.notes || "";

  renderAlbumList();
  renderAlbumTracklist();
  if (state.view === "library") renderTracks();
}

const albumDrag = { row: null, id: null, saved: false };

function clearAlbumDropTargets() {
  document.querySelectorAll(".album-track-row.drop-target").forEach((el) => el.classList.remove("drop-target"));
}

function moveAlbumDragRow(target, after) {
  const row = albumDrag.row;
  if (!row || !target || target === row) return;
  if (after) {
    if (target.nextElementSibling !== row) target.after(row);
  } else if (target.previousElementSibling !== row) {
    target.before(row);
  }
}

async function persistAlbumTrackOrder() {
  const container = $("album-tracklist");
  const ids = [...container.querySelectorAll(".album-track-row")]
    .map((el) => parseInt(el.dataset.id, 10))
    .filter(Boolean);
  if (!state.currentAlbumId || !ids.length) return false;
  const res = await api("reorder_tracklist", state.currentAlbumId, ids);
  if (res.ok) await loadAlbumDetail(state.currentAlbumId);
  return !!res.ok;
}

function initAlbumTracklistDnd() {
  const container = $("album-tracklist");

  container.addEventListener("dragstart", (e) => {
    if (e.target.closest("button, input, select, a")) {
      e.preventDefault();
      return;
    }
    const row = e.target.closest(".album-track-row");
    if (!row) {
      e.preventDefault();
      return;
    }

    albumDrag.row = row;
    albumDrag.id = parseInt(row.dataset.id, 10);
    albumDrag.saved = false;
    row.classList.add("dragging");
    container.classList.add("is-dragging");

    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", `${ALBUM_TRACK_PREFIX}${albumDrag.id}`);

    const ghost = row.cloneNode(true);
    ghost.classList.add("album-track-ghost");
    ghost.style.width = `${row.offsetWidth}px`;
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 24, row.offsetHeight / 2);
    requestAnimationFrame(() => ghost.remove());
  });

  container.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!albumDrag.row) return;

    clearAlbumDropTargets();
    const target = e.target.closest(".album-track-row");

    if (!target) {
      if (container.lastElementChild !== albumDrag.row) {
        container.appendChild(albumDrag.row);
      }
      return;
    }

    if (target !== albumDrag.row) target.classList.add("drop-target");

    const rect = target.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    moveAlbumDragRow(target, after);
  });

  container.addEventListener("drop", async (e) => {
    e.preventDefault();
    clearAlbumDropTargets();
    if (!albumDrag.row) return;
    albumDrag.saved = await persistAlbumTrackOrder();
  });

  container.addEventListener("dragend", async () => {
    container.classList.remove("is-dragging");
    clearAlbumDropTargets();
    if (albumDrag.row) albumDrag.row.classList.remove("dragging");
    if (!albumDrag.saved && albumDrag.id) {
      await loadAlbumDetail(state.currentAlbumId);
    }
    albumDrag.row = null;
    albumDrag.id = null;
    albumDrag.saved = false;
  });
}

function renderAlbumTracklist() {
  const container = $("album-tracklist");
  const album = state.currentAlbum;
  const tracks = album?.tracks || [];
  container.innerHTML = "";

  if (!tracks.length) {
    container.innerHTML = '<p class="muted album-tracklist-empty">No tracks yet. Add beats from the Library with Add to Tracklist.</p>';
    return;
  }

  tracks.forEach((track) => {
    const row = document.createElement("div");
    row.className = "album-track-row";
    row.dataset.id = track.album_track_id;

    row.innerHTML = `
      <span class="drag-handle" title="Drag to reorder">⋮⋮</span>
      <span class="album-track-pos">${padPosition(track.position)}</span>
      <div class="album-track-info">
        <div class="album-track-name">${track.display_name}</div>
        <div class="album-track-meta">${track.bpm || "—"} BPM · ${track.key || "—"} · ${track.genre || "—"} · ${track.mood || "—"}</div>
      </div>
      <div class="album-track-actions">
        <button class="btn-play">▶</button>
        <button class="btn-remove">Remove</button>
      </div>
    `;

    row.querySelector(".btn-play").addEventListener("click", () => playTrack(track.id));
    row.querySelector(".btn-remove").addEventListener("click", async () => {
      await api("remove_from_tracklist", track.album_track_id);
      await loadAlbumDetail(state.currentAlbumId);
    });

    row.draggable = true;
    container.appendChild(row);
  });
}

async function createNewAlbum() {
  const name = prompt("Album name:");
  if (!name || !name.trim()) return;
  const artist = prompt("Artist (optional):", "") || "";
  const album = await api("create_album", name.trim(), artist);
  if (album.id) await loadAlbumDetail(album.id);
}

let albumSaveTimer = null;
function bindAlbumFields() {
  const save = () => {
    if (!state.currentAlbumId) return;
    clearTimeout(albumSaveTimer);
    albumSaveTimer = setTimeout(async () => {
      await api("update_album", state.currentAlbumId,
        $("album-name").value,
        $("album-artist").value,
        $("album-notes").value
      );
      await loadAlbums();
    }, 500);
  };
  $("album-name").addEventListener("input", save);
  $("album-artist").addEventListener("input", save);
  $("album-notes").addEventListener("input", save);
}

// --- Init ---

async function initApp() {
  const appState = await api("get_app_state");
  state.hasTracks = !appState.empty;
  state.activeAlbum = appState.active_album;
  updateMainView();
  if (state.hasTracks) {
    state.filterOptions = await api("get_filter_options");
    renderFilterOptions();
  } else {
    renderFormatChips();
  }
  if (state.view === "albums") await loadAlbums();
  else if (state.hasTracks) await loadTracks();
  return appState;
}

function updateSortHeaders() {
  document.querySelectorAll("thead th.sortable").forEach((th) => {
    const column = th.dataset.sort;
    const active = column === state.sortBy;
    th.classList.toggle("sort-active", active);
    const arrow = active ? (state.sortDir === "asc" ? " ↑" : " ↓") : "";
    const label = column === "file_mtime" ? "Date" : "Track Name";
    th.textContent = label + arrow;
  });
}

function setSort(column) {
  if (state.sortBy === column) {
    state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
  } else {
    state.sortBy = column;
    state.sortDir = column === "file_mtime" ? "desc" : "asc";
  }
  updateSortHeaders();
  loadTracks();
}

function bindSortHeaders() {
  document.querySelectorAll("thead th.sortable").forEach((th) => {
    th.addEventListener("click", () => setSort(th.dataset.sort));
  });
  updateSortHeaders();
}

function bindFilters() {
  $("bpm-min").addEventListener("change", (e) => { state.filters.bpm_min = e.target.value; loadTracks(); });
  $("bpm-max").addEventListener("change", (e) => { state.filters.bpm_max = e.target.value; loadTracks(); });
  $("filter-key").addEventListener("change", (e) => { state.filters.key = e.target.value; loadTracks(); });
  $("filter-favorite").addEventListener("change", (e) => { state.filters.favorite = e.target.checked; loadTracks(); });
  $("clear-filters").addEventListener("click", clearFilters);
}

window.addEventListener("pywebviewready", async () => {
  bindPlayer();
  bindSortHeaders();
  bindFilters();
  bindAlbumFields();
  initAlbumTracklistDnd();
  $("choose-folder-btn").addEventListener("click", chooseFolderAndImport);
  $("import-more-btn").addEventListener("click", chooseFolderAndImport);
  $("nav-library").addEventListener("click", () => switchView("library"));
  $("nav-albums").addEventListener("click", () => switchView("albums"));
  $("new-album-btn").addEventListener("click", createNewAlbum);
  $("modal-cancel").addEventListener("click", closeModal);
  $("modal-confirm").addEventListener("click", confirmCreateAlbum);
  $("modal-overlay").addEventListener("click", (e) => { if (e.target === $("modal-overlay")) closeModal(); });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".add-split")) closeAllDropdowns();
  });
  const appState = await initApp();
  if (appState.needs_folder_prompt) {
    await promptInitialFolder();
  }
});
