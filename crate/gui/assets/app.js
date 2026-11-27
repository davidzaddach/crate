const state = {
  view: "library",
  tracks: [],
  selectedId: null,
  filters: { name: "", bpm_min: "", bpm_max: "", key: "", genre: "", mood: "", instrument: "", format: "", tracklist: "", favorite: false },
  filterOptions: { keys: [], genres: [], moods: [], instruments: [], albums: [], unassigned_count: 0, bpm_bounds: { min: 60, max: 200 } },
  inboxAlbumId: null,
  importPoll: null,
  importFinishing: false,
  playing: false,
  albums: [],
  activeAlbum: null,
  currentAlbumId: null,
  currentAlbum: null,
  modalTrackIds: [],
  modalAlbumTracks: [],
  modalTransferCopy: false,
  modalSourceAlbumId: null,
  selectedTrackIds: new Set(),
  lastSelectedIndex: null,
  selectedAlbumTrackIds: new Set(),
  lastSelectedAlbumIndex: null,
  hasTracks: false,
  openDropdown: null,
  sortBy: "display_name",
  sortDir: "asc",
  undo: null,
  toastTimer: null,
  tracklistUsage: {},
  tracklistAddPosition: "end",
  repeatMode: "off",
  commentTrackId: null,
};

const dragSelect = {
  active: false,
  dragged: false,
  startIndex: null,
  startY: 0,
  additive: false,
  anchorIds: null,
  startedInEmpty: false,
};

const albumDragSelect = {
  active: false,
  dragged: false,
  startIndex: null,
  startY: 0,
  additive: false,
  anchorIds: null,
  startedInEmpty: false,
};

const $ = (id) => document.getElementById(id);
const ALBUM_TRACK_PREFIX = "crate-album-track:";
const LIBRARY_TRACK_PREFIX = "crate-library-track:";

const libraryDrag = {
  sourceAlbumId: null,
  trackId: null,
  trackIds: [],
};

let trackCommentDrag = null;

function normalizeTrackId(id) {
  if (id == null || id === "") return null;
  const value = Number(id);
  return Number.isFinite(value) ? value : null;
}

function sameTrackId(a, b) {
  const left = normalizeTrackId(a);
  const right = normalizeTrackId(b);
  return left !== null && right !== null && left === right;
}

function queueIndexOf(queue, trackId) {
  const id = normalizeTrackId(trackId);
  if (id === null) return -1;
  return queue.findIndex((item) => normalizeTrackId(item) === id);
}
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

async function openMobileSync() {
  const overlay = $("mobile-sync-overlay");
  const input = $("mobile-sync-url");
  const status = $("mobile-sync-status");
  try {
    const result = await api("start_mobile_sync");
    input.value = result.url || "Nicht verfügbar";
    status.textContent = "Erste Version: Library, Playlists, Favoriten und MP3-Wiedergabe. Beide Geräte müssen im selben WLAN sein.";
    overlay.classList.remove("hidden");
  } catch (err) {
    showToast(String(err));
  }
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
  if (view !== "albums") clearAlbumSelection();
  updateMainView();
  scheduleSaveSettings();
  scheduleSaveSettings();
  if (view === "albums") {
    updateAlbumResultCount();
    loadAlbums();
  } else if (state.hasTracks) {
    loadTracks();
  }
  updateTransportButtons();
  updatePlaybackRowClasses();
  setTimeout(scrollPlayingTrackToTop, 0);
}

function updateMainView() {
  const { view, hasTracks } = state;
  $("empty-state").classList.toggle("hidden", hasTracks || view === "albums");
  $("library-view").classList.toggle("hidden", view !== "library" || !hasTracks);
  $("albums-view").classList.toggle("hidden", view !== "albums");
  updateTopbarPlaylist();
}

function updateResultCount(total) {
  if (state.view !== "library") return;
  $("result-count").textContent = albumTrackCountLabel(total);
}

function albumPrimaryName(album) {
  if (!album) return "Untitled";
  const name = (album.name || "").trim();
  return name || album.label || "Untitled";
}

function albumTrackCountLabel(count) {
  const n = Number(count) || 0;
  return n === 1 ? "1 track" : `${n} tracks`;
}

function albumSidebarSubline(album) {
  const countPart = albumTrackCountLabel(album?.track_count ?? 0);
  const artist = (album?.artist || "").trim();
  return artist ? `${countPart} · ${artist}` : countPart;
}

function fitTopbarPlaylistNameWidth() {
  const input = $("album-name");
  if (!input) return;
  const text = input.value || input.placeholder || "M";
  const style = getComputedStyle(input);
  if (!fitTopbarPlaylistNameWidth._ctx) {
    fitTopbarPlaylistNameWidth._ctx = document.createElement("canvas").getContext("2d");
  }
  const ctx = fitTopbarPlaylistNameWidth._ctx;
  ctx.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0) + 6;
  const maxPx = Math.min(window.innerWidth * 0.45, 360);
  const w = Math.min(Math.ceil(ctx.measureText(text).width + padX), maxPx);
  input.style.width = `${w}px`;
}

function updateAlbumResultCount() {
  if (state.view !== "albums") return;
  const label = state.currentAlbumId ? albumTrackCountLabel(state.currentAlbum?.track_count ?? 0) : "";
  $("result-count").textContent = label;
  updateTopbarPlaylist();
}

function syncTopbarNotesPreview(notesTrigger, notesText) {
  const preview = $("topbar-playlist-notes-preview");
  const notes = (notesText || "").trim();
  if (notesTrigger) {
    notesTrigger.classList.toggle("has-content", Boolean(notes));
    notesTrigger.title = notes ? "" : "Notes hinzufügen";
  }
  if (!preview) return;
  if (notes) {
    preview.textContent = notes;
    preview.hidden = false;
  } else {
    preview.textContent = "";
    preview.hidden = true;
  }
}

function updateTopbarPlaylist() {
  const bar = $("topbar-playlist");
  const notesWrap = $("topbar-notes-wrap");
  const notesTrigger = $("topbar-playlist-notes-trigger");
  if (!bar) return;
  const show = state.view === "albums" && state.currentAlbumId && state.currentAlbum;
  bar.classList.toggle("hidden", !show);
  bar.setAttribute("aria-hidden", show ? "false" : "true");
  if (notesWrap) {
    notesWrap.classList.toggle("hidden", !show);
    notesWrap.setAttribute("aria-hidden", show ? "false" : "true");
  }
  if (!show) return;

  const album = state.currentAlbum;
  const notes = (album.notes || "").trim();
  syncTopbarNotesPreview(notesTrigger, notes);
  const nameInput = $("album-name");
  if (nameInput && document.activeElement !== nameInput) {
    nameInput.value = album.name || "";
  }
  fitTopbarPlaylistNameWidth();

  const artistInput = $("topbar-playlist-artist-input");
  if (topbarArtistEditing || document.activeElement === artistInput) return;

  const artist = (album.artist || "").trim();
  const artistBtn = $("topbar-playlist-artist");

  if (artistBtn) {
    artistBtn.textContent = artist || "Artist";
    artistBtn.title = artist ? "Artist bearbeiten" : "Artist setzen";
    artistBtn.classList.toggle("is-placeholder", !artist);
  }
}

let topbarArtistEditing = false;

function beginTopbarArtistEdit() {
  if (topbarArtistEditing || !state.currentAlbum) return;
  const btn = $("topbar-playlist-artist");
  const input = $("topbar-playlist-artist-input");
  if (!btn || !input) return;
  topbarArtistEditing = true;
  input.value = (state.currentAlbum.artist || "").trim();
  btn.classList.add("hidden");
  input.classList.remove("hidden");
  input.focus();
  input.select();
}

async function commitTopbarArtistEdit() {
  const input = $("topbar-playlist-artist-input");
  const btn = $("topbar-playlist-artist");
  if (!topbarArtistEditing || !input || !btn) return;
  topbarArtistEditing = false;
  const value = input.value.trim();
  input.classList.add("hidden");
  btn.classList.remove("hidden");
  if (!state.currentAlbumId) {
    updateTopbarPlaylist();
    return;
  }
  const previous = (state.currentAlbum?.artist || "").trim();
  if (value === previous) {
    updateTopbarPlaylist();
    return;
  }
  const res = await api("update_album", state.currentAlbumId, null, value, null);
  if (!res.ok) {
    showToast(res.error || "Could not save artist");
    updateTopbarPlaylist();
    return;
  }
  if (state.currentAlbum) state.currentAlbum.artist = value;
  await loadAlbums();
  updateTopbarPlaylist();
}

function bindTopbarArtistEdit() {
  const btn = $("topbar-playlist-artist");
  const input = $("topbar-playlist-artist-input");
  btn?.addEventListener("click", beginTopbarArtistEdit);
  input?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      topbarArtistEditing = false;
      input.classList.add("hidden");
      btn?.classList.remove("hidden");
      updateTopbarPlaylist();
    }
  });
  input?.addEventListener("blur", () => { void commitTopbarArtistEdit(); });
}

function showAlbumsView() {
  if (state.view === "albums") return;
  switchView("albums");
}

// --- Player ---

const SEEK_STEP_SECONDS = 5;

function scrollPlayingTrackToTop() {
  const trackId = currentPlaybackTrackId();
  if (trackId == null) return;
  const inPlaylist = state.view === "albums";
  const container = $(inPlaylist ? "album-tracklist" : "track-table-body")?.closest(
    inPlaylist ? ".album-tracklist" : ".table-wrap"
  );
  const row = container?.querySelector(`[data-playback-id="${trackId}"]`);
  if (!container || !row) return;
  requestAnimationFrame(() => {
    if (!row.isConnected) return;
    const containerTop = container.getBoundingClientRect().top + container.clientTop;
    const headerHeight = container.querySelector("thead")?.getBoundingClientRect().height || 0;
    const rowTop = row.getBoundingClientRect().top;
    container.scrollTop += rowTop - containerTop - headerHeight;
  });
}

function getPlaybackQueue() {
  if (state.view === "albums") {
    return (state.currentAlbum?.tracks || [])
      .filter((track) => trackMatchesNameFilter(track, state.filters.name))
      .map((track) => track.id);
  }
  return state.tracks.map((track) => track.id);
}

const REPEAT_MODE_LABELS = {
  off: { label: "Wiederholung aus", next: "Playlist wiederholen" },
  all: { label: "Playlist wiederholen", next: "Einzeltrack wiederholen" },
  one: { label: "Einzeltrack wiederholen", next: "Wiederholung aus" },
};

function updateRepeatButtons() {
  const btn = $("repeat-btn");
  if (!btn) return;
  const queue = getPlaybackQueue();
  const hasQueue = queue.length > 0;
  btn.disabled = !hasQueue && state.selectedId == null;
  const mode = state.repeatMode === "all" || state.repeatMode === "one" ? state.repeatMode : "off";
  state.repeatMode = mode;
  btn.dataset.mode = mode;
  btn.classList.toggle("is-active", mode !== "off");
  const meta = REPEAT_MODE_LABELS[mode];
  btn.title = `${meta.label} — Klick: ${meta.next}`;
  btn.setAttribute("aria-label", meta.label);
}

function updateTransportButtons() {
  const queue = getPlaybackQueue();
  const idx = queueIndexOf(queue, state.selectedId);
  const prevBtn = $("prev-btn");
  const nextBtn = $("next-btn");
  if (!prevBtn || !nextBtn) return;
  const hasTrack = idx >= 0;
  const wrap = state.repeatMode === "all" && queue.length > 1;
  prevBtn.disabled = !hasTrack || (!wrap && idx <= 0);
  nextBtn.disabled = !hasTrack || (!wrap && idx >= queue.length - 1);
  updateRepeatButtons();
}

async function playAdjacent(delta) {
  const queue = getPlaybackQueue();
  if (!queue.length) return;
  let idx = queueIndexOf(queue, state.selectedId);
  if (idx < 0) {
    idx = delta > 0 ? 0 : queue.length - 1;
  } else {
    idx += delta;
  }
  if (idx < 0) {
    if (state.repeatMode === "all" && queue.length) idx = queue.length - 1;
    else return;
  } else if (idx >= queue.length) {
    if (state.repeatMode === "all" && queue.length) idx = 0;
    else return;
  }
  const trackId = queue[idx];
  const list = state.view === "albums" ? $("album-tracklist") : document.querySelector(".table-wrap");
  const row = list?.querySelector(`[data-playback-id="${trackId}"]`);
  if (row) {
    const bounds = row.getBoundingClientRect();
    const top = list.getBoundingClientRect().top + list.clientTop;
    const headerHeight = list.querySelector("thead")?.getBoundingClientRect().height || 0;
    const bottom = top + list.clientHeight;
    if (bounds.top < top + headerHeight) list.scrollTop += bounds.top - top - headerHeight;
    else if (bounds.bottom > bottom) list.scrollTop += bounds.bottom - bottom;
  }
  await selectTrack(trackId, { autoplay: true });
}

function enableRepeatOneTrack(trackId) {
  const normalizedId = normalizeTrackId(trackId);
  if (normalizedId === null) return;
  state.repeatMode = "one";
  updateRepeatButtons();
  scheduleSaveSettings();
  void selectTrack(normalizedId, { autoplay: true });
}

function cycleRepeatMode() {
  const order = ["off", "all", "one"];
  const idx = order.indexOf(state.repeatMode);
  state.repeatMode = order[(idx + 1) % order.length];
  updateRepeatButtons();
  scheduleSaveSettings();
}

function seekCurrentTrack(deltaSeconds) {
  const audio = $("audio");
  if (!audio.src || !Number.isFinite(audio.duration)) return;
  const next = Math.max(0, Math.min(audio.duration, audio.currentTime + deltaSeconds));
  audio.currentTime = next;
  $("seek").value = (next / audio.duration) * 100;
  $("time-display").textContent = `${formatTime(next)} / ${formatTime(audio.duration)}`;
  updateAllWaveforms();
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

let playbackRequest = 0;

async function playTrack(trackId, { autoplay = false, format = null, force = false } = {}) {
  const request = ++playbackRequest;
  try {
    const audio = $("audio");
    const normalizedId = normalizeTrackId(trackId);
    const isSameTrack = !force && !format && audio.src.includes("/audio/") && sameTrackId(state.selectedId, normalizedId)
      && sameTrackId(playbackTrackIdFromAudio(), normalizedId);
    if (isSameTrack) {
      updateTransportButtons();
      updatePlaybackRowClasses();
      scrollPlayingTrackToTop();
      scheduleSaveSettings();
      if (autoplay && audio.paused) {
        await waitForAudioReady(audio);
        if (request !== playbackRequest) return;
        await startAudioPlayback(audio);
        state.playing = true;
        $("play-btn").textContent = "⏸";
        updatePlaybackRowClasses();
      }
      return;
    }

    const track = format
      ? await api("get_format_preview", trackId, format)
      : await api("get_track", trackId);
    if (request !== playbackRequest) return;
    if (!track) {
      if (format) showToast(`${format}-Datei nicht gefunden`);
      return;
    }
    const resumeAt = (format || force) && sameTrackId(playbackTrackIdFromAudio(), normalizedId)
      ? audio.currentTime : 0;
    state.selectedId = normalizedId;
    $("player-track").textContent = track.display_name;
    invalidateWaveformLoad();
    audio.src = track.audio_url;
    audio.load();
    void ensureWaveformPeaksForUrl(track.audio_url).then(() => updateAllWaveforms());
    $("play-btn").disabled = false;
    $("seek").disabled = false;
    updateTransportButtons();
    updatePlaybackRowClasses();
    scrollPlayingTrackToTop();
    scheduleSaveSettings();
    if (!autoplay) {
      state.playing = false;
      $("play-btn").textContent = "▶";
      return;
    }
    await waitForAudioReady(audio);
    if (request !== playbackRequest) return;
    if (resumeAt > 0) {
      audio.currentTime = Number.isFinite(audio.duration) ? Math.min(resumeAt, audio.duration) : resumeAt;
    }
    await startAudioPlayback(audio);
    state.playing = true;
    $("play-btn").textContent = "⏸";
    updatePlaybackRowClasses();
  } catch (err) {
    if (request !== playbackRequest) return;
    if (format) showToast(`${format} konnte nicht abgespielt werden`);
    console.error(err);
    state.playing = false;
    $("play-btn").textContent = "▶";
    updatePlaybackRowClasses();
  }
}

async function selectTrack(trackId, { autoplay = true } = {}) {
  const normalizedId = normalizeTrackId(trackId);
  if (normalizedId === null) return;
  state.selectedId = normalizedId;
  const index = state.tracks.findIndex((track) => sameTrackId(track.id, normalizedId));
  if (index >= 0) state.lastSelectedIndex = index;
  updatePlaybackRowClasses();
  await playTrack(normalizedId, { autoplay });
}

function playbackTrackIdFromAudio() {
  const audio = $("audio");
  if (!audio?.src) return null;
  if (audio.src.includes("/preview/")) return normalizeTrackId(new URL(audio.src).searchParams.get("row"));
  const match = audio.src.match(/\/(?:audio|instrumental)\/(\d+)(?:\?|$)/);
  return match ? normalizeTrackId(match[1]) : null;
}

function resolvePlaybackTrackId() {
  const fromAudio = playbackTrackIdFromAudio();
  if (fromAudio !== null) return fromAudio;
  const fromPlayer = normalizeTrackId(state.selectedId);
  if (fromPlayer !== null) return fromPlayer;
  if (state.lastSelectedIndex != null && state.tracks[state.lastSelectedIndex]) {
    return normalizeTrackId(state.tracks[state.lastSelectedIndex].id);
  }
  const selected = getSelectedTrackIds();
  if (selected.length) return normalizeTrackId(selected[0]);
  return null;
}

async function togglePlayback() {
  const trackId = resolvePlaybackTrackId();
  if (trackId === null) return;
  await handleRowPlayClick(trackId);
}

const WAVEFORM_PLAYER_SAMPLES = 240;
const WAVEFORM_ROW_SAMPLES = 72;
const WAVEFORM_ROW_CANVAS = { w: 72, h: 18 };
let waveformAccent = "#b8ff3c";

let waveformDecodeContext = null;
let waveformRaf = null;
let waveformDecodeGeneration = 0;
let waveformSeekDragging = false;
const waveformBufferCache = new Map();
const waveformPeaksCache = new Map();
const WAVEFORM_CACHE_MAX = 6;

function initWaveformDecodeContext() {
  if (waveformDecodeContext) return true;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return false;
  waveformDecodeContext = new Ctx();
  return true;
}

function trimWaveformCache() {
  while (waveformBufferCache.size > WAVEFORM_CACHE_MAX) {
    const oldest = waveformBufferCache.keys().next().value;
    waveformBufferCache.delete(oldest);
    waveformPeaksCache.delete(oldest);
  }
}

function invalidateWaveformLoad() {
  waveformDecodeGeneration += 1;
}

function peaksFromAudioBuffer(buffer, sampleCount) {
  const ch = buffer.numberOfChannels > 0 ? buffer.getChannelData(0) : new Float32Array(0);
  if (!ch.length || sampleCount < 1) return new Float32Array(sampleCount);
  const block = Math.max(1, Math.floor(ch.length / sampleCount));
  const peaks = new Float32Array(sampleCount);
  let maxPeak = 0;
  for (let i = 0; i < sampleCount; i++) {
    const start = i * block;
    const end = Math.min(ch.length, start + block);
    let peak = 0;
    for (let j = start; j < end; j++) peak = Math.max(peak, Math.abs(ch[j]));
    peaks[i] = peak;
    maxPeak = Math.max(maxPeak, peak);
  }
  if (maxPeak > 0) {
    for (let i = 0; i < sampleCount; i++) peaks[i] /= maxPeak;
  }
  return peaks;
}

async function ensureWaveformPeaksForUrl(url) {
  if (!url) return null;
  const cached = waveformPeaksCache.get(url);
  if (cached) return cached;
  if (!initWaveformDecodeContext()) return null;

  const gen = waveformDecodeGeneration;
  try {
    let buffer = waveformBufferCache.get(url);
    if (!buffer) {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`waveform fetch ${res.status}`);
      buffer = await waveformDecodeContext.decodeAudioData(await res.arrayBuffer());
      if (gen !== waveformDecodeGeneration) return null;
      waveformBufferCache.set(url, buffer);
      trimWaveformCache();
    }
    const entry = {
      player: peaksFromAudioBuffer(buffer, WAVEFORM_PLAYER_SAMPLES),
      row: peaksFromAudioBuffer(buffer, WAVEFORM_ROW_SAMPLES),
    };
    waveformPeaksCache.set(url, entry);
    return entry;
  } catch (err) {
    console.warn("waveform", err);
    return null;
  }
}

