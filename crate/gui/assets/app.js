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
  modalTrackIds: [],
  selectedTrackIds: new Set(),
  lastSelectedIndex: null,
  hasTracks: false,
  openDropdown: null,
  sortBy: "display_name",
  sortDir: "asc",
  undo: null,
  toastTimer: null,
};

const dragSelect = {
  active: false,
  dragged: false,
  startIndex: null,
  startY: 0,
  additive: false,
  anchorIds: null,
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

function displayTrackTitle(name) {
  return name.replace(/\.(wav|mp3|flac|aiff|aif|m4a|ogg|aac|opus)$/i, "");
}

function showError(el, message) {
  if (!message) { el.classList.add("hidden"); el.textContent = ""; return; }
  el.textContent = message;
  el.classList.remove("hidden");
}

function hideToast() {
  clearTimeout(state.toastTimer);
  $("toast").classList.add("hidden");
}

function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => hideToast(), 2800);
}

function updateUndoButton() {
  const btn = $("undo-btn");
  if (!btn) return;
  btn.classList.toggle("hidden", !state.undo);
  btn.title = state.undo ? `Undo: ${state.undo.label} (⌘Z)` : "Undo (⌘Z)";
}

function setUndoAction(label, run) {
  state.undo = { label, run };
  updateUndoButton();
}

function clearUndoAction() {
  state.undo = null;
  updateUndoButton();
}

async function performUndo() {
  const action = state.undo;
  if (!action) return;
  clearUndoAction();
  hideToast();
  try {
    await action.run();
  } catch (err) {
    console.error(err);
    showToast("Could not undo");
  }
}

function showUndoToast(message, undoFn, undoLabel = "Undo") {
  setUndoAction(message, undoFn);
  const toast = $("toast");
  toast.innerHTML = "";
  const text = document.createElement("span");
  text.textContent = message;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "btn btn-ghost btn-small toast-undo";
  btn.textContent = undoLabel;
  btn.addEventListener("click", () => { void performUndo(); });
  toast.append(text, btn);
  toast.classList.remove("hidden");
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => hideToast(), 8000);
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
  scheduleSaveSettings();
  if (view === "albums") {
    $("result-count").textContent = "";
    loadAlbums();
  } else if (state.hasTracks) {
    loadTracks();
  }
  updateTransportButtons();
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

function getPlaybackQueue() {
  if (state.view === "albums" && state.currentAlbum?.tracks?.length) {
    return state.currentAlbum.tracks.map((track) => track.id);
  }
  return state.tracks.map((track) => track.id);
}

function updateTransportButtons() {
  const queue = getPlaybackQueue();
  const idx = state.selectedId ? queue.indexOf(state.selectedId) : -1;
  const prevBtn = $("prev-btn");
  const nextBtn = $("next-btn");
  if (!prevBtn || !nextBtn) return;
  const hasTrack = idx >= 0;
  prevBtn.disabled = !hasTrack || idx <= 0;
  nextBtn.disabled = !hasTrack || idx >= queue.length - 1;
}

async function playAdjacent(delta) {
  const queue = getPlaybackQueue();
  if (!queue.length) return;
  let idx = state.selectedId ? queue.indexOf(state.selectedId) : -1;
  if (idx < 0) {
    idx = delta > 0 ? 0 : queue.length - 1;
  } else {
    idx += delta;
  }
  if (idx < 0 || idx >= queue.length) return;
  await selectTrack(queue[idx], { autoplay: true });
}

function waitForAudioReady(audio) {
  if (audio.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onReady = () => {
      audio.removeEventListener("canplay", onReady);
      audio.removeEventListener("error", onError);
      resolve();
    };
    const onError = () => {
      audio.removeEventListener("canplay", onReady);
      audio.removeEventListener("error", onError);
      reject(new Error("Audio load failed"));
    };
    audio.addEventListener("canplay", onReady);
    audio.addEventListener("error", onError);
  });
}