function refreshWaveformAccent() {
  const css = getComputedStyle(document.documentElement).getPropertyValue("--accent").trim();
  if (css) waveformAccent = css;
}

function waveformAccentRgba(alpha) {
  const hex = waveformAccent.replace("#", "");
  if (hex.length !== 6) return `rgba(184, 255, 60, ${alpha})`;
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function drawWaveformOnCanvas(canvas, peaks, progress, { row = false } = {}) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const w = canvas.width;
  const h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!peaks?.length) return;

  refreshWaveformAccent();
  const mid = h / 2;
  const n = peaks.length;
  const step = w / n;
  const pad = row ? 0.5 : 2;
  const progressX = Math.max(0, Math.min(w, progress * w));

  const strokeWave = (color, width) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const amp = peaks[i] * (mid - pad);
      const x = i * step + step / 2;
      ctx.moveTo(x, mid - amp);
      ctx.lineTo(x, mid + amp);
    }
    ctx.stroke();
  };

  strokeWave(row ? "rgba(139, 139, 147, 0.42)" : "rgba(139, 139, 147, 0.5)", row ? 1 : 1.25);

  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, progressX, h);
  ctx.clip();
  strokeWave(waveformAccentRgba(0.92), row ? 1.25 : 1.5);
  ctx.restore();

  if (progress > 0 && progress < 1) {
    ctx.strokeStyle = waveformAccent;
    ctx.lineWidth = row ? 1 : 1.5;
    ctx.beginPath();
    ctx.moveTo(progressX, 0);
    ctx.lineTo(progressX, h);
    ctx.stroke();
  }
}

function isLoadedNowPlayingTrack(trackId) {
  const normalizedId = normalizeTrackId(trackId);
  if (normalizedId === null) return false;
  const audio = $("audio");
  return Boolean(audio?.src && sameTrackId(playbackTrackIdFromAudio(), normalizedId));
}

function playbackProgress01() {
  const audio = $("audio");
  if (!audio?.duration) return 0;
  return Math.max(0, Math.min(1, audio.currentTime / audio.duration));
}

function syncPlayerWaveformWrap() {
  const wrap = $("player-waveform-wrap");
  const audio = $("audio");
  if (!wrap) return;
  wrap.classList.toggle("is-disabled", !audio?.src || !Number.isFinite(audio.duration));
}

function drawPlayerWaveform() {
  const audio = $("audio");
  const canvas = $("player-waveform");
  if (!canvas) return;
  syncPlayerWaveformWrap();
  const url = audio?.src || "";
  const peaks = url ? waveformPeaksCache.get(url)?.player : null;
  drawWaveformOnCanvas(canvas, peaks, playbackProgress01(), { row: false });
}

function drawRowWaveforms() {
  const audio = $("audio");
  const url = audio?.src || "";
  const progress = playbackProgress01();
  const rowPeaks = url ? waveformPeaksCache.get(url)?.row : null;

  document.querySelectorAll(".track-viz--row").forEach((viz) => {
    const canvas = viz.querySelector(".track-viz-canvas");
    if (!canvas) return;
    const trackId = normalizeTrackId(viz.dataset.trackId);
    const active = trackId != null && isLoadedNowPlayingTrack(trackId);
    viz.classList.toggle("is-active", active);
    if (!active) {
      const ctx = canvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }
    drawWaveformOnCanvas(canvas, rowPeaks, progress, { row: true });
  });
}

function updateAllWaveforms() {
  drawPlayerWaveform();
  drawRowWaveforms();
}

async function prefetchWaveformForAudio(audio) {
  if (!audio?.src) return;
  await ensureWaveformPeaksForUrl(audio.src);
  updateAllWaveforms();
}

async function startAudioPlayback(audio) {
  await audio.play();
  void prefetchWaveformForAudio(audio);
}

function waveformAnimationLoop() {
  updateAllWaveforms();
  const audio = $("audio");
  const animate = Boolean(
    audio?.src
    && (waveformSeekDragging || !audio.paused || isLoadedNowPlayingTrack(state.selectedId)),
  );
  if (animate && !audio.ended) {
    waveformRaf = requestAnimationFrame(waveformAnimationLoop);
  } else {
    waveformRaf = null;
  }
}

function startWaveformAnimation() {
  if (waveformRaf != null) return;
  waveformRaf = requestAnimationFrame(waveformAnimationLoop);
}

function stopWaveformAnimation() {
  if (waveformRaf != null) {
    cancelAnimationFrame(waveformRaf);
    waveformRaf = null;
  }
  updateAllWaveforms();
}

function seekFromPlayerWaveform(clientX) {
  const audio = $("audio");
  const canvas = $("player-waveform");
  if (!audio?.duration || !canvas) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  audio.currentTime = ratio * audio.duration;
  const seek = $("seek");
  if (seek) seek.value = String(ratio * 100);
  $("time-display").textContent = `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`;
  updateAllWaveforms();
}

function trackVizHtml(trackId) {
  const { w, h } = WAVEFORM_ROW_CANVAS;
  return `<div class="track-viz track-viz--row" data-track-id="${trackId}" aria-hidden="true"><canvas class="track-viz-canvas" width="${w}" height="${h}"></canvas></div>`;
}

function syncTrackVizElements() {
  drawRowWaveforms();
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
  $("repeat-btn")?.addEventListener("click", () => { cycleRepeatMode(); });

  playBtn.addEventListener("click", () => { void togglePlayback(); });

  audio.addEventListener("timeupdate", () => {
    if (!audio.duration) return;
    seek.value = (audio.currentTime / audio.duration) * 100;
    $("time-display").textContent = `${formatTime(audio.currentTime)} / ${formatTime(audio.duration)}`;
    updateAllWaveforms();
  });

  seek.addEventListener("input", () => {
    if (!audio.duration) return;
    audio.currentTime = (seek.value / 100) * audio.duration;
    updateAllWaveforms();
  });

  const playerWaveform = $("player-waveform");
  playerWaveform?.addEventListener("pointerdown", (e) => {
    if (!audio.duration) return;
    waveformSeekDragging = true;
    playerWaveform.setPointerCapture(e.pointerId);
    seekFromPlayerWaveform(e.clientX);
    startWaveformAnimation();
  });
  playerWaveform?.addEventListener("pointermove", (e) => {
    if (!waveformSeekDragging) return;
    seekFromPlayerWaveform(e.clientX);
  });
  const endWaveformSeek = (e) => {
    if (!waveformSeekDragging) return;
    waveformSeekDragging = false;
    if (playerWaveform?.hasPointerCapture(e.pointerId)) {
      playerWaveform.releasePointerCapture(e.pointerId);
    }
  };
  playerWaveform?.addEventListener("pointerup", endWaveformSeek);
  playerWaveform?.addEventListener("pointercancel", endWaveformSeek);

  volume.addEventListener("input", () => {
    audio.volume = volume.value / 100;
    scheduleSaveSettings();
  });
  audio.volume = volume.value / 100;
  syncPlayerWaveformWrap();
  updateAllWaveforms();
  audio.addEventListener("play", () => {
    state.playing = true;
    playBtn.textContent = "⏸";
    updatePlaybackRowClasses();
    void prefetchWaveformForAudio(audio);
    startWaveformAnimation();
  });
  audio.addEventListener("pause", () => {
    if (audio.ended) return;
    state.playing = false;
    playBtn.textContent = "▶";
    updatePlaybackRowClasses();
    stopWaveformAnimation();
    updateAllWaveforms();
  });
  audio.addEventListener("loadedmetadata", () => {
    syncPlayerWaveformWrap();
    void prefetchWaveformForAudio(audio);
  });
  audio.addEventListener("ended", () => {
    if (state.repeatMode === "one" && state.selectedId != null) {
      audio.currentTime = 0;
      void startAudioPlayback(audio);
      return;
    }
    const queue = getPlaybackQueue();
    const idx = queueIndexOf(queue, state.selectedId);
    if (idx >= 0 && idx < queue.length - 1) {
      void playAdjacent(1);
      return;
    }
    if (state.repeatMode === "all" && queue.length) {
      void playAdjacent(1);
      return;
    }
    state.playing = false;
    playBtn.textContent = "▶";
    updatePlaybackRowClasses();
    stopWaveformAnimation();
    updateAllWaveforms();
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
    tracklist_usage: state.tracklistUsage,
    tracklist_add_position: state.tracklistAddPosition,
    repeat_mode: state.repeatMode,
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
      name: settings.filters.name ?? "",
      bpm_min: settings.filters.bpm_min ?? "",
      bpm_max: settings.filters.bpm_max ?? "",
      key: settings.filters.key ?? "",
      genre: settings.filters.genre ?? "",
      mood: settings.filters.mood ?? "",
      instrument: settings.filters.instrument ?? "",
      format: settings.filters.format ?? "",
      tracklist: settings.filters.tracklist ?? "",
      favorite: Boolean(settings.filters.favorite),
    };
  }
  if (settings.sort_by) {
    const legacyDateSort = settings.sort_by === "file_mtime" || settings.sort_by === "imported_at";
    state.sortBy = legacyDateSort ? "file_created_at" : settings.sort_by;
  }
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
  if (settings.tracklist_usage && typeof settings.tracklist_usage === "object") {
    state.tracklistUsage = Object.fromEntries(
      Object.entries(settings.tracklist_usage)
        .map(([id, count]) => [String(id), Number(count) || 0])
        .filter(([, count]) => count > 0)
    );
  } else if (Array.isArray(settings.recent_tracklists)) {
    state.tracklistUsage = Object.fromEntries(
      settings.recent_tracklists.map(String).map((id) => [id, 1])
    );
  }
  if (settings.repeat_mode === "off" || settings.repeat_mode === "all" || settings.repeat_mode === "one") {
    state.repeatMode = settings.repeat_mode;
  } else if (typeof settings.repeat_playlist === "boolean") {
    state.repeatMode = settings.repeat_playlist ? "all" : "off";
  }
  if (settings.tracklist_add_position === "start" || settings.tracklist_add_position === "end") {
    state.tracklistAddPosition = settings.tracklist_add_position;
  }
}

function getTagMeta() {
  const selected = state.tracks.filter((track) => state.selectedTrackIds.has(track.id));
  const artist = sharedFieldValue(selected, "artist");
  const composer = sharedFieldValue(selected, "composer");
  return {
    artist: artist === null ? "" : (artist || ""),
    composer: composer === null ? "" : (composer || ""),
  };
}

function sharedFieldValue(tracks, field) {
  if (!tracks.length) return "";
  const first = (tracks[0][field] || "").trim();
  if (!first) return tracks.every((track) => !(track[field] || "").trim()) ? "" : null;
  return tracks.every((track) => (track[field] || "").trim() === first) ? first : null;
}

function bindTrackTitleRename(track, nameWrap, label) {
  label.addEventListener("mousedown", (e) => e.stopPropagation());
  label.addEventListener("click", (e) => {
    e.stopPropagation();
    beginTrackStemRename(track, nameWrap);
  });
}

function beginTrackStemRename(track, nameWrap) {
  if (!nameWrap || nameWrap.querySelector(".track-name-input")) return;
  const label = nameWrap.querySelector(".track-name-text");
  if (!label) return;
  const displayTitle = label.textContent || displayTrackTitle(track.display_name);
  const input = document.createElement("input");
  input.type = "text";
  input.className = "track-name-input";
  input.value = displayTitle;
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("mousedown", (e) => e.stopPropagation());
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      input.blur();
    }
    if (e.key === "Escape") {
      input.value = displayTitle;
      input.blur();
    }
  });
  const endOutsideClickListen = () => {
    document.removeEventListener("pointerdown", dismissRenameOnOutsideClick, true);
  };
  const dismissRenameOnOutsideClick = (e) => {
    if (e.target === input || input.contains(e.target)) return;
    endOutsideClickListen();
    input.blur();
  };
  input.addEventListener("blur", () => {
    endOutsideClickListen();
    void commitTrackStemRename(track, input, nameWrap, displayTitle);
  });
  document.addEventListener("pointerdown", dismissRenameOnOutsideClick, true);
  label.replaceWith(input);
  input.focus();
  input.select();
}

function splitTagList(value) {
  if (!value || value.trim() === "—") return [];
  return value.split(",").map((part) => part.trim()).filter((part) => part && part !== "—");
}

function joinTagList(values) {
  return (values || []).filter(Boolean).join(", ");
}

function bulkMetaTagTargets(trackId) {
  if (state.selectedTrackIds.size > 1 && state.selectedTrackIds.has(trackId)) {
    return getSelectedTrackIds();
  }
  return [trackId];
}

function applyBulkMetaPlaceholder(input, trackId, fieldLabel) {
  const count = state.selectedTrackIds.size;
  if (count > 1 && state.selectedTrackIds.has(trackId)) {
    input.placeholder = `${fieldLabel} · ${count} Tracks`;
    input.title = `Gilt für ${count} markierte Tracks`;
  } else {
    input.placeholder = "—";
    input.title = fieldLabel;
  }
}

function findLibraryTrackRow(trackId) {
  const normalized = normalizeTrackId(trackId);
  if (normalized == null) return null;
  for (const tr of document.querySelectorAll("#track-table-body tr")) {
    if (sameTrackId(tr.dataset.trackId, normalized)) return tr;
  }
  return null;
}

function syncTrackTagInputInTable(trackId, field, displayValue) {
  const tr = findLibraryTrackRow(trackId);
  if (!tr) return;
  const input = tr.querySelector(`td.col-tag[data-tag-field="${field}"] .track-tag-input`);
  if (!input || document.activeElement === input) return;
  input.value = displayValue && displayValue !== "—" ? displayValue : "";
}

async function saveTrackTagField(trackIds, track, field, value, { listField = null } = {}) {
  const payload = {};
  if (listField) {
    payload[listField] = splitTagList(value);
  } else {
    payload[field] = value;
  }
  let failed = false;
  for (const id of trackIds) {
    const res = await api("set_track_tags", id, payload);
    if (!res.ok) {
      failed = true;
      showToast(res.error || "Could not save tag");
      break;
    }
    const row = state.tracks.find((item) => sameTrackId(item.id, id));
    if (!row) continue;
    if (listField) {
      row[listField] = payload[listField];
      row[field] = joinTagList(payload[listField]);
      if (field === "genre") row.genres = payload[listField];
      if (field === "mood") row.moods = payload[listField];
      if (field === "instruments_label") row.instruments = payload[listField];
    } else {
      row[field] = value;
    }
  }
  if (!failed) {
    const displayValue = listField ? joinTagList(payload[listField]) : value;
    const syncIds = trackIds.length > 1 ? getSelectedTrackIds() : trackIds;
    for (const id of syncIds) {
      syncTrackTagInputInTable(id, field, displayValue);
    }
  }
  if (!failed && trackIds.length > 1) {
    showToast(`${field === "artist" ? "Artist" : field === "composer" ? "Composer" : "Tags"} · ${trackIds.length} Tracks`);
    updateRowClasses();
    refreshBulkMetaCellStyling();
  }
}