async function playTrack(trackId, { autoplay = false } = {}) {
  try {
    const audio = $("audio");
    const isSameTrack = state.selectedId === trackId && audio.src.includes(`/audio/${trackId}`);
    if (isSameTrack) {
      updateTransportButtons();
      updateRowClasses();
      scheduleSaveSettings();
      if (autoplay && audio.paused) {
        await waitForAudioReady(audio);
        await audio.play();
        state.playing = true;
        $("play-btn").textContent = "⏸";
      }
      return;
    }

    const track = await api("get_track", trackId);
    if (!track) return;
    state.selectedId = trackId;
    $("player-track").textContent = track.display_name;
    audio.src = track.audio_url;
    audio.load();
    $("play-btn").disabled = false;
    $("seek").disabled = false;
    updateTransportButtons();
    updateRowClasses();
    scheduleSaveSettings();
    if (!autoplay) {
      state.playing = false;
      $("play-btn").textContent = "▶";
      return;
    }
    await waitForAudioReady(audio);
    await audio.play();
    state.playing = true;
    $("play-btn").textContent = "⏸";
  } catch (err) {
    console.error(err);
    state.playing = false;
    $("play-btn").textContent = "▶";
  }
}

async function selectTrack(trackId, { autoplay = true } = {}) {
  state.selectedId = trackId;
  const index = state.tracks.findIndex((track) => track.id === trackId);
  if (index >= 0) state.lastSelectedIndex = index;
  updateRowClasses();
  await playTrack(trackId, { autoplay });
}

function bindPlayer() {
  const audio = $("audio");
  const playBtn = $("play-btn");
  const prevBtn = $("prev-btn");
  const nextBtn = $("next-btn");
  const seek = $("seek");
  const volume = $("volume");

  prevBtn.addEventListener("click", () => { void playAdjacent(-1); });
  nextBtn.addEventListener("click", () => { void playAdjacent(1); });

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

  volume.addEventListener("input", () => {
    audio.volume = volume.value / 100;
    scheduleSaveSettings();
  });
  audio.volume = volume.value / 100;
  audio.addEventListener("ended", () => {
    const queue = getPlaybackQueue();
    const idx = state.selectedId ? queue.indexOf(state.selectedId) : -1;
    if (idx >= 0 && idx < queue.length - 1) {
      void selectTrack(queue[idx + 1], { autoplay: true });
      return;
    }
    state.playing = false;
    playBtn.textContent = "▶";
  });
}

let saveSettingsTimer = null;

const SIDEBAR_WIDTH_DEFAULT = 260;
const SIDEBAR_WIDTH_MIN = 180;
const SIDEBAR_WIDTH_MAX = 520;

function clampSidebarWidth(width) {
  return Math.min(SIDEBAR_WIDTH_MAX, Math.max(SIDEBAR_WIDTH_MIN, width));
}

function getSidebarWidth() {
  const mainView = $("library-view");
  if (!mainView) return SIDEBAR_WIDTH_DEFAULT;
  const raw = getComputedStyle(mainView).getPropertyValue("--filter-sidebar-width");
  const parsed = parseInt(raw, 10);
  return clampSidebarWidth(Number.isFinite(parsed) ? parsed : SIDEBAR_WIDTH_DEFAULT);
}

function setSidebarWidth(width) {
  const mainView = $("library-view");
  if (!mainView) return;
  mainView.style.setProperty("--filter-sidebar-width", `${clampSidebarWidth(width)}px`);
}

function collectGuiSettings() {
  return {
    view: state.view,
    filters: state.filters,
    sort_by: state.sortBy,
    sort_dir: state.sortDir,
    volume: $("volume")?.value ?? "85",
    current_album_id: state.currentAlbumId,
    selected_id: state.selectedId,
    sidebar_width: getSidebarWidth(),
  };
}

function scheduleSaveSettings() {
  clearTimeout(saveSettingsTimer);
  saveSettingsTimer = setTimeout(() => {
    void api("save_gui_settings", collectGuiSettings());
  }, 250);
}

function applyGuiSettings(settings) {
  if (!settings || typeof settings !== "object") return;
  if (settings.view === "library" || settings.view === "albums") {
    state.view = settings.view;
  }
  if (settings.filters && typeof settings.filters === "object") {
    state.filters = {
      bpm_min: settings.filters.bpm_min ?? "",
      bpm_max: settings.filters.bpm_max ?? "",
      key: settings.filters.key ?? "",
      genre: settings.filters.genre ?? "",
      mood: settings.filters.mood ?? "",
      format: settings.filters.format ?? "",
      favorite: Boolean(settings.filters.favorite),
    };
  }
  if (settings.sort_by) state.sortBy = settings.sort_by;
  if (settings.sort_dir) state.sortDir = settings.sort_dir;
  if (settings.volume != null && $("volume")) {
    $("volume").value = settings.volume;
    const audio = $("audio");
    if (audio) audio.volume = Number(settings.volume) / 100;
  }
  if (settings.current_album_id) {
    state.currentAlbumId = settings.current_album_id;
  }
  if (settings.sidebar_width != null) {
    setSidebarWidth(Number(settings.sidebar_width));
  }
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
    return res;
  }
  if (res.already_exists) {
    showToast(`Already in ${res.album_label}`);
    return res;
  }
  state.activeAlbum = { id: albumId, label: res.album_label };
  const albumTrackId = res.album_track_id;
  showUndoToast(`Added to ${res.album_label}`, async () => {
    const undoRes = await api("remove_from_tracklist", albumTrackId);
    if (!undoRes.ok) {
      showToast(undoRes.error || "Could not undo");
      return;
    }
    showToast("Add undone");
    if (state.view === "albums" && state.currentAlbumId === albumId) {
      await loadAlbumDetail(albumId);
    }
  });
  if (state.view === "albums" && state.currentAlbumId === albumId) {
    await loadAlbumDetail(albumId);
  }
  return res;
}

function getSelectedTrackIds() {
  return [...state.selectedTrackIds];
}

function updateSelectionBar() {
  const count = state.selectedTrackIds.size;
  const bar = $("library-selection-bar");
  bar.classList.toggle("hidden", count === 0);
  if (count === 0) return;
  $("selection-count").textContent = count === 1 ? "1 track selected" : `${count} tracks selected`;
  renderBulkAddButton();
}

function applyRangeSelection(startIndex, endIndex, { replace = true } = {}) {
  if (replace) state.selectedTrackIds.clear();
  const start = Math.min(startIndex, endIndex);
  const end = Math.max(startIndex, endIndex);
  for (let i = start; i <= end; i++) {
    const id = state.tracks[i]?.id;
    if (id) state.selectedTrackIds.add(id);
  }
}

function rowClassesForTrack(track) {
  const classes = [];
  if (state.selectedTrackIds.has(track.id)) classes.push("marked");
  if (track.id === state.selectedId) classes.push("now-playing");
  return classes.join(" ");
}

function updateRowClasses() {
  const rows = document.querySelectorAll("#track-table-body tr");
  rows.forEach((tr, index) => {
    const track = state.tracks[index];
    if (!track) return;
    tr.className = rowClassesForTrack(track);
  });
}

function rowIndexFromEvent(e) {
  const tbody = $("track-table-body");
  const row = (e.target instanceof Element ? e.target : null)?.closest("#track-table-body tr")
    || document.elementFromPoint(e.clientX, e.clientY)?.closest("#track-table-body tr");
  if (!row || !tbody.contains(row)) return -1;
  return [...tbody.querySelectorAll("tr")].indexOf(row);
}

function handleRowSelect(trackId, index, e) {
  const metaKey = e.metaKey || e.ctrlKey;

  if (e.shiftKey) {
    const anchor = state.lastSelectedIndex ?? index;
    if (!metaKey) state.selectedTrackIds.clear();
    applyRangeSelection(anchor, index, { replace: false });
    state.lastSelectedIndex = index;
    updateSelectionBar();
    updateRowClasses();
    return;
  }

  if (metaKey) {
    if (state.selectedTrackIds.has(trackId)) state.selectedTrackIds.delete(trackId);
    else state.selectedTrackIds.add(trackId);
    state.lastSelectedIndex = index;
    updateSelectionBar();
    updateRowClasses();
    return;
  }

  state.selectedTrackIds.clear();
  state.selectedTrackIds.add(trackId);
  state.lastSelectedIndex = index;
  updateSelectionBar();
  updateRowClasses();
}

function finishDragSelect(e) {
  if (!dragSelect.active) return;
  const wasDrag = dragSelect.dragged;
  const startIndex = dragSelect.startIndex;
  dragSelect.active = false;
  dragSelect.dragged = false;
  document.querySelector(".table-wrap")?.classList.remove("is-drag-selecting");

  if (startIndex === null) return;

  if (wasDrag) {
    const endIndex = rowIndexFromEvent(e);
    if (endIndex >= 0) state.lastSelectedIndex = endIndex;
    updateSelectionBar();
    updateRowClasses();
    return;
  }

  const track = state.tracks[startIndex];
  if (track) handleRowSelect(track.id, startIndex, e);
}