function buildEditableTagCell(track, field, displayValue, { listField = null, bulkApply = false } = {}) {
  const td = document.createElement("td");
  td.className = "col-tag";
  td.dataset.tagField = field;
  if (bulkApply && state.selectedTrackIds.has(track.id) && state.selectedTrackIds.size > 1) {
    td.classList.add("bulk-meta-target");
  }
  const input = document.createElement("input");
  input.type = "text";
  input.className = "track-tag-input";
  const fieldLabel = field === "artist" ? "Artist" : field === "composer" ? "Composer" : field;
  applyBulkMetaPlaceholder(input, track.id, fieldLabel);
  input.value = displayValue && displayValue !== "—" ? displayValue : "";
  input.addEventListener("click", (e) => e.stopPropagation());
  input.addEventListener("mousedown", (e) => e.stopPropagation());
  input.addEventListener("focus", () => {
    if (bulkApply) applyBulkMetaPlaceholder(input, track.id, fieldLabel);
  });
  let tagTimer = null;
  const commitTagInput = async () => {
    clearTimeout(tagTimer);
    tagTimer = null;
    const targets = bulkApply ? bulkMetaTagTargets(track.id) : [track.id];
    await saveTrackTagField(targets, track, field, input.value, { listField });
  };
  input.addEventListener("input", () => {
    clearTimeout(tagTimer);
    tagTimer = setTimeout(() => { void commitTagInput(); }, 400);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    e.stopPropagation();
    void commitTagInput();
    input.blur();
  });
  td.appendChild(input);
  return td;
}

async function commitTrackStemRename(track, input, nameWrap, previousTitle = null) {
  const newStem = input.value.trim();
  const oldStem = previousTitle || displayTrackTitle(track.display_name);
  if (!newStem || newStem === oldStem) {
    if (nameWrap && !nameWrap.querySelector(".track-name-text")) {
      const label = document.createElement("span");
      label.className = "track-name-text";
      label.textContent = oldStem;
      label.title = track.display_name;
      bindTrackTitleRename(track, nameWrap, label);
      input.replaceWith(label);
    }
    return;
  }
  const res = await api("rename_track_stem", track.id, newStem);
  if (!res.ok) {
    showToast(res.error || "Could not rename");
    input.value = oldStem;
    return;
  }
  showToast(`Renamed · ${res.renamed || 0} file(s)` + formatFileActionErrors(res.errors));
  await loadTracks();
  if (state.view === "albums" && state.currentAlbumId) {
    await loadAlbumDetail(state.currentAlbumId);
  }
}

// --- Library ---

const BPM_FALLBACK_BOUNDS = { min: 60, max: 200 };

function getBpmBounds() {
  const bounds = state.filterOptions.bpm_bounds;
  if (!bounds || Number(bounds.min) >= Number(bounds.max)) return { ...BPM_FALLBACK_BOUNDS };
  return { min: Number(bounds.min), max: Number(bounds.max) };
}

function syncBpmSliderUI() {
  const bounds = getBpmBounds();
  const minSlider = $("bpm-min-slider");
  const maxSlider = $("bpm-max-slider");
  const range = $("bpm-slider-range");
  if (!minSlider || !maxSlider) return;

  minSlider.min = String(bounds.min);
  minSlider.max = String(bounds.max);
  maxSlider.min = String(bounds.min);
  maxSlider.max = String(bounds.max);

  const minVal = state.filters.bpm_min !== ""
    ? Math.max(bounds.min, Number(state.filters.bpm_min))
    : bounds.min;
  const maxVal = state.filters.bpm_max !== ""
    ? Math.min(bounds.max, Number(state.filters.bpm_max))
    : bounds.max;

  minSlider.value = String(Math.min(minVal, maxVal));
  maxSlider.value = String(Math.max(minVal, maxVal));

  $("bpm-min-value").textContent = minSlider.value;
  $("bpm-max-value").textContent = maxSlider.value;

  if (range) {
    const span = bounds.max - bounds.min || 1;
    const left = ((Number(minSlider.value) - bounds.min) / span) * 100;
    const width = ((Number(maxSlider.value) - Number(minSlider.value)) / span) * 100;
    range.style.left = `${left}%`;
    range.style.width = `${width}%`;
  }
}

function applyBpmSliderFilters() {
  const bounds = getBpmBounds();
  const minVal = Number($("bpm-min-slider").value);
  const maxVal = Number($("bpm-max-slider").value);
  state.filters.bpm_min = minVal > bounds.min ? String(minVal) : "";
  state.filters.bpm_max = maxVal < bounds.max ? String(maxVal) : "";
}

function onBpmSliderInput() {
  const minSlider = $("bpm-min-slider");
  const maxSlider = $("bpm-max-slider");
  let minVal = Number(minSlider.value);
  let maxVal = Number(maxSlider.value);
  if (minVal > maxVal) {
    if (document.activeElement === minSlider) {
      maxSlider.value = String(minVal);
      maxVal = minVal;
    } else {
      minSlider.value = String(maxVal);
      minVal = maxVal;
    }
  }
  applyBpmSliderFilters();
  syncBpmSliderUI();
  scheduleSaveSettings();
  loadTracks();
}

function renderFavoriteChip() {
  const container = $("favorite-chips");
  if (!container) return;
  container.innerHTML = "";
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "chip chip-favorite" + (state.filters.favorite ? " active" : "");
  btn.textContent = "★";
  btn.title = "Nur Favoriten";
  btn.addEventListener("click", () => {
    state.filters.favorite = !state.filters.favorite;
    renderFavoriteChip();
    scheduleSaveSettings();
    loadTracks();
  });
  container.appendChild(btn);
}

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

function trackCountLabel(count) {
  const n = Number(count) || 0;
  return `${n} track${n === 1 ? "" : "s"}`;
}

function tracklistUsageCount(albumId) {
  return state.tracklistUsage[String(albumId)] || 0;
}

function tracklistItemLabel(album) {
  return albumPrimaryName(album);
}

function sortAlbumsForTracklistFilter(albums) {
  return [...albums].sort((a, b) => {
    const usageDiff = tracklistUsageCount(b.id) - tracklistUsageCount(a.id);
    if (usageDiff !== 0) return usageDiff;
    if (a.is_inbox && !b.is_inbox) return -1;
    if (!a.is_inbox && b.is_inbox) return 1;
    return tracklistItemLabel(a).localeCompare(tracklistItemLabel(b), "de");
  });
}

function bumpTracklistUsage(value) {
  if (!value || value === "unassigned") return;
  const id = String(value);
  state.tracklistUsage[id] = (state.tracklistUsage[id] || 0) + 1;
}

async function renderTracklistFilterList() {
  const container = $("tracklist-filter-list");
  if (!container) return;
  container.innerHTML = "";

  const albums = await api("list_albums");
  const unassignedCount = state.filterOptions.unassigned_count ?? 0;

  const unassignedBtn = document.createElement("button");
  unassignedBtn.type = "button";
  unassignedBtn.className = "album-list-item"
    + (state.filters.tracklist === "unassigned" ? " active" : "");
  unassignedBtn.innerHTML =
    `<span class="tracklist-item-label">Ohne Tracklist</span>`
    + `<span class="tracklist-item-count">${trackCountLabel(unassignedCount)}</span>`;
  unassignedBtn.title = "Nur Tracks, die auf keiner Tracklist sind";
  unassignedBtn.addEventListener("click", () => {
    state.filters.tracklist = state.filters.tracklist === "unassigned" ? "" : "unassigned";
    void renderTracklistFilterList();
    scheduleSaveSettings();
    void loadTracks();
  });
  container.appendChild(unassignedBtn);

  sortAlbumsForTracklistFilter(albums).forEach((album) => {
    const value = String(album.id);
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "album-list-item"
      + (album.is_inbox ? " inbox" : "")
      + (state.filters.tracklist === value ? " active" : "");
    btn.dataset.albumId = value;
    btn.innerHTML =
      `<span class="tracklist-item-label">${albumPrimaryName(album)}</span>`
      + `<span class="tracklist-item-count">${trackCountLabel(album.track_count ?? 0)}</span>`;
    btn.addEventListener("click", () => {
      const next = state.filters.tracklist === value ? "" : value;
      state.filters.tracklist = next;
      if (next) bumpTracklistUsage(next);
      void renderTracklistFilterList();
      scheduleSaveSettings();
      void loadTracks();
    });
    container.appendChild(btn);
  });
}

async function renderFilterOptions() {
  const keySelect = $("filter-key");
  keySelect.innerHTML = '<option value="">Any key</option>';
  state.filterOptions.keys.forEach((key) => {
    const opt = document.createElement("option");
    opt.value = key;
    opt.textContent = key;
    keySelect.appendChild(opt);
  });
  keySelect.value = state.filters.key;
  renderFavoriteChip();
  renderFormatChips();
  renderChips("genre-chips", state.filterOptions.genres, state.filters.genre, "genre");
  renderChips("mood-chips", state.filterOptions.moods, state.filters.mood, "mood");
  await renderTracklistFilterList();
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

function closeAllDropdowns() {
  document.querySelectorAll(".add-dropdown").forEach((el) => el.classList.add("hidden"));
  state.openDropdown = null;
}

function buildAddSplitButton(track = null) {
  const wrap = document.createElement("div");
  wrap.className = "add-split";
  const source = getActiveTracklistAlbumId();
  const disabled = !track && !state.selectedTrackIds.size;
  for (const copy of [false, true]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "add-main";
    button.textContent = copy ? "Add" : "Move";
    button.title = copy ? "Zu einer weiteren Playlist hinzufügen" : "Aus der aktuellen Playlist verschieben";
    button.disabled = disabled || (!copy && !source);
    button.onclick = async (event) => {
      event.stopPropagation();
      closeAllDropdowns();
      dropdown.classList.remove("hidden");
      state.openDropdown = dropdown;
      const ids = track ? [track.id] : getSelectedTrackIds();
      await renderTransferChoices(dropdown, source, copy, async (album, position) => {
        if (!copy) await transferLibrarySelection(source, album.id, ids, false, position);
        else if (track) await addTrackToAlbum(track.id, album.id, position);
        else await bulkAddToAlbum(album.id, ids, position);
      }, () => openCreateAlbumModal(track, null, copy));
    };
    wrap.appendChild(button);
  }
  const dropdown = document.createElement("div");
  dropdown.className = "add-dropdown hidden";
  wrap.appendChild(dropdown);
  return wrap;
}

function defaultTracklistInsertPosition() {
  return state.tracklistAddPosition === "start" ? 1 : null;
}

function rememberTracklistAddPosition(position, trackCount = null) {
  if (position === 1) {
    state.tracklistAddPosition = "start";
  } else if (
    position === null
    || position === undefined
    || (trackCount != null && position === trackCount + 1)
  ) {
    state.tracklistAddPosition = "end";
  }
  scheduleSaveSettings();
}

async function refreshLibraryAfterTracklistChange() {
  if (state.view !== "library") return;
  state.filterOptions = await api("get_filter_options");
  await renderTracklistFilterList();
  await loadTracks();
}

async function addTrackToAlbum(trackId, albumId, position = undefined) {
  const pos = position === undefined ? defaultTracklistInsertPosition() : position;
  const res = await api("add_to_tracklist", albumId, trackId, pos);
  if (!res.ok) {
    showToast(res.error || "Could not add track");
    return res;
  }
  if (res.already_exists) {
    showToast(`Already in ${res.album_label}`);
    return res;
  }
  state.activeAlbum = { id: albumId, label: res.album_label };
  bumpTracklistUsage(albumId);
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
    await refreshLibraryAfterTracklistChange();
  });
  if (state.view === "albums" && state.currentAlbumId === albumId) {
    await loadAlbumDetail(albumId);
  }
  await refreshLibraryAfterTracklistChange();
  return res;
}

function getSelectedTrackIds() {
  return [...state.selectedTrackIds];
}

function selectedTracksReadyForFileOps() {
  const ids = getSelectedTrackIds();
  if (!ids.length) return false;
  return ids.every((id) => {
    const track = state.tracks.find((t) => t.id === id);
    return track && track.bpm && track.key;
  });
}

function getActiveTracklistAlbumId() {
  const value = state.filters.tracklist;
  if (!value || value === "unassigned") return null;
  const id = parseInt(value, 10);
  return Number.isFinite(id) ? id : null;
}

function updateFileActionButtons() {
  updateInstrumentalActions("library");
  $("refresh-track-btn").disabled = state.selectedTrackIds.size !== 1;
  const hasSelection = state.selectedTrackIds.size > 0;
  const ready = hasSelection && selectedTracksReadyForFileOps();
  const activeTracklistId = getActiveTracklistAlbumId();
  for (const id of ["save-tags-btn", "rename-files-btn", "save-changes-btn"]) {
    const btn = $(id);
    if (btn) btn.disabled = !ready;
  }
  const analyzeBtn = $("analyze-tags-btn");
  if (analyzeBtn) analyzeBtn.disabled = !hasSelection;
  for (const id of ["delete-tracks-btn"]) {
    const btn = $(id);
    if (btn) btn.disabled = !hasSelection;
  }
  const removeBtn = $("remove-from-tracklist-btn");
  if (removeBtn) removeBtn.disabled = !hasSelection;
}

function refreshBulkMetaCellStyling() {
  const bulk = state.selectedTrackIds.size > 1;
  document.querySelectorAll("#track-table-body tr").forEach((tr, index) => {
    const track = state.tracks[index];
    if (!track) return;
    const inSel = state.selectedTrackIds.has(track.id);
    const tagCells = tr.querySelectorAll("td.col-tag");
    const artistTd = tagCells[0];
    const composerTd = tagCells[1];
    for (const [td, label] of [[artistTd, "Artist"], [composerTd, "Composer"]]) {
      if (!td) continue;
      td.classList.toggle("bulk-meta-target", bulk && inSel);
      const input = td.querySelector(".track-tag-input");
      if (input) applyBulkMetaPlaceholder(input, track.id, label);
    }
  });
}