function initLibraryDragSelect() {
  const tbody = $("track-table-body");
  const tableWrap = document.querySelector(".table-wrap");

  tbody.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || state.view !== "library") return;
    if (e.target.closest("button, .add-split, input")) return;
    const index = rowIndexFromEvent(e);
    if (index < 0) return;

    dragSelect.active = true;
    dragSelect.dragged = false;
    dragSelect.startIndex = index;
    dragSelect.startY = e.clientY;
    dragSelect.additive = e.metaKey || e.ctrlKey;
    dragSelect.anchorIds = dragSelect.additive ? new Set(state.selectedTrackIds) : null;
    tableWrap?.classList.add("is-drag-selecting");
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!dragSelect.active || dragSelect.startIndex === null) return;
    const index = rowIndexFromEvent(e);
    if (index < 0) return;

    if (!dragSelect.dragged && Math.abs(e.clientY - dragSelect.startY) > 4) {
      dragSelect.dragged = true;
    }
    if (!dragSelect.dragged) return;

    if (dragSelect.additive && dragSelect.anchorIds) {
      state.selectedTrackIds = new Set(dragSelect.anchorIds);
    } else {
      state.selectedTrackIds.clear();
    }
    applyRangeSelection(dragSelect.startIndex, index, { replace: false });
    updateSelectionBar();
    updateRowClasses();
  });

  document.addEventListener("mouseup", finishDragSelect);

  tbody.addEventListener("dblclick", (e) => {
    if (state.view !== "library") return;
    if (e.target.closest("button, .add-split, input")) return;
    const index = rowIndexFromEvent(e);
    if (index < 0) return;
    const track = state.tracks[index];
    if (!track) return;
    e.preventDefault();
    void selectTrack(track.id, { autoplay: true });
  });
}

function selectAllVisibleTracks() {
  state.tracks.forEach((track, index) => {
    state.selectedTrackIds.add(track.id);
    if (index === state.tracks.length - 1) state.lastSelectedIndex = index;
  });
  updateSelectionBar();
  updateRowClasses();
}

function clearSelection() {
  state.selectedTrackIds.clear();
  state.lastSelectedIndex = null;
  updateSelectionBar();
  updateRowClasses();
}

function renderBulkAddButton() {
  const wrap = $("bulk-add-split");
  wrap.innerHTML = "";
  const main = document.createElement("button");
  main.type = "button";
  main.className = "add-main";
  main.textContent = addButtonLabel();
  main.addEventListener("click", async (e) => {
    e.stopPropagation();
    await quickBulkAddToTracklist();
  });

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "add-menu-btn";
  menuBtn.textContent = "▾";
  menuBtn.title = "Choose album";
  menuBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    closeAllDropdowns();
    const dropdown = wrap.querySelector(".add-dropdown");
    dropdown.classList.toggle("hidden");
    if (!dropdown.classList.contains("hidden")) {
      state.openDropdown = dropdown;
      await renderBulkAddDropdown(dropdown);
    }
  });

  const dropdown = document.createElement("div");
  dropdown.className = "add-dropdown hidden";
  wrap.appendChild(main);
  wrap.appendChild(menuBtn);
  wrap.appendChild(dropdown);
}

async function renderBulkAddDropdown(dropdown) {
  const albums = await api("list_albums");
  dropdown.innerHTML = "";

  if (!albums.length) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dropdown-item";
    btn.textContent = "Create new album…";
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      openCreateAlbumModal();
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
      await bulkAddToAlbum(album.id);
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
    openCreateAlbumModal();
  });
  dropdown.appendChild(newBtn);
}

async function bulkAddToAlbum(albumId, trackIds = null) {
  const ids = trackIds || getSelectedTrackIds();
  if (!ids.length) return;
  const res = await api("add_many_to_tracklist", albumId, ids);
  if (!res.ok) {
    showToast(res.error || "Could not add tracks");
    return;
  }
  state.activeAlbum = { id: albumId, label: res.album_label };
  const parts = [];
  if (res.added) parts.push(`${res.added} added`);
  if (res.skipped) parts.push(`${res.skipped} skipped`);
  const albumTrackIds = res.album_track_ids || [];
  const message = `${parts.join(", ")} → ${res.album_label}`;
  if (albumTrackIds.length) {
    showUndoToast(message, async () => {
      for (const albumTrackId of albumTrackIds) {
        await api("remove_from_tracklist", albumTrackId);
      }
      showToast("Add undone");
      if (state.view === "albums" && state.currentAlbumId === albumId) {
        await loadAlbumDetail(albumId);
      }
    });
  } else {
    showToast(message);
  }
  clearSelection();
  if (state.view === "albums" && state.currentAlbumId === albumId) {
    await loadAlbumDetail(albumId);
  }
}

async function deleteSelectedTracks() {
  const trackIds = getSelectedTrackIds();
  if (!trackIds.length) return;
  const label = trackIds.length === 1 ? "1 track" : `${trackIds.length} tracks`;
  const confirmed = window.confirm(
    `Move ${label} to Trash and remove from library?`
  );
  if (!confirmed) return;

  const res = await api("delete_tracks", trackIds);
  if (!res.ok) {
    showToast(res.error || "Could not delete tracks");
    return;
  }

  if (trackIds.includes(state.selectedId)) {
    state.selectedId = null;
    $("player-track").textContent = "No track selected";
    const audio = $("audio");
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    $("play-btn").disabled = true;
    $("seek").disabled = true;
    state.playing = false;
    $("play-btn").textContent = "▶";
    updateRowClasses();
  }

  const snapshots = res.snapshots || [];
  clearSelection();
  const message = `${res.deleted} removed (${res.files_trashed} moved to Trash)`;
  if (snapshots.length) {
    showUndoToast(message, async () => {
      const restoreRes = await api("restore_tracks", snapshots);
      if (!restoreRes.ok) {
        showToast(restoreRes.error || "Could not restore tracks");
        return;
      }
      showToast(`${restoreRes.restored} restored`);
      await loadTracks();
      updateTransportButtons();
    });
  } else {
    showToast(message);
  }
  await loadTracks();
  updateTransportButtons();
}

async function quickBulkAddToTracklist() {
  const trackIds = getSelectedTrackIds();
  if (!trackIds.length) return;
  if (!state.activeAlbum) {
    const albums = await api("list_albums");
    if (!albums.length) {
      openCreateAlbumModal();
      return;
    }
    await bulkAddToAlbum(albums[0].id);
    return;
  }
  await bulkAddToAlbum(state.activeAlbum.id);
}