function updateSelectionBar() {
  renderBulkAddButton();
  updateFileActionButtons();
  refreshBulkMetaCellStyling();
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

function currentPlaybackTrackId() {
  return playbackTrackIdFromAudio() ?? normalizeTrackId(state.selectedId);
}

function rowClassesForTrack(track) {
  const classes = [];
  if (state.selectedTrackIds.has(track.id)) classes.push("marked");
  if (sameTrackId(track.id, currentPlaybackTrackId())) {
    classes.push("now-playing");
    if (isTrackPlaying(track.id)) classes.push("is-playing");
  }
  return classes.join(" ");
}

function updateRowClasses() {
  document.querySelectorAll("#track-table-body tr").forEach((tr, index) => {
    const track = state.tracks[index];
    if (!track) return;
    tr.className = rowClassesForTrack(track);
  });
}

function isTrackPlaying(trackId) {
  const audio = $("audio");
  const normalizedId = normalizeTrackId(trackId);
  if (normalizedId === null || !audio?.src) return false;
  if (!sameTrackId(currentPlaybackTrackId(), normalizedId)) return false;
  if (!sameTrackId(playbackTrackIdFromAudio(), normalizedId)) return false;
  return state.playing || !audio.paused;
}

function rowPlayButtonLabel(trackId) {
  return isTrackPlaying(trackId) ? "⏸" : "▶";
}

function updateRowPlayButtons() {
  document.querySelectorAll("#track-table-body tr").forEach((tr, index) => {
    const track = state.tracks[index];
    if (!track) return;
    const btn = tr.querySelector(".btn-row-play");
    if (btn) btn.textContent = rowPlayButtonLabel(track.id);
  });
  const albumTracks = state.currentAlbum?.tracks || [];
  const trackByAlbumTrackId = new Map(
    albumTracks.map((track) => [Number(track.album_track_id), track]),
  );
  $("album-tracklist")?.querySelectorAll(".album-track-row").forEach((row) => {
    const track = trackByAlbumTrackId.get(Number(row.dataset.id));
    if (!track) return;
    const btn = row.querySelector(".album-track-play");
    if (btn) btn.textContent = rowPlayButtonLabel(track.id);
  });
}

function updatePlaybackRowClasses() {
  updateRowClasses();
  updateAlbumRowClasses();
  updateRowPlayButtons();
  syncTrackVizElements();
}

async function handleRowPlayClick(trackId) {
  const audio = $("audio");
  const normalizedId = normalizeTrackId(trackId);
  if (normalizedId === null) return;

  if (sameTrackId(state.selectedId, normalizedId) && sameTrackId(playbackTrackIdFromAudio(), normalizedId)) {
    if (audio.paused) {
      await startAudioPlayback(audio);
      state.playing = true;
      $("play-btn").textContent = "⏸";
    } else {
      audio.pause();
      state.playing = false;
      $("play-btn").textContent = "▶";
    }
    updatePlaybackRowClasses();
    return;
  }
  await selectTrack(normalizedId, { autoplay: true });
}

function rowIndexFromEvent(e) {
  const tbody = $("track-table-body");
  const row = (e.target instanceof Element ? e.target : null)?.closest("#track-table-body tr")
    || document.elementFromPoint(e.clientX, e.clientY)?.closest("#track-table-body tr");
  if (!row || !tbody.contains(row)) return -1;
  return [...tbody.querySelectorAll("tr")].indexOf(row);
}

function dragSelectRowIndex(e) {
  const direct = rowIndexFromEvent(e);
  if (direct >= 0) return direct;
  const tbody = $("track-table-body");
  const rows = tbody ? [...tbody.querySelectorAll("tr")] : [];
  if (!rows.length) return -1;
  const y = e.clientY;
  const firstRect = rows[0].getBoundingClientRect();
  const lastRect = rows[rows.length - 1].getBoundingClientRect();
  if (y < firstRect.top) return 0;
  if (y > lastRect.bottom) return rows.length - 1;
  return -1;
}

function selectLibraryRowForHandle(trackId, index, e) {
  if (state.selectedTrackIds.has(trackId)) return;
  if (e.metaKey || e.ctrlKey) {
    state.selectedTrackIds.add(trackId);
  } else {
    state.selectedTrackIds.clear();
    state.selectedTrackIds.add(trackId);
  }
  state.lastSelectedIndex = index;
  updateSelectionBar();
  updateRowClasses();
}

function selectAlbumRowForHandle(albumTrackId, index, e) {
  if (state.selectedAlbumTrackIds.has(albumTrackId)) return;
  if (e.metaKey || e.ctrlKey) {
    state.selectedAlbumTrackIds.add(albumTrackId);
  } else {
    state.selectedAlbumTrackIds.clear();
    state.selectedAlbumTrackIds.add(albumTrackId);
  }
  state.lastSelectedAlbumIndex = index;
  updateAlbumSelectionBar();
  updateAlbumRowClasses();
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
  const startedInEmpty = dragSelect.startedInEmpty;
  dragSelect.active = false;
  dragSelect.dragged = false;
  dragSelect.startedInEmpty = false;
  document.querySelector(".table-wrap")?.classList.remove("is-drag-selecting");

  if (startIndex === null) {
    if (!wasDrag && startedInEmpty) {
      state.selectedTrackIds.clear();
      updateSelectionBar();
      updateRowClasses();
    }
    return;
  }

  if (wasDrag) {
    const endIndex = dragSelectRowIndex(e);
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
  if (!tableWrap) return;

  tableWrap.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || state.view !== "library") return;
    if (e.target.closest("button, .add-split, input, .drag-handle, thead")) return;

    const index = rowIndexFromEvent(e);
    const startedInEmpty = index < 0;

    dragSelect.active = true;
    dragSelect.dragged = false;
    dragSelect.startedInEmpty = startedInEmpty;
    dragSelect.startIndex = startedInEmpty ? null : index;
    dragSelect.startY = e.clientY;
    dragSelect.additive = e.metaKey || e.ctrlKey;
    dragSelect.anchorIds = dragSelect.additive ? new Set(state.selectedTrackIds) : null;
    tableWrap.classList.add("is-drag-selecting");
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!dragSelect.active) return;

    if (!dragSelect.dragged && Math.abs(e.clientY - dragSelect.startY) > 4) {
      dragSelect.dragged = true;
    }
    if (!dragSelect.dragged) return;

    let index = dragSelectRowIndex(e);
    if (index < 0) return;

    if (dragSelect.startIndex === null) {
      dragSelect.startIndex = index;
    }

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

  initLibraryTracklistDnd(tbody);

  tbody.addEventListener("dblclick", (e) => {
    if (state.view !== "library") return;
    if (e.target.closest("button, .add-split, input")) return;
    const index = rowIndexFromEvent(e);
    if (index < 0) return;
    const track = state.tracks[index];
    if (!track) return;
    e.preventDefault();
    enableRepeatOneTrack(track.id);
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
  $("bulk-add-split").replaceChildren(buildAddSplitButton());
}

function buildTracklistPositionSelect(albums) {
  const posWrap = document.createElement("div");
  posWrap.className = "dropdown-position";
  posWrap.innerHTML = `
    <label>Position</label>
    <select class="dropdown-pos-select">
      <option value="1">Beginning of tracklist</option>
      <option value="">End of tracklist</option>
    </select>
  `;
  const select = posWrap.querySelector("select");
  select.value = state.tracklistAddPosition === "start" ? "1" : "";
  const active = state.activeAlbum;
  if (active) {
    const album = albums.find((a) => a.id === active.id) || active;
    for (let i = 2; i <= (album.track_count || 0); i++) {
      const opt = document.createElement("option");
      opt.value = String(i);
      opt.textContent = String(i);
      select.appendChild(opt);
    }
    const endPos = (album.track_count || 0) + 1;
    if (endPos > 1) {
      const endOpt = document.createElement("option");
      endOpt.value = String(endPos);
      endOpt.textContent = `${endPos} (end)`;
      select.appendChild(endOpt);
    }
  }
  select.addEventListener("change", () => {
    const value = select.value;
    const pos = value ? parseInt(value, 10) : null;
    const activeAlbum = state.activeAlbum
      ? albums.find((a) => a.id === state.activeAlbum.id)
      : null;
    rememberTracklistAddPosition(pos, activeAlbum?.track_count ?? null);
  });
  return posWrap;
}

async function bulkAddToAlbum(albumId, trackIds = null, position = undefined) {
  const ids = trackIds || getSelectedTrackIds();
  if (!ids.length) return;
  const pos = position === undefined ? defaultTracklistInsertPosition() : position;
  let res;
  try {
    res = await api("add_many_to_tracklist", albumId, ids, pos);
  } catch (err) {
    showToast(`Could not add tracks: ${err}`);
    return;
  }
  if (!res.ok) {
    showToast(res.error || "Could not add tracks");
    return;
  }
  state.activeAlbum = { id: albumId, label: res.album_label };
  bumpTracklistUsage(albumId);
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
  await refreshLibraryAfterTracklistChange();
}

function formatFileActionErrors(errors, limit = 3) {
  if (!errors?.length) return "";
  const shown = errors.slice(0, limit);
  const extra = errors.length > limit ? ` (+${errors.length - limit} more)` : "";
  return ` — ${shown.join("; ")}${extra}`;
}

let confirmModalResolve = null;

function closeConfirmModal() {
  $("confirm-modal-overlay").classList.add("hidden");
}

function showConfirmModal(message) {
  return new Promise((resolve) => {
    $("confirm-modal-msg").textContent = message;
    $("confirm-modal-overlay").classList.remove("hidden");
    confirmModalResolve = (result) => {
      closeConfirmModal();
      confirmModalResolve = null;
      resolve(result);
    };
  });
}

function trackHasTagsOnDisk(track) {
  const fromTags = track.fields_from_tags || [];
  const tagFields = ["genre", "mood", "instruments"];
  return tagFields.some((field) => fromTags.includes(field));
}

function selectedTracksWithIds(trackIds = null) {
  const ids = trackIds || getSelectedTrackIds();
  return ids
    .map((id) => state.tracks.find((t) => t.id === id))
    .filter(Boolean);
}

async function confirmOverwriteForTracks(tracks) {
  const withTags = tracks.filter(trackHasTagsOnDisk);
  if (!withTags.length) return "overwrite";
  const message =
    `${withTags.length} of ${tracks.length} selected track(s) already had genre, mood, or instruments in the file — these will be replaced.`;
  return showConfirmModal(message);
}

function filterTrackIdsByOverwriteMode(trackIds, mode) {
  if (mode !== "skip") return trackIds;
  const skipIds = new Set(
    selectedTracksWithIds(trackIds)
      .filter(trackHasTagsOnDisk)
      .map((track) => track.id)
  );
  return trackIds.filter((id) => !skipIds.has(id));
}

async function runFileAction(method, { successLabel, confirmOverwrite = false, withTagMeta = false }) {
  let trackIds = getSelectedTrackIds();
  if (!trackIds.length) return;
  if (!selectedTracksReadyForFileOps()) {
    showToast("Selected tracks need BPM and key");
    return;
  }

  if (confirmOverwrite) {
    const mode = await confirmOverwriteForTracks(selectedTracksWithIds(trackIds));
    if (mode === "cancel") return;
    trackIds = filterTrackIdsByOverwriteMode(trackIds, mode);
    if (!trackIds.length) {
      showToast("No tracks left to process");
      return;
    }
  }

  const tagMeta = getTagMeta();
  const res = withTagMeta
    ? await api(method, trackIds, tagMeta.artist, tagMeta.composer)
    : await api(method, trackIds);
  if (!res.ok) {
    showToast(res.error || "Operation failed");
    return;
  }

  const errors = res.errors || [];
  const parts = [successLabel];
  if (res.analyzed != null) parts.push(`${res.analyzed} analysed`);
  if (res.tagged != null) parts.push(`${res.tagged} tagged`);
  if (res.renamed != null) parts.push(`${res.renamed} renamed`);
  if (res.removed != null) parts.push(`${res.removed} removed`);
  if (res.skipped) parts.push(`${res.skipped} skipped`);
  showToast(parts.join(" · ") + formatFileActionErrors(errors));
  await loadTracks();
}

async function removeTracksFromActiveTracklist() {
  const albumId = getActiveTracklistAlbumId();
  const trackIds = getSelectedTrackIds();
  if (!trackIds.length) return;

  let res;
  try {
    res = albumId
      ? await api("remove_tracks_from_tracklist", albumId, trackIds)
      : await api("remove_tracks_from_tracklists", trackIds);
  } catch (err) {
    showToast(`Could not remove tracks: ${err}`);
    return;
  }
  if (!res.ok) {
    showToast(res.error || "Could not remove tracks");
    return;
  }
  if (!res.removed) {
    showToast(albumId ? "Not on this tracklist" : "Not on any tracklist");
    return;
  }

  const snapshots = res.snapshots || [];
  const label = albumId
    ? (res.removed === 1
      ? `Removed from ${res.album_label}`
      : `${res.removed} removed from ${res.album_label}`)
    : (res.removed === 1
      ? "Removed from 1 tracklist"
      : `Removed from ${res.removed} tracklists`);
  showUndoToast(label, async () => {
    for (const snapshot of [...snapshots].sort((a, b) => a.position - b.position)) {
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
    }
    showToast("Remove undone");
    await refreshLibraryAfterTracklistChange();
  });

  clearSelection();
  await refreshLibraryAfterTracklistChange();
}

async function analyzeTagsFromSelection() {
  const trackIds = getSelectedTrackIds();
  if (!trackIds.length) return;
  const tagMeta = getTagMeta();
  let res;
  try {
    res = await api("analyze_tags", trackIds, tagMeta.artist, tagMeta.composer);
  } catch (err) {
    showToast(`Analyse fehlgeschlagen: ${err}`);
    return;
  }
  if (!res.ok) {
    showToast(res.error || "Analyse fehlgeschlagen");
    return;
  }
  const errors = res.errors || [];
  const parts = [];
  if (res.analyzed) parts.push(`${res.analyzed} analysiert`);
  if (res.tagged) parts.push(`${res.tagged} in Dateien geschrieben`);
  if (!res.analyzed && res.skipped) parts.push(`${res.skipped} bereits vollständig`);
  const label = parts.length ? parts.join(" · ") : "Keine fehlenden Tags";
  showToast(label + formatFileActionErrors(errors));
  await loadTracks();
}

async function deleteTracksFromLibrary(trackIds, { clearSelectionFn, afterDelete } = {}) {
  if (!trackIds.length) return;
  const label = trackIds.length === 1 ? "1 track" : `${trackIds.length} tracks`;
  const confirmed = window.confirm(
    `Move ${label} to Trash and remove from library?`
  );
  if (!confirmed) return;

  let res;
  try {
    res = await api("delete_tracks", trackIds);
  } catch (err) {
    showToast(`Could not delete tracks: ${err}`);
    return;
  }
  if (!res.ok) {
    showToast(res.error || "Could not delete tracks");
    return;
  }

  if (trackIds.some((id) => sameTrackId(id, state.selectedId))) {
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
    updatePlaybackRowClasses();
  }

  const snapshots = res.snapshots || [];
  clearSelectionFn?.();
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
      if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
      updateTransportButtons();
    });
  } else {
    showToast(message);
  }
  await afterDelete?.();
  await loadTracks();
  updateTransportButtons();
}

async function deleteSelectedTracks() {
  await deleteTracksFromLibrary(getSelectedTrackIds(), { clearSelectionFn: clearSelection });
}

async function deleteSelectedAlbumTracks() {
  const trackIds = getAlbumTracksByIds(getSelectedAlbumTrackIds()).map((track) => track.id);
  await deleteTracksFromLibrary(trackIds, {
    clearSelectionFn: clearAlbumSelection,
    afterDelete: async () => {
      if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
    },
  });
}

let instrumentalJob = false;
let instrumentalProgress = "";

function selectedInstrumentalTracks(prefix) {
  return prefix === "album" ? getAlbumTracksByIds(getSelectedAlbumTrackIds())
    : state.tracks.filter(track => state.selectedTrackIds.has(track.id));
}

function updateInstrumentalActions(prefix) {
  const tracks = selectedInstrumentalTracks(prefix);
  const mark = $(`${prefix}-instrumental-mark`);
  const create = $(`${prefix}-instrumental-create`);
  mark.disabled = !tracks.length;
  mark.textContent = tracks.length && tracks.every(track => track.instrumental_piece)
    ? "Beat-Markierung entfernen" : "Als Beat markieren";
  mark.title = mark.textContent;
  const eligible = tracks.filter(track => !track.instrumental_piece && !track.has_instrumental);
  create.hidden = eligible.length === 0;
  create.disabled = instrumentalJob;
  const status = instrumentalJob ? "Beat " + instrumentalProgress + " …"
    : eligible.length > 1 ? "Beats erstellen (" + eligible.length + ") …" : "Beat erstellen …";
  create.textContent = status;
}

async function reloadInstrumentalTracks() {
  if (state.view === "albums" && state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
  else await loadTracks();
}

function bindInstrumentalActions(prefix) {
  $(""+prefix+"-instrumental-mark").onclick = async () => {
    const tracks = selectedInstrumentalTracks(prefix);
    if (!tracks.length) return;
    try {
      await api("mark_instrumental_pieces", tracks.map(t => t.id), !tracks.every(t => t.instrumental_piece));
      await reloadInstrumentalTracks();
    } catch (err) { showToast(String(err)); }
  };
  $(""+prefix+"-instrumental-create").onclick = async () => {
    const [track] = selectedInstrumentalTracks(prefix);
    if (!track || instrumentalJob) return;
    let started;
    try {
      started = await api("create_instrumentals", selectedInstrumentalTracks(prefix).map(item => item.id));
    } catch (err) {
      showToast(String(err));
      return;
    }
    if (!started.ok) { showToast(started.error); return; }
    if (started.already_exists) {
      await reloadInstrumentalTracks();
      if (started.skipped) showToast(started.skipped + " Songs übersprungen");
      return;
    }
    instrumentalJob = true;
    instrumentalProgress = "0/" + started.total;
    showToast("Beats werden erstellt. Beim ersten Einsatz kann der Modell-Download etwas dauern.");
    updateInstrumentalActions("library");
    updateInstrumentalActions("album");
    const poll = setInterval(async () => {
      try {
        const job = await api("instrumental_job_status");
        instrumentalProgress = job.done + "/" + job.total;
        updateInstrumentalActions("library");
        updateInstrumentalActions("album");
        if (job.running) return;
        clearInterval(poll);
        instrumentalJob = false;
        await reloadInstrumentalTracks();
        instrumentalProgress = "";
        if (job.error) showToast("Fehler bei der Beat-Erstellung: " + job.error);
        else showToast("Beats erstellt: " + job.done + (job.skipped ? " · übersprungen: " + job.skipped : ""));
      } catch (err) {
        clearInterval(poll);
        instrumentalJob = false;
        instrumentalProgress = "";
        showToast(String(err));
      } finally {
        updateInstrumentalActions("library");
        updateInstrumentalActions("album");
      }
    }, 1000);
  };
}

function appendFormatBadges(container, track) {
  const formats = [...(track.formats ?? (track.format ? [track.format] : []))];
  for (const format of formats) {
    const preview = ["MP3", "WAV"].includes(format);
    const badge = document.createElement(preview ? "button" : "span");
    badge.className = `format-badge format-${format.toLowerCase()}`;
    badge.textContent = format;
    if (preview) {
      badge.type = "button";
      const isDefault = track.playback_preference === format;
      badge.classList.toggle("is-default-format", isDefault);
      badge.title = isDefault ? `${format} ist Standard. Shift-Klick ändert den Standard.`
        : `${format} vorhören. Shift-Klick setzt es als Standard.`;
      badge.setAttribute("aria-label", `${track.display_name} als ${format} vorhören`);
      badge.onclick = async (event) => {
        event.stopPropagation();
        if (event.shiftKey) {
          const result = await api("set_playback_preference", track.id, format);
          if (!result.ok) { showToast(result.error); return; }
          track.playback_preference = format;
          await refreshPlaybackPreferenceBadges(track.id);
          await playTrack(track.id, { autoplay: true, force: true });
          showToast(format + " ist jetzt der Standard für " + track.display_name);
          return;
        }
        void playTrack(track.id, { autoplay: true, format });
      };
    }
    container.appendChild(badge);
  }
  if (track.has_instrumental) {
    const badge = document.createElement("button");
    badge.type = "button";
    badge.className = "format-badge beat-badge is-beat-version";
    badge.textContent = "Beat";
    const isDefault = track.playback_preference === "Beat-Version";
    badge.classList.toggle("is-default-format", isDefault);
    badge.title = isDefault ? "Beat ist Standard. Shift-Klick ändert den Standard."
      : "Beat vorhören. Shift-Klick setzt es als Standard.";
    badge.setAttribute("aria-label", `${track.display_name} als Beat vorhören`);
    badge.onclick = async (event) => {
      event.stopPropagation();
      if (event.shiftKey) {
        const result = await api("set_playback_preference", track.id, "Beat-Version");
        if (!result.ok) { showToast(result.error); return; }
        track.playback_preference = "Beat-Version";
        await refreshPlaybackPreferenceBadges(track.id);
        await playTrack(track.id, { autoplay: true, force: true });
        showToast("Beat ist jetzt der Standard für " + track.display_name);
        return;
      }
      void playTrack(track.id, { autoplay: true, format: "Beat-Version" });
    };
    container.appendChild(badge);
  }
}

function appendBeatBadge(container, track) {
  if (track.instrumental_piece) container.appendChild(document.createTextNode("Beat · "));
}

function buildTrackCommentButton(track) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "track-comment-button" + (track.notes?.trim() ? " has-comment" : "");
  button.title = track.notes?.trim() ? "Kommentar bearbeiten" : "Kommentar hinzufügen";
  button.setAttribute("aria-label", button.title);
  button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4.5h14A2.5 2.5 0 0 1 21.5 7v7A2.5 2.5 0 0 1 19 16.5h-8.2L5 20.5v-4A2.5 2.5 0 0 1 2.5 14V7A2.5 2.5 0 0 1 5 4.5Z"></path></svg>';
  button.addEventListener("click", (event) => {
    event.stopPropagation();
    openTrackCommentModal(track);
  });
  button.addEventListener("mousedown", (event) => event.stopPropagation());
  return button;
}

function buildPlaylistFavoriteButton(track) {
  const star = document.createElement("button");
  star.type = "button";
  star.className = "star" + (track.favorite ? " active" : "");
  star.textContent = track.favorite ? "★" : "☆";
  star.title = track.favorite ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen";
  star.setAttribute("aria-label", star.title);
  star.addEventListener("click", async (event) => {
    event.stopPropagation();
    const previous = Boolean(track.favorite);
    const result = await api("toggle_favorite", track.id);
    if (!result.ok) { showToast(result.error || "Favorit konnte nicht geändert werden."); return; }
    track.favorite = Boolean(result.favorite);
    const update = () => {
      star.className = "star" + (track.favorite ? " active" : "");
      star.textContent = track.favorite ? "★" : "☆";
      star.title = track.favorite ? "Aus Favoriten entfernen" : "Zu Favoriten hinzufügen";
      star.setAttribute("aria-label", star.title);
    };
    update();
    const libraryTrack = state.tracks.find((item) => item.id === track.id);
    if (libraryTrack) libraryTrack.favorite = track.favorite;
    showUndoToast(
      track.favorite ? "Zu Favoriten hinzugefügt" : "Aus Favoriten entfernt",
      async () => {
        const undone = await api("set_favorite", track.id, previous);
        if (!undone.ok) { showToast(undone.error || "Favorit konnte nicht wiederhergestellt werden."); return; }
        track.favorite = previous;
        if (libraryTrack) libraryTrack.favorite = previous;
        update();
        showToast("Favorit wiederhergestellt");
      }
    );
  });
  return star;
}

async function refreshPlaybackPreferenceBadges(trackId) {
  if (state.view === "library") await loadTracks();
  else if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
}

function renderTracks() {
  const tbody = $("track-table-body");
  tbody.innerHTML = "";
  state.tracks.forEach((track, index) => {
    const tr = document.createElement("tr");
    tr.className = rowClassesForTrack(track);
    tr.dataset.trackId = String(track.id);

    const playTd = document.createElement("td");
    playTd.className = "col-play";
    const playBtn = document.createElement("button");
    playBtn.className = "btn-row-play";
    playBtn.textContent = rowPlayButtonLabel(track.id);
    playBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      void handleRowPlayClick(track.id);
    });
    playTd.appendChild(playBtn);

    const nameTd = document.createElement("td");
    nameTd.className = "col-name";
    const nameWrap = document.createElement("div");
    nameWrap.className = "track-name-cell";
    const dragHandle = document.createElement("span");
    dragHandle.className = "drag-handle library-drag-handle";
    dragHandle.draggable = true;
    dragHandle.title = "Auf eine Playlist ziehen zum Verschieben · ⌥ gedrückt halten zum Kopieren";
    dragHandle.textContent = "⋮⋮";
    dragHandle.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      selectLibraryRowForHandle(track.id, index, e);
    });
    nameWrap.appendChild(dragHandle);
    appendFormatBadges(nameWrap, track);
    const nameLabel = document.createElement("span");
    nameLabel.className = "track-name-text";
    nameLabel.textContent = displayTrackTitle(track.display_name);
    nameLabel.title = track.display_name;
    bindTrackTitleRename(track, nameWrap, nameLabel);
    nameWrap.appendChild(nameLabel);
    nameWrap.appendChild(buildTrackCommentButton(track));
    nameTd.appendChild(nameWrap);

    const artistTd = buildEditableTagCell(track, "artist", track.artist || "", { bulkApply: true });
    const composerTd = buildEditableTagCell(track, "composer", track.composer || "", { bulkApply: true });
    const instrumentalTd = document.createElement("td");
    instrumentalTd.className = "col-instrumental";
    instrumentalTd.textContent = track.instrumental_piece ? "✓" : "";
    if (track.instrumental_piece) instrumentalTd.setAttribute("aria-label", "Als Instrumental markiert");
    const bpmTd = document.createElement("td");
    bpmTd.textContent = track.bpm || "—";
    const keyTd = document.createElement("td");
    keyTd.textContent = track.key || "—";
    const genreTd = buildEditableTagCell(track, "genre", track.genre || "", { listField: "genres" });
    const moodTd = buildEditableTagCell(track, "mood", track.mood || "", { listField: "moods" });
    const instrumentsTd = buildEditableTagCell(
      track,
      "instruments_label",
      track.instruments_label || "",
      { listField: "instruments" }
    );
    const metaTds = [artistTd, composerTd, bpmTd, keyTd, genreTd, moodTd, instrumentsTd];

    const tracklistsTd = document.createElement("td");
    tracklistsTd.className = "col-tracklists";
    const albums = track.albums || [];
    if (!albums.length) {
      tracklistsTd.textContent = "—";
    } else {
      albums.forEach((label) => {
        const badge = document.createElement("span");
        badge.className = "album-tag";
        badge.textContent = label;
        tracklistsTd.appendChild(badge);
      });
    }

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
    tr.dataset.playbackId = String(track.id);

    tr.appendChild(playTd);
    tr.appendChild(nameTd);
    tr.appendChild(tracklistsTd);
    tr.appendChild(instrumentalTd);
    tr.appendChild(dateTd);
    tr.appendChild(starTd);
    tr.appendChild(addTd);
    metaTds.forEach((td) => tr.appendChild(td));
    tbody.appendChild(tr);
  });
}

async function loadTracks() {
  showError($("library-error"), null);
  try {
    const payload = await api(
      "get_tracks",
      state.filters.name.trim() || null,
      state.filters.bpm_min || null,
      state.filters.bpm_max || null,
      state.filters.key || null,
      state.filters.genre || null,
      state.filters.mood || null,
      state.filters.instrument || null,
      state.filters.format || null,
      state.filters.tracklist || null,
      state.filters.favorite,
      state.sortBy,
      state.sortDir,
    );
    state.tracks = payload.tracks;
    updateResultCount(payload.total);
    if (
      payload.total === 0
      && (state.filters.tracklist === "unassigned" || state.filters.tracklist)
    ) {
      showError(
        $("library-error"),
        state.filters.tracklist === "unassigned"
          ? "Keine Tracks ohne Tracklist — alle sind bereits auf „Neu“ oder einer Playlist."
          : "Keine Tracks auf dieser Tracklist."
      );
    }
    renderTracks();
    updateTransportButtons();
    scrollPlayingTrackToTop();
    scheduleSaveSettings();
  } catch (err) {
    showError($("library-error"), `Could not load tracks: ${err}`);
  }
}

function syncFilterNameInputs(value) {
  const v = value ?? state.filters.name ?? "";
  for (const id of ["filter-name", "filter-name-album"]) {
    const el = $(id);
    if (el && el.value !== v) el.value = v;
  }
}

function trackMatchesNameFilter(track, query) {
  const term = query.trim().toLowerCase();
  if (!term) return true;
  const name = (track.display_name || "").toLowerCase();
  const key = (track.song_group_key || "").toLowerCase();
  return name.includes(term) || key.includes(term);
}

async function clearFilters() {
  state.filters = { name: "", bpm_min: "", bpm_max: "", key: "", genre: "", mood: "", instrument: "", format: "", tracklist: "", favorite: false };
  syncFilterNameInputs("");
  $("filter-key").value = "";
  await renderFilterOptions();
  scheduleSaveSettings();
  loadTracks();
}

function applyFiltersToForm() {
  syncFilterNameInputs();
  renderFavoriteChip();
  syncBpmSliderUI();
}

// --- Import ---

const IMPORT_PROGRESS_PANELS = [
  {
    progress: "import-progress",
    bar: "import-bar",
    current: "import-current",
    meta: "import-meta",
    error: "import-error",
    done: "import-done",
  },
  {
    progress: "library-import-progress",
    bar: "library-import-bar",
    current: "library-import-current",
    meta: "library-import-meta",
    error: "library-import-error",
    done: "library-import-done",
  },
];

function forEachImportPanel(run) {
  for (const ids of IMPORT_PROGRESS_PANELS) {
    run({
      progress: $(ids.progress),
      bar: $(ids.bar),
      current: $(ids.current),
      meta: $(ids.meta),
      error: $(ids.error),
      done: $(ids.done),
    });
  }
}

function showImportProgressUi() {
  forEachImportPanel(({ progress, bar, done, error }) => {
    progress?.classList.remove("hidden");
    done?.classList.add("hidden");
    showError(error, null);
    if (bar) bar.style.width = "0%";
  });
}

async function startImport(folderPath) {
  showImportProgressUi();
  const res = await api("start_import", folderPath, false);
  if (!res.ok) {
    forEachImportPanel(({ error }) => showError(error, res.error || "Import failed"));
    return;
  }
  if (state.importPoll) clearInterval(state.importPoll);
  state.importPoll = setInterval(pollImport, 400);
}

function isExternalFileDrag(e) {
  if (albumDrag.rows.length || libraryDrag.trackIds.length) return false;
  const types = e.dataTransfer?.types;
  if (!types) return false;
  const list = [...types];
  if (!list.includes("Files")) return false;
  if (list.includes("text/plain")) {
    const plain = e.dataTransfer.getData("text/plain");
    if (plain.startsWith(ALBUM_TRACK_PREFIX) || plain.startsWith(LIBRARY_TRACK_PREFIX)) {
      return false;
    }
  }
  return true;
}

function resetAlbumDragUi() {
  albumDragSelect.active = false;
  albumDragSelect.dragged = false;
  albumDrag.row = null;
  albumDrag.rows = [];
  albumDrag.id = null;
  albumDrag.insertIndex = -1;
  albumDrag.saved = false;
  albumDrag.transferred = false;
  albumDrag.copy = false;
  const list = $("album-tracklist");
  list?.classList.remove("is-drag-selecting", "is-dragging", "is-external-file-drag");
  clearAlbumDragVisuals();
  clearAlbumSidebarDropTargets();
}

async function refreshLibraryAfterImport() {
  const appState = await api("get_app_state");
  state.hasTracks = !appState.empty;
  state.inboxAlbumId = appState.inbox_album_id ?? null;
  state.activeAlbum = appState.active_album;
  if (state.hasTracks) {
    state.filterOptions = await api("get_filter_options");
    await renderFilterOptions();
  }
  resetAlbumDragUi();
  document.querySelectorAll(".is-external-file-drag")
    .forEach((el) => el.classList.remove("is-external-file-drag"));
}

function pathsFromDataTransfer(dt) {
  const paths = [];
  const files = dt?.files;
  if (!files?.length) return paths;
  for (const file of files) {
    const path = file.pywebviewFullPath || file.path;
    if (path) paths.push(path);
  }
  if (paths.length === files.length) return paths;
  // Read Finder's file URLs while WebKit still grants access to this drop.
  const urls = (dt.getData("text/uri-list") || "").split(/\r?\n/)
    .filter((line) => line && !line.startsWith("#"));
  if (urls.length !== files.length) return [];
  return urls.map((line) => new URL(line))
    .filter((url) => url.protocol === "file:" && !url.hostname)
    .map((url) => decodeURIComponent(url.pathname));
}

function resolveDropTargetAlbumId() {
  if (state.view === "albums" && state.currentAlbumId) {
    return state.currentAlbumId;
  }
  const fromFilter = getActiveTracklistAlbumId();
  if (fromFilter) return fromFilter;
  return null;
}

async function startImportPaths(paths, albumId = null) {
  showImportProgressUi();
  let res;
  try {
    res = await api("start_import_paths", paths, albumId);
  } catch (err) {
    forEachImportPanel(({ error }) => showError(error, String(err)));
    return;
  }
  if (!res.ok) {
    forEachImportPanel(({ error }) => showError(error, res.error || "Import failed"));
    return;
  }
  if (state.importPoll) clearInterval(state.importPoll);
  state.importPoll = setInterval(pollImport, 400);
}

function bindExternalFileDrop(root) {
  if (!root || root.dataset.fileDropBound) return;
  root.dataset.fileDropBound = "1";

  root.addEventListener("dragenter", (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    root.classList.add("is-external-file-drag");
  });
  root.addEventListener("dragover", (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    root.classList.add("is-external-file-drag");
  });
  root.addEventListener("dragleave", (e) => {
    if (e.relatedTarget instanceof Node && root.contains(e.relatedTarget)) return;
    root.classList.remove("is-external-file-drag");
  });
  root.addEventListener("drop", async (e) => {
    if (!isExternalFileDrag(e)) return;
    e.preventDefault();
    root.classList.remove("is-external-file-drag");
    const item = e.target.closest("[data-album-id]");
    const inSidebar = root.id === "tracklist-filter-list" || root.id === "album-list";
    if (inSidebar && !item) return;
    const albumId = item ? Number(item.dataset.albumId) : resolveDropTargetAlbumId();
    if (window.pywebview.platform === "cocoa") {
      const files = Array.from(e.dataTransfer.files);
      try {
        let paths = pathsFromDataTransfer(e.dataTransfer);
        if (!paths.length || paths.length !== files.length) {
          paths = await api("finder_drop_paths", files.map((file) => file.name));
        }
        if (!paths.length) {
          showToast("Dateipfad fehlt. Bitte über „Dateien importieren …“ auswählen.");
          return;
        }
        await startImportPaths(paths, albumId);
      } catch (err) {
        showToast(String(err));
      }
    } else {
      nativeDropAlbumId = albumId;
    }
  });
}

let nativeDropAlbumId;
let nativeFileDropInFlight = false;

window.__crateHandleFileDrop = async (paths) => {
  if (!paths?.length) return;
  if (nativeFileDropInFlight) return;
  nativeFileDropInFlight = true;
  try {
    document.querySelectorAll(".is-external-file-drag")
      .forEach((el) => el.classList.remove("is-external-file-drag"));
    await startImportPaths(paths, nativeDropAlbumId);
  } finally {
    nativeFileDropInFlight = false;
  }
};

function initExternalFileDrop() {
  for (const id of ["import-split", "tracklist-filter-list", "album-list"]) {
    bindExternalFileDrop($(id));
  }
  bindExternalFileDrop($("library-main"));
  bindExternalFileDrop($("empty-state"));
  bindExternalFileDrop($("topbar-playlist"));
  bindExternalFileDrop($("album-empty"));
  bindExternalFileDrop($("album-tracklist"));
}

async function pollImport() {
  if (state.importFinishing) return;
  const status = await api("get_import_status");
  const total = status.total || 1;
  const pct = `${Math.round((status.done / total) * 100)}%`;
  const currentLabel = status.current || "Preparing…";
  const metaLabel = `${status.done} / ${status.total}`;
  forEachImportPanel(({ bar, current, meta }) => {
    if (bar) bar.style.width = pct;
    if (current) current.textContent = currentLabel;
    if (meta) meta.textContent = metaLabel;
  });
  if (status.error) {
    clearInterval(state.importPoll);
    state.importPoll = null;
    state.importFinishing = false;
    forEachImportPanel(({ error }) => showError(error, status.error));
    resetAlbumDragUi();
    return;
  }
  if (status.complete && !status.running) {
    if (state.importFinishing) return;
    state.importFinishing = true;
    clearInterval(state.importPoll);
    state.importPoll = null;
    const stats = status.stats || {};
    const imported = stats.imported || 0;
    const doneText = `${imported} importiert · ${stats.skipped || 0} übersprungen · ${stats.failed || 0} fehlgeschlagen`;
    forEachImportPanel(({ done }) => {
      if (done) {
        done.textContent = doneText;
        done.classList.remove("hidden");
      }
    });
    const targetAlbumId = status.target_album_id ?? null;
    const targetLabel = status.target_album_label || "";
    try {
      await refreshLibraryAfterImport();
      if (targetAlbumId) {
        state.albums = await api("list_albums");
        if (state.view === "albums") await loadAlbumDetail(targetAlbumId);
        await loadTracks();
        const count = imported + (stats.skipped || 0);
        if (count > 0 || stats.skipped) {
          showToast(
            targetLabel
              ? `${count} Datei(en) → „${targetLabel}“`
              : `${count} Datei(en) importiert`
          );
        }
      } else if (imported > 0) {
        if (state.inboxAlbumId) {
          state.filters.tracklist = String(state.inboxAlbumId);
          await renderTracklistFilterList();
          scheduleSaveSettings();
        }
        await loadTracks();
        showToast(
          imported === 1
            ? "1 neuer Track in „Neu“"
            : `${imported} neue Tracks in „Neu“`
        );
      } else {
        await loadTracks();
      }
    } finally {
      state.importFinishing = false;
    }
  }
}

function formatImportFolderHint(path) {
  if (!path) return "";
  const home = path.replace(/^\/Users\/[^/]+/, "~");
  return home.length > 42 ? `…${home.slice(-39)}` : home;
}

async function renderImportDropdown(dropdown) {
  const folders = await api("list_import_folders");
  dropdown.innerHTML = "";

  folders.forEach((folder, index) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "dropdown-item" + (index === 0 ? " active" : "");
    const hint = document.createElement("span");
    hint.textContent = formatImportFolderHint(folder.path);
    btn.append(folder.label, hint);
    btn.title = folder.path;
    btn.addEventListener("click", async (e) => {
      e.stopPropagation();
      closeAllDropdowns();
      await startImport(folder.path);
    });
    dropdown.appendChild(btn);
  });

  if (folders.length) {
    const divider = document.createElement("div");
    divider.className = "dropdown-divider";
    dropdown.appendChild(divider);
  }

  const chooseBtn = document.createElement("button");
  chooseBtn.type = "button";
  chooseBtn.className = "dropdown-item";
  chooseBtn.textContent = "Anderen Ordner auswählen …";
  chooseBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    closeAllDropdowns();
    await chooseFolderAndImport();
  });
  dropdown.appendChild(chooseBtn);
}