function renderTracks() {
  const tbody = $("track-table-body");
  tbody.innerHTML = "";
  state.tracks.forEach((track, index) => {
    const tr = document.createElement("tr");
    tr.className = rowClassesForTrack(track);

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
    const nameWrap = document.createElement("div");
    nameWrap.className = "track-name-cell";
    const formats = track.formats?.length ? track.formats : (track.format ? [track.format] : []);
    formats.forEach((fmt) => {
      const badge = document.createElement("span");
      badge.className = `format-badge format-${fmt.toLowerCase()}`;
      badge.textContent = fmt;
      nameWrap.appendChild(badge);
    });
    const nameText = document.createElement("span");
    nameText.className = "track-name-text";
    nameText.textContent = displayTrackTitle(track.display_name);
    nameWrap.appendChild(nameText);
    nameTd.appendChild(nameWrap);

    const meta = [track.bpm || "—", track.key || "—", track.genre || "—", track.mood || "—"];
    const metaTds = meta.map((text) => {
      const td = document.createElement("td");
      td.textContent = text;
      return td;
    });

    const notesTd = document.createElement("td");
    notesTd.className = "col-notes";
    const notesInput = document.createElement("input");
    notesInput.type = "text";
    notesInput.className = "track-notes-input";
    notesInput.placeholder = "Notes…";
    notesInput.value = track.notes || "";
    notesInput.addEventListener("click", (e) => e.stopPropagation());
    notesInput.addEventListener("mousedown", (e) => e.stopPropagation());
    let notesTimer = null;
    notesInput.addEventListener("input", () => {
      clearTimeout(notesTimer);
      notesTimer = setTimeout(async () => {
        const res = await api("set_track_notes", track.id, notesInput.value);
        if (res.ok) track.notes = notesInput.value;
      }, 400);
    });
    notesTd.appendChild(notesInput);

    const dateTd = document.createElement("td");
    dateTd.className = "col-date";
    dateTd.textContent = track.created_date || "—";

    const starTd = document.createElement("td");
    starTd.className = "col-star";
    const star = document.createElement("button");
    star.className = "star" + (track.favorite ? " active" : "");
    star.textContent = track.favorite ? "★" : "☆";
    star.addEventListener("click", async (e) => {
      e.stopPropagation();
      const previous = track.favorite;
      const res = await api("toggle_favorite", track.id);
      if (res.ok) {
        track.favorite = res.favorite;
        star.className = "star" + (track.favorite ? " active" : "");
        star.textContent = track.favorite ? "★" : "☆";
        showUndoToast(
          track.favorite ? "Added to favorites" : "Removed from favorites",
          async () => {
            const undoRes = await api("set_favorite", track.id, previous);
            if (!undoRes.ok) {
              showToast(undoRes.error || "Could not undo");
              return;
            }
            track.favorite = previous;
            star.className = "star" + (previous ? " active" : "");
            star.textContent = previous ? "★" : "☆";
            showToast("Favorite undone");
          }
        );
      }
    });
    starTd.appendChild(star);

    const addTd = document.createElement("td");
    addTd.className = "col-add";
    addTd.appendChild(buildAddSplitButton(track));

    tr.dataset.index = String(index);

    tr.appendChild(playTd);
    tr.appendChild(nameTd);
    metaTds.forEach((td) => tr.appendChild(td));
    tr.appendChild(notesTd);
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
    updateTransportButtons();
    scheduleSaveSettings();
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
  scheduleSaveSettings();
  loadTracks();
}

function applyFiltersToForm() {
  $("bpm-min").value = state.filters.bpm_min || "";
  $("bpm-max").value = state.filters.bpm_max || "";
  $("filter-favorite").checked = Boolean(state.filters.favorite);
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

function openCreateAlbumModal(track = null) {
  if (track?.id) {
    state.modalTrackIds = [track.id];
  } else if (!state.modalTrackIds.length) {
    state.modalTrackIds = getSelectedTrackIds();
  }
  $("modal-title").textContent = "Create album";
  const count = state.modalTrackIds.length;
  if (count <= 1) {
    const single = track || state.tracks.find((t) => t.id === state.modalTrackIds[0]);
    $("modal-track-name").textContent = single?.display_name || "1 track";
  } else {
    $("modal-track-name").textContent = `${count} tracks selected`;
  }
  $("modal-album-name").value = "";
  $("modal-album-artist").value = "";
  showError($("modal-error"), null);
  closeAllDropdowns();
  $("modal-overlay").classList.remove("hidden");
}

function closeModal() {
  $("modal-overlay").classList.add("hidden");
  state.modalTrackIds = [];
}

async function confirmCreateAlbum() {
  showError($("modal-error"), null);
  const name = $("modal-album-name").value.trim();
  if (!name) { showError($("modal-error"), "Album name required"); return; }
  const artist = $("modal-album-artist").value.trim();
  const created = await api("create_album", name, artist);
  if (!created.id) { showError($("modal-error"), created.error || "Could not create album"); return; }
  const tracksToAdd = [...state.modalTrackIds];
  if (tracksToAdd.length === 1) {
    await addTrackToAlbum(tracksToAdd[0], created.id);
  } else if (tracksToAdd.length > 1) {
    await bulkAddToAlbum(created.id, tracksToAdd);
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
  updateTransportButtons();
  scheduleSaveSettings();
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

    row.querySelector(".btn-play").addEventListener("click", () => selectTrack(track.id));
    row.querySelector(".btn-remove").addEventListener("click", async () => {
      const snapshot = {
        album_id: state.currentAlbumId,
        track_id: track.id,
        position: track.position,
        album_track_id: track.album_track_id,
      };
      const res = await api("remove_from_tracklist", track.album_track_id);
      if (!res.ok) {
        showToast(res.error || "Could not remove track");
        return;
      }
      showUndoToast("Removed from tracklist", async () => {
        const undoRes = await api(
          "add_to_tracklist",
          snapshot.album_id,
          snapshot.track_id,
          snapshot.position
        );
        if (!undoRes.ok) {
          showToast(undoRes.error || "Could not undo");
          return;
        }
        showToast("Remove undone");
        await loadAlbumDetail(snapshot.album_id);
      });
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
  applyGuiSettings(appState.gui_settings);
  state.hasTracks = !appState.empty;
  state.activeAlbum = appState.active_album;
  $("nav-library").classList.toggle("active", state.view === "library");
  $("nav-albums").classList.toggle("active", state.view === "albums");
  applyFiltersToForm();
  updateSortHeaders();
  updateMainView();
  if (state.hasTracks) {
    state.filterOptions = await api("get_filter_options");
    renderFilterOptions();
  } else {
    renderFormatChips();
  }
  if (state.view === "albums") {
    await loadAlbums();
  } else if (state.hasTracks) {
    await loadTracks();
  }
  const lastTrackId = appState.gui_settings?.selected_id;
  if (lastTrackId) {
    await playTrack(lastTrackId, { autoplay: false });
  }
  updateTransportButtons();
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
  scheduleSaveSettings();
  loadTracks();
}

function bindSortHeaders() {
  document.querySelectorAll("thead th.sortable").forEach((th) => {
    th.addEventListener("click", () => setSort(th.dataset.sort));
  });
  updateSortHeaders();
}

function bindSidebarResize() {
  const resizer = $("filter-sidebar-resizer");
  const sidebar = document.querySelector("#library-view .sidebar");
  if (!resizer || !sidebar) return;

  let startX = 0;
  let startWidth = 0;

  const stopResize = () => {
    document.body.classList.remove("is-resizing-sidebar");
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", stopResize);
    scheduleSaveSettings();
  };

  const onPointerMove = (e) => {
    setSidebarWidth(startWidth + (e.clientX - startX));
  };

  resizer.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    startX = e.clientX;
    startWidth = sidebar.getBoundingClientRect().width;
    document.body.classList.add("is-resizing-sidebar");
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", stopResize);
  });

  resizer.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const step = e.shiftKey ? 40 : 16;
    const delta = e.key === "ArrowRight" ? step : -step;
    setSidebarWidth(getSidebarWidth() + delta);
    scheduleSaveSettings();
  });
}

function bindFilters() {
  const onFilterChange = (apply) => {
    apply();
    scheduleSaveSettings();
    loadTracks();
  };
  $("bpm-min").addEventListener("change", (e) => onFilterChange(() => { state.filters.bpm_min = e.target.value; }));
  $("bpm-max").addEventListener("change", (e) => onFilterChange(() => { state.filters.bpm_max = e.target.value; }));
  $("filter-key").addEventListener("change", (e) => onFilterChange(() => { state.filters.key = e.target.value; }));
  $("filter-favorite").addEventListener("change", (e) => onFilterChange(() => { state.filters.favorite = e.target.checked; }));
  $("clear-filters").addEventListener("click", clearFilters);
  $("clear-selection-btn").addEventListener("click", clearSelection);
  $("delete-tracks-btn").addEventListener("click", () => { void deleteSelectedTracks(); });
  $("undo-btn").addEventListener("click", () => { void performUndo(); });
}

function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

function bindLibraryShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (isTypingTarget(e.target)) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && state.undo) {
      e.preventDefault();
      void performUndo();
      return;
    }

    if (e.key === "ArrowLeft") {
      void playAdjacent(-1);
      return;
    }
    if (e.key === "ArrowRight") {
      void playAdjacent(1);
      return;
    }

    if (state.view !== "library" || !state.hasTracks) return;
    if (e.key === "Escape") {
      clearSelection();
      return;
    }
    if ((e.key === "Delete" || e.key === "Backspace") && state.selectedTrackIds.size > 0) {
      e.preventDefault();
      void deleteSelectedTracks();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a") {
      e.preventDefault();
      selectAllVisibleTracks();
    }
  });
}

window.addEventListener("pywebviewready", async () => {
  bindPlayer();
  bindSortHeaders();
  bindFilters();
  bindSidebarResize();
  bindLibraryShortcuts();
  initLibraryDragSelect();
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
  updateSelectionBar();
  const appState = await initApp();
  if (appState.needs_folder_prompt) {
    await promptInitialFolder();
  }
});