function buildImportSplit() {
  const wrap = $("import-split");
  if (!wrap || wrap.dataset.bound) return;
  wrap.dataset.bound = "1";
  wrap.innerHTML = "";

  const main = document.createElement("button");
  main.type = "button";
  main.className = "import-main";
  main.textContent = "Dateien importieren …";
  main.title = "Audiodateien auswählen oder hier ablegen. Importiert in die ausgewählte Playlist, sonst in „Neu“. Ordnerimport über den Pfeil.";
  main.addEventListener("click", async (e) => {
    e.stopPropagation();
    await chooseFilesAndImport();
  });

  const menuBtn = document.createElement("button");
  menuBtn.type = "button";
  menuBtn.className = "import-menu-btn";
  menuBtn.textContent = "▾";
  menuBtn.title = "Ordner auswählen oder erneut scannen";
  menuBtn.setAttribute("aria-label", menuBtn.title);
  menuBtn.addEventListener("click", async (e) => {
    e.stopPropagation();
    const dropdown = wrap.querySelector(".add-dropdown");
    const isOpen = state.openDropdown === dropdown && !dropdown.classList.contains("hidden");
    if (isOpen) {
      closeAllDropdowns();
      return;
    }
    closeAllDropdowns();
    dropdown.classList.remove("hidden");
    state.openDropdown = dropdown;
    await renderImportDropdown(dropdown);
  });

  const dropdown = document.createElement("div");
  dropdown.className = "add-dropdown hidden";

  wrap.appendChild(main);
  wrap.appendChild(menuBtn);
  wrap.appendChild(dropdown);
}

async function chooseFilesAndImport() {
  try {
    const paths = await api("choose_audio_files");
    if (paths.length) await startImportPaths(paths, resolveDropTargetAlbumId());
  } catch (err) {
    showToast(String(err));
  }
}

async function chooseFolderAndImport() {
  const folder = await api("choose_folder");
  if (!folder) return;
  await startImport(folder);
}

async function promptInitialFolder() {
  const folder = await api("choose_folder");
  if (!folder) return;
  await startImport(folder);
}

// --- Create playlist modal ---

function openCreateAlbumModal(track = null, albumTracks = null, copy = false) {
  state.modalSourceAlbumId = state.view === "library" ? getActiveTracklistAlbumId() : null;
  state.modalAlbumTracks = albumTracks
    ? (Array.isArray(albumTracks) ? albumTracks : [albumTracks])
    : [];
  state.modalTransferCopy = copy;
  if (track?.id) {
    state.modalTrackIds = [track.id];
  } else if (!state.modalAlbumTracks.length && !state.modalTrackIds.length) {
    state.modalTrackIds = getSelectedTrackIds();
  } else if (state.modalAlbumTracks.length) {
    state.modalTrackIds = [];
  }
  const moving = (state.modalSourceAlbumId || state.modalAlbumTracks.length) && !copy;
  $("modal-confirm").textContent = moving ? "Create & move" : "Create & add";
  $("modal-title").textContent = moving ? "Neue Playlist erstellen und Auswahl verschieben" : "Create playlist";
  const count = state.modalAlbumTracks.length || state.modalTrackIds.length;
  if (state.modalAlbumTracks.length) {
    if (count <= 1) {
      $("modal-track-name").textContent = state.modalAlbumTracks[0]?.display_name || "1 track";
    } else {
      $("modal-track-name").textContent = `${count} tracks selected`;
    }
  } else if (count <= 1) {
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

function openCreateAlbumModalForTransfer(tracks, { copy = false } = {}) {
  openCreateAlbumModal(null, tracks, copy);
}

function closeModal() {
  $("modal-overlay").classList.add("hidden");
  state.modalTrackIds = [];
  state.modalAlbumTracks = [];
  state.modalTransferCopy = false;
}

async function confirmCreateAlbum() {
  showError($("modal-error"), null);
  const name = $("modal-album-name").value.trim();
  if (!name) { showError($("modal-error"), "Playlist name required"); return; }
  const artist = $("modal-album-artist").value.trim();
  const created = await api("create_album", name, artist);
  if (!created.id) { showError($("modal-error"), created.error || "Could not create playlist"); return; }
  const albumTracksToTransfer = [...state.modalAlbumTracks];
  if (albumTracksToTransfer.length) {
    await transferAlbumTracks(
      albumTracksToTransfer,
      created.id,
      { copy: state.modalTransferCopy },
    );
  } else {
    const tracksToAdd = [...state.modalTrackIds];
    if (tracksToAdd.length && state.modalSourceAlbumId) {
      await transferLibrarySelection(state.modalSourceAlbumId, created.id, tracksToAdd, state.modalTransferCopy);
    } else if (tracksToAdd.length === 1) {
      await addTrackToAlbum(tracksToAdd[0], created.id);
    } else if (tracksToAdd.length > 1) {
      await bulkAddToAlbum(created.id, tracksToAdd);
    }
  }
  closeModal();
  if (state.view === "albums") await loadAlbumDetail(created.id);
}

// --- Albums ---

async function loadAlbums() {
  state.albums = await api("list_albums");
  renderAlbumList();
  if (state.view === "library") await renderTracklistFilterList();
  if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
}

function renderAlbumList() {
  const list = $("album-list");
  clearAlbumSidebarDropTargets();
  list.innerHTML = "";
  if (state.albums.length === 0) {
    list.innerHTML = '<p class="muted" style="padding:8px">No playlists yet</p>';
    return;
  }
  const currentId = Number(state.currentAlbumId);
  state.albums.forEach((album) => {
    const btn = document.createElement("button");
    btn.type = "button";
    const isActive = Number(album.id) === currentId;
    btn.className = "album-list-item"
      + (album.is_inbox ? " inbox" : "")
      + (isActive ? " active" : "");
    btn.dataset.albumId = String(album.id);
    btn.innerHTML = `${albumPrimaryName(album)}<span>${albumSidebarSubline(album)}</span>`;
    btn.addEventListener("click", () => loadAlbumDetail(album.id));
    list.appendChild(btn);
  });
  if (document.activeElement?.classList?.contains("album-list-item")) {
    document.activeElement.blur();
  }
}

function getSelectedAlbumTrackIds() {
  return [...state.selectedAlbumTrackIds];
}

function getAlbumTracksByIds(albumTrackIds) {
  const tracks = state.currentAlbum?.tracks || [];
  const idSet = new Set(albumTrackIds);
  return tracks.filter((track) => idSet.has(track.album_track_id));
}

function getAlbumTracksForTransfer(draggedAlbumTrackId) {
  const tracks = state.currentAlbum?.tracks || [];
  if (state.selectedAlbumTrackIds.has(draggedAlbumTrackId) && state.selectedAlbumTrackIds.size > 1) {
    return tracks.filter((track) => state.selectedAlbumTrackIds.has(track.album_track_id));
  }
  const track = tracks.find((t) => t.album_track_id === draggedAlbumTrackId);
  return track ? [track] : [];
}

function updateAlbumSelectionBar() {
  const bar = $("album-selection-bar");
  if (!bar) return;
  updateInstrumentalActions("album");
  const hasSelection = state.selectedAlbumTrackIds.size > 0;
  renderAlbumBulkTransferButton();
  $("album-remove-selected-btn").disabled = !hasSelection;
  $("album-delete-tracks-btn").disabled = !hasSelection;
}

function applyAlbumRangeSelection(startIndex, endIndex, { replace = true } = {}) {
  if (replace) state.selectedAlbumTrackIds.clear();
  const tracks = state.currentAlbum?.tracks || [];
  const start = Math.min(startIndex, endIndex);
  const end = Math.max(startIndex, endIndex);
  for (let i = start; i <= end; i++) {
    const id = tracks[i]?.album_track_id;
    if (id) state.selectedAlbumTrackIds.add(id);
  }
}

function albumRowClassesForTrack(track) {
  const classes = ["album-track-row"];
  if (state.selectedAlbumTrackIds.has(track.album_track_id)) classes.push("marked");
  if (sameTrackId(track.id, currentPlaybackTrackId())) {
    classes.push("now-playing");
    if (isTrackPlaying(track.id)) classes.push("is-playing");
  }
  return classes.join(" ");
}

function updateAlbumRowClasses() {
  const container = $("album-tracklist");
  if (!container) return;
  const tracks = state.currentAlbum?.tracks || [];
  const trackByAlbumTrackId = new Map(
    tracks.map((track) => [Number(track.album_track_id), track]),
  );
  container.querySelectorAll(".album-track-row").forEach((row) => {
    const albumTrackId = Number(row.dataset.id);
    const track = trackByAlbumTrackId.get(albumTrackId);
    if (!track) {
      row.classList.remove("marked");
      return;
    }
    row.className = albumRowClassesForTrack(track);
  });
}

function albumRowIndexFromEvent(e) {
  const container = $("album-tracklist");
  const row = (e.target instanceof Element ? e.target : null)?.closest(".album-track-row")
    || document.elementFromPoint(e.clientX, e.clientY)?.closest(".album-track-row");
  if (!row || !container.contains(row)) return -1;
  return [...container.querySelectorAll(".album-track-row")].indexOf(row);
}

function handleAlbumRowSelect(albumTrackId, index, e) {
  const metaKey = e.metaKey || e.ctrlKey;

  if (e.shiftKey) {
    const anchor = state.lastSelectedAlbumIndex ?? index;
    if (!metaKey) state.selectedAlbumTrackIds.clear();
    applyAlbumRangeSelection(anchor, index, { replace: false });
    state.lastSelectedAlbumIndex = index;
    updateAlbumSelectionBar();
    updateAlbumRowClasses();
    return;
  }

  if (metaKey) {
    if (state.selectedAlbumTrackIds.has(albumTrackId)) state.selectedAlbumTrackIds.delete(albumTrackId);
    else state.selectedAlbumTrackIds.add(albumTrackId);
    state.lastSelectedAlbumIndex = index;
    updateAlbumSelectionBar();
    updateAlbumRowClasses();
    return;
  }

  state.selectedAlbumTrackIds.clear();
  state.selectedAlbumTrackIds.add(albumTrackId);
  state.lastSelectedAlbumIndex = index;
  updateAlbumSelectionBar();
  updateAlbumRowClasses();
}

function finishAlbumDragSelect(e) {
  if (!albumDragSelect.active) return;
  const wasDrag = albumDragSelect.dragged;
  const startIndex = albumDragSelect.startIndex;
  const startedInEmpty = albumDragSelect.startedInEmpty;
  albumDragSelect.active = false;
  albumDragSelect.dragged = false;
  albumDragSelect.startedInEmpty = false;
  $("album-tracklist")?.classList.remove("is-drag-selecting");

  if (startIndex === null) {
    if (!wasDrag && startedInEmpty) {
      clearAlbumSelection();
      updatePlaybackRowClasses();
    }
    return;
  }

  if (wasDrag) {
    const endIndex = albumRowIndexFromEvent(e);
    if (endIndex >= 0) state.lastSelectedAlbumIndex = endIndex;
    updateAlbumSelectionBar();
    updateAlbumRowClasses();
    return;
  }

  const tracks = state.currentAlbum?.tracks || [];
  const track = tracks[startIndex];
  if (track)   handleAlbumRowSelect(track.album_track_id, startIndex, e);
  updatePlaybackRowClasses();
}

function selectAllAlbumTracks() {
  const tracks = state.currentAlbum?.tracks || [];
  tracks.forEach((track, index) => {
    state.selectedAlbumTrackIds.add(track.album_track_id);
    if (index === tracks.length - 1) state.lastSelectedAlbumIndex = index;
  });
  updateAlbumSelectionBar();
  updateAlbumRowClasses();
}

function clearAlbumSelection() {
  state.selectedAlbumTrackIds.clear();
  state.lastSelectedAlbumIndex = null;
  updateAlbumSelectionBar();
  updateAlbumRowClasses();
}

async function loadAlbumDetail(albumId) {
  clearAlbumSelection();
  showAlbumsView();
  state.currentAlbumId = albumId;
  await api("set_active_album", albumId);
  const album = await api("get_album", albumId);
  if (!album) return;
  state.currentAlbum = album;
  state.activeAlbum = { id: album.id, label: album.label };

  $("album-empty").classList.add("hidden");
  $("album-detail").classList.remove("hidden");
  renderAlbumList();
  renderAlbumTracklist();
  updateAlbumResultCount();
  if (state.view === "library") renderTracks();
  updateTransportButtons();
  scrollPlayingTrackToTop();
  scheduleSaveSettings();
}

let refreshingMobileAlbum = false;

async function refreshMobileAlbum() {
  const albumId = state.currentAlbumId;
  const canRefresh = () => state.view === "albums" && state.currentAlbumId === albumId
    && Number(state.currentAlbum?.id) === Number(albumId) && !albumDrag.rows.length
    && !albumDragSelect.active && !isTypingTarget(document.activeElement);
  if (!albumId || refreshingMobileAlbum || !canRefresh()) return;
  refreshingMobileAlbum = true;
  try {
    const order = await api("playlist_entry_order", albumId);
    if (!Array.isArray(order) || !canRefresh()) return;
    const visible = state.currentAlbum.tracks;
    if (order.length === visible.length && order.every((id, index) => id === visible[index].album_track_id)) return;
    const album = await api("get_album", albumId);
    if (!album || !canRefresh()) return;
    state.currentAlbum.tracks = album.tracks;
    renderAlbumTracklist();
    updateAlbumResultCount();
    updateTransportButtons();
  } catch (error) {
    console.warn("Playlist konnte nicht aktualisiert werden", error);
  } finally {
    refreshingMobileAlbum = false;
  }
}

const albumDrag = {
  row: null,
  rows: [],
  id: null,
  insertIndex: -1,
  saved: false,
  transferred: false,
  copy: false,
};

function clearAlbumSidebarDropTargets() {
  document.querySelectorAll(".album-list-item.drop-target, .album-list-item.drop-target-copy")
    .forEach((el) => el.classList.remove("drop-target", "drop-target-copy"));
}

function clearTracklistDropTargets() {
  document.querySelectorAll("#tracklist-filter-list .album-list-item.drop-target")
    .forEach((el) => el.classList.remove("drop-target"));
}

function clearLibraryDragVisuals() {
  document.querySelectorAll("#track-table-body tr.dragging")
    .forEach((row) => row.classList.remove("dragging"));
  document.querySelector(".table-wrap")?.classList.remove("is-library-dragging");
}

function getLibraryTracksForDrag(trackId) {
  if (state.selectedTrackIds.has(trackId) && state.selectedTrackIds.size > 1) {
    return getSelectedTrackIds();
  }
  return [trackId];
}

function initLibraryTracklistDnd(tbody) {
  const list = $("tracklist-filter-list");
  if (!tbody || !list || list.dataset.dndBound) return;
  list.dataset.dndBound = "1";

  tbody.addEventListener("dragstart", (e) => {
    const handle = e.target.closest(".library-drag-handle");
    if (!handle) return;
    const row = handle.closest("tr");
    const index = parseInt(row?.dataset.index, 10);
    const track = state.tracks[index];
    if (!track) {
      e.preventDefault();
      return;
    }

    selectLibraryRowForHandle(track.id, index, e);

    const trackIds = getLibraryTracksForDrag(track.id);
    libraryDrag.trackId = track.id;
    libraryDrag.trackIds = trackIds;

    libraryDrag.sourceAlbumId = getActiveTracklistAlbumId();
    e.dataTransfer.effectAllowed = libraryDrag.sourceAlbumId ? "copyMove" : "copy";
    e.dataTransfer.setData("text/plain", `${LIBRARY_TRACK_PREFIX}${track.id}`);
    row?.classList.add("dragging");
    document.querySelector(".table-wrap")?.classList.add("is-library-dragging");

    const ghost = row.cloneNode(true);
    ghost.classList.add("library-track-ghost");
    if (trackIds.length > 1) {
      const badge = document.createElement("span");
      badge.className = "library-drag-count";
      badge.textContent = `${trackIds.length} tracks`;
      ghost.querySelector(".track-name-cell")?.appendChild(badge);
    }
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 24, row.offsetHeight / 2);
    requestAnimationFrame(() => ghost.remove());
  });

  tbody.addEventListener("dragend", () => {
    clearLibraryDragVisuals();
    clearTracklistDropTargets();
    libraryDrag.trackId = null;
    libraryDrag.trackIds = [];
  });

  list.addEventListener("dragover", (e) => {
    if (!libraryDrag.trackIds.length) return;
    const item = e.target.closest(".album-list-item[data-album-id]");
    if (!item) {
      clearTracklistDropTargets();
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = libraryDrag.sourceAlbumId && !e.altKey ? "move" : "copy";
    clearTracklistDropTargets();
    item.classList.add("drop-target");
  });

  list.addEventListener("dragleave", (e) => {
    if (!e.currentTarget.contains(e.relatedTarget)) clearTracklistDropTargets();
  });

  list.addEventListener("drop", async (e) => {
    const item = e.target.closest(".album-list-item[data-album-id]");
    if (!item || !libraryDrag.trackIds.length) return;
    e.preventDefault();
    clearTracklistDropTargets();
    const albumId = parseInt(item.dataset.albumId, 10);
    if (!albumId) return;
    if (libraryDrag.sourceAlbumId) {
      if (albumId !== libraryDrag.sourceAlbumId) {
        await transferLibrarySelection(libraryDrag.sourceAlbumId, albumId, libraryDrag.trackIds, e.altKey);
      }
    } else {
      await bulkAddToAlbum(albumId, libraryDrag.trackIds);
    }
    libraryDrag.trackId = null;
    libraryDrag.trackIds = [];
  });
}

function getAlbumDragBlockRows(container, draggedRow) {
  const draggedId = parseInt(draggedRow.dataset.id, 10);
  const blockIds = state.selectedAlbumTrackIds.has(draggedId) && state.selectedAlbumTrackIds.size > 1
    ? state.selectedAlbumTrackIds
    : new Set([draggedId]);
  return [...container.querySelectorAll(".album-track-row")].filter((row) =>
    blockIds.has(parseInt(row.dataset.id, 10))
  );
}

function getAlbumRowsExcludingBlock(container) {
  const blockSet = new Set(albumDrag.rows);
  return [...container.querySelectorAll(".album-track-row")].filter((row) => !blockSet.has(row));
}

function autoScrollAlbumTracklist(container, clientY) {
  const rect = container.getBoundingClientRect();
  const edge = 48;
  const step = 14;
  if (clientY < rect.top + edge) {
    container.scrollTop = Math.max(0, container.scrollTop - step);
  } else if (clientY > rect.bottom - edge) {
    const maxScroll = container.scrollHeight - container.clientHeight;
    container.scrollTop = Math.min(maxScroll, container.scrollTop + step);
  }
}

function albumInsertIndexFromY(container, clientY) {
  const rows = getAlbumRowsExcludingBlock(container);
  if (!rows.length) return 0;

  const containerRect = container.getBoundingClientRect();
  const edge = 40;
  if (clientY <= containerRect.top + edge) return 0;
  if (clientY >= containerRect.bottom - edge) return rows.length;

  const style = getComputedStyle(container);
  const padTop = parseFloat(style.paddingTop) || 0;
  const borderTop = parseFloat(style.borderTopWidth) || 0;
  const contentY = clientY - containerRect.top - borderTop - padTop + container.scrollTop;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowMiddle = row.offsetTop + row.offsetHeight / 2;
    if (contentY < rowMiddle) return i;
  }
  return rows.length;
}

function moveAlbumDragBlockToIndex(container, insertIndex) {
  const rows = albumDrag.rows;
  if (!rows.length) return;

  const others = getAlbumRowsExcludingBlock(container);
  const fragment = document.createDocumentFragment();
  for (const row of rows) fragment.appendChild(row);

  const idx = Math.max(0, Math.min(insertIndex, others.length));
  if (!others.length) {
    container.appendChild(fragment);
  } else if (idx >= others.length) {
    others[others.length - 1].after(fragment);
  } else {
    others[idx].before(fragment);
  }
}

function clearAlbumDragVisuals() {
  for (const row of albumDrag.rows) row.classList.remove("dragging");
  if (albumDrag.row && !albumDrag.rows.includes(albumDrag.row)) {
    albumDrag.row.classList.remove("dragging");
  }
}

async function removeAlbumTracksFromPlaylist(tracks) {
  if (!tracks.length) return;
  const snapshots = tracks.map((track) => ({
    album_id: state.currentAlbumId,
    track_id: track.id,
    position: track.position,
    album_track_id: track.album_track_id,
  }));
  for (const track of tracks) {
    const res = await api("remove_from_tracklist", track.album_track_id);
    if (!res.ok) {
      showToast(res.error || "Could not remove track");
      await loadAlbumDetail(state.currentAlbumId);
      return;
    }
  }
  const label = snapshots.length === 1 ? "Removed from tracklist" : `${snapshots.length} tracks removed`;
  showUndoToast(label, async () => {
    for (const snapshot of [...snapshots].sort((a, b) => a.position - b.position)) {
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
    }
    showToast("Remove undone");
    await loadAlbumDetail(snapshots[0].album_id);
  });
  clearAlbumSelection();
  await loadAlbumDetail(state.currentAlbumId);
}

async function removeAlbumTrackFromPlaylist(track) {
  await removeAlbumTracksFromPlaylist([track]);
}

async function transferLibrarySelection(source, target, ids, copy, position = null) {
  try {
    const tracks = await api("playlist_entries_for_tracks", source, ids);
    await transferAlbumTracks(tracks, target, { copy, position });
  } catch (err) {
    showToast(String(err));
  }
}

async function transferAlbumTracks(tracks, targetAlbumId, { copy = false, position = null } = {}) {
  if (!tracks.length) return;
  const method = copy ? "copy_to_tracklist" : "move_to_tracklist";
  let albumLabel = "";
  let transferred = 0;
  let skipped = 0;
  let failed = 0;
  for (const track of tracks) {
    let res;
    try {
      res = await api(method, track.album_track_id, targetAlbumId, position);
    } catch (err) {
      failed += 1;
      showToast(copy ? `Could not copy track: ${err}` : `Could not move track: ${err}`);
      break;
    }
    if (!res.ok) {
      failed += 1;
      showToast(res.error || (copy ? "Could not copy track" : "Could not move track"));
      break;
    }
    albumLabel = res.album_label || albumLabel;
    if (copy && res.already_exists) {
      skipped += 1;
      continue;
    }
    if (position !== null && !res.already_exists) position += 1;
    transferred += 1;
  }
  if (!transferred && !skipped && !failed) {
    showToast(copy ? "Could not copy tracks" : "Could not move tracks");
    return;
  }
  const verb = copy ? "Copied" : "Moved";
  const parts = [];
  if (transferred) parts.push(`${verb} ${transferred} to ${albumLabel}`);
  if (skipped) parts.push(`${skipped} already in playlist`);
  if (failed) parts.push("Transfer fehlgeschlagen");
  showToast(parts.join(" · "));
  if (state.view === "library") {
    clearSelection();
    await refreshLibraryAfterTracklistChange();
    return;
  }
  clearAlbumSelection();
  await loadAlbums();
  if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
}

async function transferAlbumTrack(track, targetAlbumId, { copy = false } = {}) {
  await transferAlbumTracks([track], targetAlbumId, { copy });
}

async function renderTransferChoices(dropdown, source, copy, transfer, create) {
  const albums = (await api("list_albums")).filter((album) => album.id !== source);
  dropdown.replaceChildren();
  const position = buildTracklistPositionSelect(albums);
  function choice(label, callback) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "dropdown-item";
    button.textContent = label;
    button.onclick = async (event) => {
      event.stopPropagation();
      closeAllDropdowns();
      await callback();
    };
    dropdown.appendChild(button);
  }
  for (const album of albums) {
    choice(album.label, () => {
      const pos = Number(position.querySelector("select").value) || null;
      rememberTracklistAddPosition(pos, album.track_count);
      return transfer(album, pos);
    });
  }
  choice(copy ? "Create playlist & add…" : "Create playlist & move…", create);
  if (albums.length) dropdown.appendChild(position);
}

function renderAlbumBulkTransferButton() {
  const wrap = $("album-bulk-transfer-split");
  if (wrap) wrap.replaceChildren(buildAlbumTrackActionSplit(getAlbumTracksByIds(getSelectedAlbumTrackIds())));
}

function buildAlbumTrackActionSplit(track) {
  const tracks = Array.isArray(track) ? track : [track];
  const wrap = document.createElement("div");
  wrap.className = "add-split album-action-split";
  const dropdown = document.createElement("div");
  dropdown.className = "add-dropdown hidden";
  for (const copy of [false, true]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "add-main";
    button.textContent = copy ? "Add" : "Move";
    button.title = copy ? "Zu einer weiteren Playlist hinzufügen" : "Aus dieser Playlist verschieben";
    button.disabled = !tracks.length;
    button.onclick = async (event) => {
      event.stopPropagation();
      closeAllDropdowns();
      dropdown.classList.remove("hidden");
      state.openDropdown = dropdown;
      await renderTransferChoices(dropdown, state.currentAlbumId, copy,
        (album, position) => transferAlbumTracks(tracks, album.id, { copy, position }),
        () => openCreateAlbumModalForTransfer(tracks, { copy }));
      if (!copy && tracks.length === 1) {
        const remove = document.createElement("button");
        remove.className = "dropdown-item dropdown-item-danger";
        remove.textContent = "Remove from playlist";
        remove.onclick = async (e) => {
          e.stopPropagation();
          closeAllDropdowns();
          await removeAlbumTrackFromPlaylist(tracks[0]);
        };
        dropdown.appendChild(remove);
      }
    };
    wrap.appendChild(button);
  }
  wrap.appendChild(dropdown);
  return wrap;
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

function initAlbumDragSelect() {
  const container = $("album-tracklist");
  const pane = $("album-detail");
  if (!pane) return;

  pane.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || state.view !== "albums") return;
    if (e.target.closest(".drag-handle, button, input, select, a, .add-split")) return;
    const index = albumRowIndexFromEvent(e);
    const startedInEmpty = index < 0;

    albumDragSelect.active = true;
    albumDragSelect.dragged = false;
    albumDragSelect.startedInEmpty = startedInEmpty;
    albumDragSelect.startIndex = startedInEmpty ? null : index;
    albumDragSelect.startY = e.clientY;
    albumDragSelect.additive = e.metaKey || e.ctrlKey;
    albumDragSelect.anchorIds = albumDragSelect.additive
      ? new Set(state.selectedAlbumTrackIds)
      : null;
    container?.classList.add("is-drag-selecting");
    e.preventDefault();
  });

  document.addEventListener("mousemove", (e) => {
    if (!albumDragSelect.active) return;

    if (!albumDragSelect.dragged && Math.abs(e.clientY - albumDragSelect.startY) > 4) {
      albumDragSelect.dragged = true;
    }
    if (!albumDragSelect.dragged) return;

    const index = albumRowIndexFromEvent(e);
    if (index < 0) return;

    if (albumDragSelect.startIndex === null) {
      albumDragSelect.startIndex = index;
    }

    if (albumDragSelect.additive && albumDragSelect.anchorIds) {
      state.selectedAlbumTrackIds = new Set(albumDragSelect.anchorIds);
    } else {
      state.selectedAlbumTrackIds.clear();
    }
    applyAlbumRangeSelection(albumDragSelect.startIndex, index, { replace: false });
    updateAlbumSelectionBar();
    updateAlbumRowClasses();
  });

  document.addEventListener("mouseup", finishAlbumDragSelect);
}

function initAlbumTracklistDnd() {
  const container = $("album-tracklist");

  container.addEventListener("mousedown", (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle || !handle.closest(".album-track-row")) return;
    if (e.button !== 0) return;
    e.stopPropagation();
    const row = handle.closest(".album-track-row");
    const albumTrackId = parseInt(row?.dataset.id, 10);
    const index = albumRowIndexFromEvent(e);
    if (!albumTrackId || index < 0) return;
    selectAlbumRowForHandle(albumTrackId, index, e);
  });

  container.addEventListener("dragstart", (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle) {
      e.preventDefault();
      return;
    }
    const row = handle.closest(".album-track-row");
    if (!row) {
      e.preventDefault();
      return;
    }

    const albumTrackId = parseInt(row.dataset.id, 10);
    const index = albumRowIndexFromEvent(e);
    if (albumTrackId && index >= 0) {
      selectAlbumRowForHandle(albumTrackId, index, e);
    }

    albumDrag.row = row;
    albumDrag.rows = getAlbumDragBlockRows(container, row);
    albumDrag.id = parseInt(row.dataset.id, 10);
    albumDrag.saved = false;
    albumDrag.transferred = false;
    albumDrag.copy = false;
    albumDrag.insertIndex = -1;
    albumDrag.rows.forEach((blockRow) => blockRow.classList.add("dragging"));
    container.classList.add("is-dragging");

    e.dataTransfer.effectAllowed = "copyMove";
    e.dataTransfer.setData("text/plain", `${ALBUM_TRACK_PREFIX}${albumDrag.id}`);

    const ghost = row.cloneNode(true);
    ghost.classList.add("album-track-ghost");
    ghost.style.width = `${row.offsetWidth}px`;
    if (albumDrag.rows.length > 1) {
      const badge = document.createElement("span");
      badge.className = "album-drag-count";
      badge.textContent = `${albumDrag.rows.length} tracks`;
      ghost.querySelector(".album-track-info")?.appendChild(badge);
    }
    document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, 24, row.offsetHeight / 2);
    requestAnimationFrame(() => ghost.remove());
  });

  container.addEventListener("dragover", (e) => {
    if (isExternalFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    if (!albumDrag.rows.length) return;

    autoScrollAlbumTracklist(container, e.clientY);
    const insertIndex = albumInsertIndexFromY(container, e.clientY);
    if (insertIndex === albumDrag.insertIndex) return;
    albumDrag.insertIndex = insertIndex;
    moveAlbumDragBlockToIndex(container, insertIndex);
  });

  container.addEventListener("drop", async (e) => {
    if (isExternalFileDrag(e)) {
      e.preventDefault();
      return;
    }
    e.preventDefault();
    if (!albumDrag.row) return;
    if (albumDrag.insertIndex < 0) {
      moveAlbumDragBlockToIndex(container, albumInsertIndexFromY(container, e.clientY));
    }
    albumDrag.saved = await persistAlbumTrackOrder();
  });

  container.addEventListener("dragend", async () => {
    container.classList.remove("is-dragging");
    clearAlbumSidebarDropTargets();
    clearAlbumDragVisuals();
    if (!albumDrag.saved && !albumDrag.transferred && albumDrag.id) {
      await loadAlbumDetail(state.currentAlbumId);
    }
    albumDrag.row = null;
    albumDrag.rows = [];
    albumDrag.id = null;
    albumDrag.insertIndex = -1;
    albumDrag.saved = false;
    albumDrag.transferred = false;
    albumDrag.copy = false;
  });

  container.addEventListener("dblclick", (e) => {
    if (state.view !== "albums") return;
    if (e.target.closest(".drag-handle, button, input, select, a, .add-split")) return;
    const index = albumRowIndexFromEvent(e);
    if (index < 0) return;
    const track = state.currentAlbum?.tracks?.[index];
    if (!track) return;
    e.preventDefault();
    enableRepeatOneTrack(track.id);
  });
}

function initAlbumSidebarDnd() {
  const list = $("album-list");

  list.addEventListener("dragover", (e) => {
    if (!albumDrag.rows.length) return;
    const item = e.target.closest(".album-list-item");
    if (!item) return;
    const albumId = parseInt(item.dataset.albumId, 10);
    if (!albumId || albumId === state.currentAlbumId) {
      clearAlbumSidebarDropTargets();
      e.dataTransfer.dropEffect = "none";
      return;
    }
    e.preventDefault();
    albumDrag.copy = e.altKey;
    e.dataTransfer.dropEffect = albumDrag.copy ? "copy" : "move";
    clearAlbumSidebarDropTargets();
    item.classList.add(albumDrag.copy ? "drop-target-copy" : "drop-target");
  });

  list.addEventListener("drop", async (e) => {
    const item = e.target.closest(".album-list-item");
    if (!item || !albumDrag.rows.length || !albumDrag.id) return;
    const targetAlbumId = parseInt(item.dataset.albumId, 10);
    if (!targetAlbumId || targetAlbumId === state.currentAlbumId) return;
    e.preventDefault();
    clearAlbumSidebarDropTargets();

    const tracks = getAlbumTracksForTransfer(albumDrag.id);
    if (!tracks.length) return;

    albumDrag.transferred = true;
    albumDrag.saved = true;
    await transferAlbumTracks(tracks, targetAlbumId, { copy: e.altKey });
  });
}

function renderAlbumTracklist() {
  const container = $("album-tracklist");
  const album = state.currentAlbum;
  const allTracks = album?.tracks || [];
  const tracks = allTracks.filter((t) => trackMatchesNameFilter(t, state.filters.name));
  container.innerHTML = "";

  if (!tracks.length) {
    const emptyMsg = state.filters.name.trim()
      ? "Keine Tracks passen zur Suche."
      : "No tracks yet. Add beats from the Library with Add to Tracklist.";
    container.innerHTML = `<p class="muted album-tracklist-empty">${emptyMsg}</p>`;
    updateAlbumSelectionBar();
    return;
  }

  tracks.forEach((track) => {
    const row = document.createElement("div");
    row.className = albumRowClassesForTrack(track);
    row.dataset.id = track.album_track_id;
    row.dataset.playbackId = String(track.id);

    row.innerHTML = `
      <button type="button" class="btn-row-play album-track-play">${rowPlayButtonLabel(track.id)}</button>
      <span class="album-track-pos">${padPosition(track.position)}</span>
      <div class="album-track-info">
        <div class="album-track-title">
          ${trackVizHtml(track.id)}
          <span class="album-track-badges"></span>
          <span class="track-name-text">${track.display_name}</span>
          <span class="album-track-comment"></span>
        </div>
        <div class="album-track-meta"><span class="album-track-beat"></span><span class="album-track-meta-values">${track.bpm || "—"} BPM · ${track.key || "—"} · ${track.genre || "—"} · ${track.mood || "—"} · ${track.instruments_label || "—"}</span></div>
      </div>
      <div class="album-track-actions"></div>
      <span class="drag-handle" draggable="true" title="Drag to reorder (moves selection) · drop on playlist to move · hold ⌥ to copy">⋮⋮</span>
    `;

    appendFormatBadges(row.querySelector(".album-track-badges"), track);
    appendBeatBadge(row.querySelector(".album-track-beat"), track);
    const nameWrap = row.querySelector(".album-track-title");
    const nameLabel = row.querySelector(".track-name-text");
    nameLabel.title = track.display_name;
    bindTrackTitleRename(track, nameWrap, nameLabel);
    row.querySelector(".album-track-comment").appendChild(buildTrackCommentButton(track));

    row.querySelector(".album-track-play").addEventListener("click", (e) => {
      e.stopPropagation();
      void handleRowPlayClick(track.id);
    });
    const actions = row.querySelector(".album-track-actions");
    actions.appendChild(buildPlaylistFavoriteButton(track));
    actions.appendChild(buildAlbumTrackActionSplit(track));

    container.appendChild(row);
  });
  updateAlbumSelectionBar();
}

function bindAlbumSelectionActions() {
  document.addEventListener("keydown", (event) => {
    if (state.view !== "albums" || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== "a") return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, select"))) return;
    event.preventDefault();
    selectAllAlbumTracks();
  });
  bindInstrumentalActions("library");
  bindInstrumentalActions("album");
  $("album-remove-selected-btn").addEventListener("click", () => {
    const tracks = getAlbumTracksByIds(getSelectedAlbumTrackIds());
    void removeAlbumTracksFromPlaylist(tracks);
  });
  $("album-delete-tracks-btn").addEventListener("click", () => { void deleteSelectedAlbumTracks(); });
}

async function createNewAlbum() {
  const selected = getAlbumTracksByIds(getSelectedAlbumTrackIds());
  if (selected.length) {
    openCreateAlbumModalForTransfer(selected);
    return;
  }
  const name = prompt("Playlist name:");
  if (!name || !name.trim()) return;
  const artist = prompt("Artist (optional):", "") || "";
  const album = await api("create_album", name.trim(), artist);
  if (album.id) await loadAlbumDetail(album.id);
}

function bindPlaylistMove() {
  const dialog = $("playlist-move");
  const name = $("playlist-move-name");
  const body = $("playlist-move-files");
  const status = $("playlist-move-status");
  const confirm = $("playlist-move-confirm");
  const preview = $("playlist-move-preview");
  const cancel = $("playlist-move-cancel");
  let albumId, plan, busy = false, revision = 0;

  function invalidate() {
    revision++;
    plan = null;
    confirm.disabled = true;
    body.replaceChildren();
    status.textContent = "Bitte die Vorschau prüfen.";
  }

  async function loadPreview() {
    invalidate();
    const request = revision;
    status.textContent = "Vorschau wird geladen …";
    try {
      const result = await api("preview_playlist_move", albumId, name.value);
      if (request !== revision || !dialog.open) return;
      if (!result.ok) throw new Error(result.error);
      for (const file of result.rows) {
        const row = body.insertRow();
        for (const field of [file.source, file.target, file.status]) row.insertCell().textContent = field;
      }
      plan = result;
      status.textContent = result.target;
      confirm.disabled = !result.can_move;
    } catch (error) {
      if (request === revision) status.textContent = error.message;
    }
  }

  $("playlist-move-open").addEventListener("click", () => {
    if (!state.currentAlbum) return;
    albumId = state.currentAlbumId;
    name.value = $("album-name").value.replaceAll("/", "-");
    dialog.showModal();
    void loadPreview();
  });
  name.addEventListener("input", invalidate);
  preview.addEventListener("click", loadPreview);
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (event) => { if (busy) event.preventDefault(); });
  confirm.addEventListener("click", async () => {
    if (!plan || busy) return;
    busy = true;
    name.disabled = preview.disabled = confirm.disabled = cancel.disabled = true;
    try {
      const result = await api("confirm_playlist_move", albumId, plan.folder, plan.token);
      if (!result.ok) throw new Error(result.error);
      const message = result.moved + " Dateien verschoben.";
      if (result.leftovers.length) {
        body.replaceChildren();
        status.textContent = message + " Im Index aktualisiert. Verbliebene Quelldateien: " + result.leftovers.join(", ");
      } else {
        dialog.close();
        showToast(message);
      }
      await loadAlbumDetail(albumId);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      plan = null;
      busy = name.disabled = preview.disabled = cancel.disabled = false;
    }
  });
}

function openAlbumNotesModal() {
  if (!state.currentAlbum) return;
  $("album-notes-subtitle").textContent = albumPrimaryName(state.currentAlbum);
  $("album-notes-text").value = state.currentAlbum.notes || "";
  showError($("album-notes-error"), null);
  $("album-notes-overlay").classList.remove("hidden");
  autoGrowCommentTextarea($("album-notes-text"));
  $("album-notes-text").focus();
}

async function openTrackCommentModal(track) {
  try {
    const external = await api("open_track_notes_window", track.id);
    if (external?.ok) return;
  } catch (error) {
    console.warn("Detachable notes window unavailable", error);
  }
  state.commentTrackId = track.id;
  $("track-comment-name").textContent = displayTrackTitle(track.display_name);
  $("track-comment-text").value = track.notes || "";
  $("track-comment-error").classList.add("hidden");
  $("track-comment-overlay").classList.remove("hidden");
  autoGrowCommentTextarea($("track-comment-text"));
  $("track-comment-text").focus();
}

window.onExternalTrackNoteSaved = (trackId, notes) => {
  state.tracks.forEach((track) => { if (sameTrackId(track.id, trackId)) track.notes = notes; });
  if (state.currentAlbum?.tracks) state.currentAlbum.tracks.forEach((track) => { if (sameTrackId(track.id, trackId)) track.notes = notes; });
  if (state.view === "library") renderTracks();
  else if (state.currentAlbumId) renderAlbumTracklist();
  showToast("Kommentar gespeichert");
};

function autoGrowCommentTextarea(textarea) {
  if (!textarea) return;
  textarea.style.height = "auto";
  const maxHeight = Math.floor(window.innerHeight * 0.6);
  textarea.style.height = `${Math.min(textarea.scrollHeight, maxHeight)}px`;
}

function closeTrackCommentModal() {
  state.commentTrackId = null;
  $("track-comment-overlay").classList.add("hidden");
}

function beginTrackCommentDrag(event) {
  if (event.button !== undefined && event.button !== 0) return;
  const panel = $("track-comment-overlay").querySelector(".modal");
  if (!panel) return;
  const rect = panel.getBoundingClientRect();
  panel.style.position = "fixed";
  panel.style.left = `${rect.left}px`;
  panel.style.top = `${rect.top}px`;
  panel.style.margin = "0";
  trackCommentDrag = {
    panel,
    offsetX: event.clientX - rect.left,
    offsetY: event.clientY - rect.top,
    pointerId: event.pointerId,
  };
  if (event.currentTarget?.setPointerCapture && event.pointerId != null) {
    event.currentTarget.setPointerCapture(event.pointerId);
  }
  event.preventDefault();
}

function moveTrackCommentDrag(event) {
  if (!trackCommentDrag) return;
  const { panel, offsetX, offsetY } = trackCommentDrag;
  const maxLeft = Math.max(8, window.innerWidth - panel.offsetWidth - 8);
  const maxTop = Math.max(8, window.innerHeight - panel.offsetHeight - 8);
  panel.style.left = `${Math.min(maxLeft, Math.max(8, event.clientX - offsetX))}px`;
  panel.style.top = `${Math.min(maxTop, Math.max(8, event.clientY - offsetY))}px`;
}

function endTrackCommentDrag() {
  trackCommentDrag = null;
}

async function saveTrackComment() {
  const id = state.commentTrackId;
  if (id == null) return;
  const input = $("track-comment-text");
  const result = await api("set_track_notes", id, input.value);
  if (!result.ok) {
    $("track-comment-error").textContent = result.error || "Kommentar konnte nicht gespeichert werden.";
    $("track-comment-error").classList.remove("hidden");
    return;
  }
  const value = input.value;
  state.tracks.forEach((track) => { if (sameTrackId(track.id, id)) track.notes = value; });
  if (state.currentAlbum?.tracks) state.currentAlbum.tracks.forEach((track) => { if (sameTrackId(track.id, id)) track.notes = value; });
  closeTrackCommentModal();
  if (state.view === "library") renderTracks();
  else if (state.currentAlbumId) renderAlbumTracklist();
  showToast("Kommentar gespeichert");
}

function closeAlbumNotesModal() {
  $("album-notes-overlay").classList.add("hidden");
}

async function saveAlbumNotes() {
  if (!state.currentAlbumId) return;
  showError($("album-notes-error"), null);
  const notes = $("album-notes-text").value;
  const res = await api("update_album", state.currentAlbumId, null, null, notes);
  if (!res.ok) {
    showError($("album-notes-error"), res.error || "Could not save");
    return;
  }
  if (state.currentAlbum) state.currentAlbum.notes = notes;
  closeAlbumNotesModal();
  await loadAlbums();
  updateTopbarPlaylist();
}

let albumSaveTimer = null;
function bindAlbumFields() {
  const save = () => {
    if (!state.currentAlbumId) return;
    clearTimeout(albumSaveTimer);
    albumSaveTimer = setTimeout(async () => {
      await api("update_album", state.currentAlbumId, $("album-name").value, null, null);
      await loadAlbums();
    }, 500);
  };
  const nameInput = $("album-name");
  nameInput.addEventListener("input", () => {
    fitTopbarPlaylistNameWidth();
    save();
  });
  window.addEventListener("resize", fitTopbarPlaylistNameWidth);
}

// --- Init ---

async function reloadGui() {
  const refreshBtn = $("refresh-btn");
  refreshBtn?.classList.add("is-refreshing");
  refreshBtn?.setAttribute("disabled", "true");
  try {
    clearTimeout(saveSettingsTimer);
    await api("save_gui_settings", collectGuiSettings());
  } catch (err) {
    console.warn("Could not save settings before reload", err);
  }
  showToast("GUI neu geladen — für Backend-Updates App neu starten (uv run crate gui)");
  window.location.reload();
}

async function initApp() {
  const appState = await api("get_app_state");
  applyGuiSettings(appState.gui_settings);
  state.hasTracks = !appState.empty;
  state.activeAlbum = appState.active_album;
  state.inboxAlbumId = appState.inbox_album_id ?? null;
  $("nav-library").classList.toggle("active", state.view === "library");
  $("nav-albums").classList.toggle("active", state.view === "albums");
  applyFiltersToForm();
  updateSortHeaders();
  updateMainView();
  if (state.hasTracks) {
    state.filterOptions = await api("get_filter_options");
    await renderFilterOptions();
  } else {
    renderFormatChips();
  }
  if (state.view === "albums") {
    await loadAlbums();
  } else if (state.hasTracks) {
    await loadTracks();
  }
  const lastTrackId = normalizeTrackId(appState.gui_settings?.selected_id);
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
    const label = column === "file_created_at" ? "Date" : "Track Name";
    th.textContent = label + arrow;
  });
}

function setSort(column) {
  if (state.sortBy === column) {
    state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
  } else {
    state.sortBy = column;
    state.sortDir = column === "file_created_at" ? "desc" : "asc";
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
  let nameSearchTimer = null;
  const onNameSearchInput = (e) => {
    state.filters.name = e.target.value;
    syncFilterNameInputs(e.target.value);
    clearTimeout(nameSearchTimer);
    nameSearchTimer = setTimeout(() => {
      scheduleSaveSettings();
      if (state.view === "library" && state.hasTracks) loadTracks();
      if (state.view === "albums" && state.currentAlbumId) renderAlbumTracklist();
    }, 250);
  };
  $("filter-name").addEventListener("input", onNameSearchInput);
  $("filter-name-album")?.addEventListener("input", onNameSearchInput);
  $("bpm-min-slider").addEventListener("input", onBpmSliderInput);
  $("bpm-max-slider").addEventListener("input", onBpmSliderInput);
  $("filter-key").addEventListener("change", (e) => onFilterChange(() => { state.filters.key = e.target.value; }));
  $("clear-filters").addEventListener("click", clearFilters);

  $("refresh-track-btn").addEventListener("click", async () => {
    if (state.selectedTrackIds.size !== 1) return;
    try {
      const result = await api("refresh_track_files", getSelectedTrackIds()[0]);
      await loadTracks();
      showToast(result.unknown ? "Einige Dateien konnten nicht geprüft werden." :
        `${result.checked - result.missing} verfügbar · ${result.missing} nicht gefunden`);
    } catch (err) {
      showToast(String(err));
    }
  });
  $("analyze-tags-btn").addEventListener("click", () => { void analyzeTagsFromSelection(); });
  $("save-tags-btn").addEventListener("click", () => {
    void runFileAction("save_tags", {
      successLabel: "Tags saved",
      confirmOverwrite: true,
      withTagMeta: true,
    });
  });
  $("rename-files-btn").addEventListener("click", () => {
    void runFileAction("rename_files", { successLabel: "Files renamed" });
  });
  $("save-changes-btn").addEventListener("click", () => {
    void runFileAction("save_changes", {
      successLabel: "Changes saved",
      confirmOverwrite: true,
      withTagMeta: true,
    });
  });
  $("remove-from-tracklist-btn").addEventListener("click", () => {
    void removeTracksFromActiveTracklist();
  });
  $("confirm-skip-btn").addEventListener("click", () => {
    if (confirmModalResolve) confirmModalResolve("skip");
  });
  $("confirm-overwrite-btn").addEventListener("click", () => {
    if (confirmModalResolve) confirmModalResolve("overwrite");
  });
  $("confirm-cancel-btn").addEventListener("click", () => {
    if (confirmModalResolve) confirmModalResolve("cancel");
  });
  $("confirm-modal-overlay").addEventListener("click", (e) => {
    if (e.target === $("confirm-modal-overlay") && confirmModalResolve) {
      confirmModalResolve("cancel");
    }
  });
  $("delete-tracks-btn").addEventListener("click", () => { void deleteSelectedTracks(); });
  $("undo-btn").addEventListener("click", () => { void performUndo(); });
}

function isTypingTarget(target) {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest("input, textarea, select, [contenteditable='true']"));
}

function bindLibraryShortcuts() {
  document.addEventListener("keydown", (e) => {
    if ($("playlist-move").open || isTypingTarget(e.target)) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && state.undo) {
      e.preventDefault();
      void performUndo();
      return;
    }

    if (e.target instanceof Element && e.target.closest("#filter-sidebar-resizer")) return;

    if (e.code === "Space") {
      e.preventDefault();
      void togglePlayback();
      return;
    }

    if (e.key === "ArrowLeft") {
      e.preventDefault();
      seekCurrentTrack(-SEEK_STEP_SECONDS);
      return;
    }
    if (e.key === "ArrowRight") {
      e.preventDefault();
      seekCurrentTrack(SEEK_STEP_SECONDS);
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      void playAdjacent(-1);
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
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
  initExternalFileDrop();
  bindAlbumFields();
  initAlbumDragSelect();
  initAlbumTracklistDnd();
  initAlbumSidebarDnd();
  bindAlbumSelectionActions();
  $("choose-files-btn").addEventListener("click", chooseFilesAndImport);
  $("choose-folder-btn").addEventListener("click", chooseFolderAndImport);
  buildImportSplit();
  $("refresh-btn").addEventListener("click", () => { void reloadGui(); });
  $("mobile-sync-btn").addEventListener("click", () => { void openMobileSync(); });
  $("mobile-sync-close").addEventListener("click", () => $("mobile-sync-overlay").classList.add("hidden"));
  $("mobile-sync-overlay").addEventListener("click", (event) => {
    if (event.target === $("mobile-sync-overlay")) $("mobile-sync-overlay").classList.add("hidden");
  });
  $("mobile-sync-copy").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText($("mobile-sync-url").value);
      showToast("Adresse kopiert");
    } catch {
      $("mobile-sync-url").select();
      showToast("Adresse markieren und kopieren");
    }
  });
  $("nav-library").addEventListener("click", () => switchView("library"));
  $("nav-albums").addEventListener("click", () => switchView("albums"));
  $("new-album-btn").addEventListener("click", createNewAlbum);
  bindTopbarArtistEdit();
  bindPlaylistMove();
  $("topbar-playlist-notes-trigger").addEventListener("click", openAlbumNotesModal);
  $("album-notes-cancel").addEventListener("click", closeAlbumNotesModal);
  $("album-notes-save").addEventListener("click", () => { void saveAlbumNotes(); });
  $("album-notes-text").addEventListener("input", (event) => autoGrowCommentTextarea(event.currentTarget));
  $("album-notes-overlay").addEventListener("click", (e) => {
    if (e.target === $("album-notes-overlay")) closeAlbumNotesModal();
  });
  $("track-comment-cancel").addEventListener("click", closeTrackCommentModal);
  $("track-comment-save").addEventListener("click", () => { void saveTrackComment(); });
  $("track-comment-text").addEventListener("input", (event) => autoGrowCommentTextarea(event.currentTarget));
  $("track-comment-name").addEventListener("pointerdown", beginTrackCommentDrag);
  window.addEventListener("pointermove", moveTrackCommentDrag);
  window.addEventListener("pointerup", endTrackCommentDrag);
  window.addEventListener("pointercancel", endTrackCommentDrag);
  $("track-comment-overlay").addEventListener("click", (e) => {
    if (e.target === $("track-comment-overlay")) closeTrackCommentModal();
  });
  $("modal-cancel").addEventListener("click", closeModal);
  $("modal-confirm").addEventListener("click", confirmCreateAlbum);
  $("modal-overlay").addEventListener("click", (e) => { if (e.target === $("modal-overlay")) closeModal(); });
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".add-split")) closeAllDropdowns();
  });
  updateSelectionBar();
  try {
    if (window.pywebview.platform !== "cocoa") await api("setup_file_drop");
  } catch (err) {
    console.warn("Native file drop setup failed", err);
  }
  const appState = await initApp();
  window.setInterval(refreshMobileAlbum, 2000);
  try {
    const movedBeats = await api("move_existing_beats_to_treblo");
    if (movedBeats.ok && movedBeats.moved) {
      if (state.currentAlbumId) await loadAlbumDetail(state.currentAlbumId);
      if (state.view === "library") await loadTracks();
      showToast(movedBeats.moved + " erstellte Beats nach Downloads/Treblo verschoben");
    } else if (!movedBeats.ok) {
      showToast("Erstellte Beats konnten nicht verschoben werden: " + movedBeats.error);
    }
  } catch (err) {
    console.error("Generated beat relocation failed", err);
  }
  if (appState.needs_folder_prompt) {
    await promptInitialFolder();
  }
});
