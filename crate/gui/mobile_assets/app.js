const queryToken = new URLSearchParams(location.search).get("token") || "";
if (queryToken) localStorage.setItem("crate-sync-token", queryToken);
const token = queryToken || localStorage.getItem("crate-sync-token") || "";
const apiBase = "";
const state = { tracks: [], playlists: [], filter: "", queue: [], queueIndex: -1, currentTrack: null };
const $ = (id) => document.getElementById(id);
let commentTrack = null;
let shuffleEnabled = false;
let shuffledTracks = [];
let shuffleSource = null;
let repeatMode = "off";
let offline = false;
let downloading = false;
let offlineUpdateRevision = 0;
if ("serviceWorker" in navigator) {
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForUpdate || !$("audio").paused || downloading || commentTrack || savingPlaylistOrder || syncingOfflineOrders || $("reload").disabled) return;
    reloadingForUpdate = true;
    location.reload();
  });
}
const pilotKey = "crate:offline-playlist:" + token;
const opfsPilotKey = pilotKey + ":opfs";
const legacyAudioResetKey = pilotKey + ":legacy-audio-cleared";
const namesKey = "crate:offline-names:" + token;
const favoritesKey = "crate:offline-favorites:" + token;
const notesKey = "crate:offline-notes:" + token;
const orderKey = "crate:offline-order:" + token;
const moveKey = "crate:offline-move:" + token;
const operationKey = "crate:offline-playlist-operations:" + token;
let playlistConflict = "";
let playlistSyncError = "";
let syncingOfflineOrders = false;
const playbackKey = "crate:last-played:" + token;
let lastPlayed = null;
try {
  lastPlayed = JSON.parse(localStorage.getItem(playbackKey));
} catch {
  // Ignore an invalid saved playback position.
}
if (!localStorage.getItem(pilotKey) || !navigator.standalone) {
  const manifestLink = document.createElement("link");
  manifestLink.rel = "manifest";
  manifestLink.href = "manifest.json?token=" + encodeURIComponent(token);
  document.head.appendChild(manifestLink);
}

async function request(path, options = {}) {
  const join = path.includes("?") ? "&" : "?";
  const response = await fetch(apiBase + path + join + "token=" + encodeURIComponent(token), options);
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error || "Sync fehlgeschlagen");
  return data;
}

function trackTitle(track) { return track.pendingTitle ?? (track.display_name || "").replace(/\.[^.]+$/, ""); }
function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}
function updatePlayer() {
  const audio = $("audio");
  const playing = !audio.paused && audio.readyState >= 2 && !audio.error;
  $("play-pause").textContent = playing ? "Ⅱ" : "▶";
  $("current-time").textContent = formatTime(audio.currentTime);
  $("duration").textContent = formatTime(audio.duration);
  $("seek").max = Number.isFinite(audio.duration) ? String(audio.duration) : "100";
  $("seek").value = Number.isFinite(audio.duration) ? String(audio.currentTime) : "0";
  $("comment-play").textContent = playing ? "Ⅱ" : "▶";
  $("comment-play").setAttribute("aria-label", playing ? "Pause" : "Wiedergabe");
  $("comment-loop").setAttribute("aria-pressed", String(audio.loop));
  $("shuffle").setAttribute("aria-pressed", String(shuffleEnabled));
  $("repeat").setAttribute("aria-pressed", String(repeatMode !== "off"));
  $("repeat").setAttribute("aria-label", {
    off: "Wiederholen: aus", all: "Wiederholen: ganze Liste", one: "Wiederholen: einzelner Song",
  }[repeatMode]);
  $("repeat").querySelector("small").hidden = repeatMode !== "one";
  const canSeek = Number.isFinite(audio.duration) && audio.duration > 0;
  $("comment-seek").disabled = !canSeek;
  $("comment-seek").max = canSeek ? String(audio.duration) : "100";
  $("comment-seek").value = canSeek ? String(audio.currentTime) : "0";
  $("comment-current-time").textContent = formatTime(audio.currentTime);
  $("comment-duration").textContent = formatTime(audio.duration);
  refreshPlayingIndicators();
}
function refreshPlayingIndicators() {
  const audio = $("audio");
  const activeId = state.currentTrack ? Number(state.currentTrack.id) : null;
  document.querySelectorAll(".track[data-track-id]").forEach((card) => {
    const active = activeId !== null && Number(card.dataset.trackId) === activeId
      && card.dataset.playlistContext === String(state.currentTrack.playlistId ?? "library")
      && !audio.paused && audio.readyState >= 2 && !audio.error;
    const button = card.querySelector(".play");
    if (!button) return;
    button.textContent = active ? "Ⅱ" : "▶";
    button.classList.toggle("playing", active);
    button.setAttribute("aria-label", active ? "Pausieren" : "Abspielen");
  });
}
let playbackRequest = 0;
let playbackObjectUrl = null;
let loadingAudio = false;
let playbackPosition = 0;
let retryFromCache = null;
let startingAudio = null;

function showPlaybackError(error) {
  $("now-playing").textContent = error.message;
  updatePlayer();
}

async function startAudio(audio, request = playbackRequest) {
  const attempt = { request };
  startingAudio = attempt;
  let timer;
  try {
    await Promise.race([
      audio.play(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new DOMException("Wiedergabe hat nicht rechtzeitig gestartet.", "TimeoutError")), 3000);
      }),
    ]);
  } catch (error) {
    if (request !== playbackRequest || error.name === "AbortError") return;
    if (error.name !== "NotAllowedError" && retryFromCache) {
      retryFromCache();
      return;
    }
    audio.pause();
    showPlaybackError(new Error(error.name === "NotAllowedError"
      ? "Zum Abspielen erneut auf ▶ tippen."
      : "Die Audiodatei konnte nicht abgespielt werden. Tippe auf ▶, um es erneut zu versuchen."));
  } finally {
    clearTimeout(timer);
    if (startingAudio === attempt) startingAudio = null;
  }
}

function togglePlayback() {
  const audio = $("audio");
  if (!state.currentTrack) return;
  if (loadingAudio) {
    void play(state.currentTrack);
    return;
  }
  if (!audio.getAttribute("src") || audio.error) play(state.currentTrack);
  else if (audio.paused) void startAudio(audio);
  else audio.pause();
}

async function play(track, queue = null, { resumeAt = 0, autoplay = true, directCache = false } = {}) {
  const request = ++playbackRequest;
  retryFromCache = null;
  if (queue) {
    state.queue = queue;
    state.queueIndex = queue.findIndex((item) => Number(item.id) === Number(track.id));
  }
  const audio = $("audio");
  audio.pause();
  audio.removeAttribute("src");
  if (playbackObjectUrl) URL.revokeObjectURL(playbackObjectUrl);
  playbackObjectUrl = null;
  playbackPosition = resumeAt;
  audio.loop = repeatMode === "one";
  state.currentTrack = track;
  loadingAudio = true;
  $("now-playing").textContent = trackTitle(track);
  updatePlayer();

  try {
    const url = trackAudioUrl(track);
    const cachedUrl = offlineAudioEntries.get(offlineAudioKey(url));
    const localOnly = !navigator.onLine;
    const prepared = preparedAudio.get(url);
    // A mobile data connection does not imply the Mac is reachable.
    const pilotAudio = prepared?.blob ?? (localStorage.getItem(opfsPilotKey)
      ? await readOPFSAudio(offlineAudioKey(url)).catch(() => null) : null);
    if (request !== playbackRequest) return;
    const useOfflineRoute = !pilotAudio && !directCache && !cachedUrl && !prepared?.blob && !databaseAudio.has(offlineAudioKey(url))
      && (localOnly || cachedUrl) && navigator.serviceWorker?.controller;
    if (typeof caches !== "undefined" && !directCache && (useOfflineRoute || !prepared?.blob)) {
      retryFromCache = () => void play(track, null, { resumeAt, autoplay, directCache: true });
    }
    if (!useOfflineRoute && (pilotAudio || localOnly || directCache || cachedUrl)) {
      const blob = pilotAudio ?? await (prepared?.promise ?? readCachedAudio(url, cachedUrl));
      if (request !== playbackRequest) return;
      if (blob?.size) {
        playbackObjectUrl = URL.createObjectURL(blob);
      } else if (localOnly || directCache) {
        throw new Error("Diese Audiodatei ist auf dem iPhone nicht verfügbar.");
      }
    }
    const stream = new URL(url, location.href);
    stream.searchParams.set(useOfflineRoute ? "offline" : "stream", "1");
    audio.src = playbackObjectUrl ?? stream.href;
    if (autoplay) void startAudio(audio, request);
    else audio.load();
  } catch (error) {
    if (request === playbackRequest) showPlaybackError(error);
  } finally {
    if (request === playbackRequest) loadingAudio = false;
  }
}

const preparedAudio = new Map();
const databaseAudio = new Set();

function databaseAudioKey(key) {
  return token + ":" + key;
}

async function readCachedAudio(url, cachedUrl) {
  const identity = offlineAudioKey(url);
  if (localStorage.getItem(opfsPilotKey)) {
    const file = await readOPFSAudio(identity).catch(() => null);
    if (file) return file;
  }
  return readLegacyAudio(url, cachedUrl);
}

const audioDatabaseBlockSize = 32 * 1024;

async function writeDatabaseAudio(key, blob) {
  const bytes = await withOfflineStorageDeadline(blob.arrayBuffer(), 15000);
  const id = databaseAudioKey(key);
  const write = () => offlineMetadata("readwrite", (store) => {
    let count = 0;
    for (let offset = 0; offset < bytes.byteLength; offset += audioDatabaseBlockSize) {
      store.put(bytes.slice(offset, offset + audioDatabaseBlockSize), [id, count]);
      count += 1;
    }
    return store.put({ blocks: count, size: bytes.byteLength }, id);
  }, "audio");
  try {
    await write();
  } catch (error) {
    if (!["AbortError", "UnknownError", "InvalidStateError"].includes(error.name)) throw error;
    const db = offlineMetadataDb;
    offlineMetadataDb = null;
    db?.close();
    await write();
  }
}

async function readDatabaseAudio(key) {
  const id = databaseAudioKey(key);
  const stored = await offlineMetadata("readonly", (store) => store.get(id), "audio");
  if (stored instanceof ArrayBuffer) {
    return stored.byteLength ? new Blob([stored], { type: "audio/mpeg" }) : null;
  }
  if (stored?.blocks) {
    const blocks = await offlineMetadata("readonly", (store) =>
      store.getAll(IDBKeyRange.bound([id, 0], [id, stored.blocks - 1])), "audio");
    if (blocks.length !== stored.blocks || blocks.some((block) => !(block instanceof ArrayBuffer))) return null;
    const blob = new Blob(blocks, { type: "audio/mpeg" });
    return blob.size === stored.size ? blob : null;
  }
  return stored?.size ? stored : null;
}

async function readLegacyAudio(url, cachedUrl) {
  const identity = offlineAudioKey(url);
  if (identity && typeof indexedDB !== "undefined") {
    const stored = await readDatabaseAudio(identity).catch(() => null);
    if (stored?.size) return stored;
  }
  if (localStorage.getItem(legacyAudioResetKey) || typeof caches === "undefined") return null;
  const cache = await caches.open("crate-offline-audio-v1");
  let response = await cache.match(cachedUrl ?? url);
  if (!response) {
    const key = offlineAudioKey(url);
    const entry = key && (await cache.keys()).find((item) => offlineAudioKey(item.url) === key);
    if (entry) response = await cache.match(entry);
  }
  if (!response?.ok || response.status === 206) return null;
  const blob = await response.blob();
  if (blob.type.startsWith("audio/")) return blob;
  const type = response.headers.get("X-Crate-Audio-Type");
  return blob.slice(0, blob.size, type?.startsWith("audio/") ? type : "audio/mpeg");
}

function preparePlaylistAudio(tracks) {
  const playingIndex = tracks.findIndex((track) => track.id === state.currentTrack?.id);
  const start = playingIndex < 0 ? 0 : playingIndex + 1;
  const urls = tracks.slice(start, start + 2).map(trackAudioUrl);
  for (const url of preparedAudio.keys()) {
    if (!urls.includes(url)) preparedAudio.delete(url);
  }
  for (const url of urls) {
    if (preparedAudio.has(url)) continue;
    const entry = {};
    entry.promise = readCachedAudio(url, offlineAudioEntries.get(offlineAudioKey(url)))
      .then((blob) => {
        if (blob?.size) entry.blob = blob;
        else if (preparedAudio.get(url) === entry) preparedAudio.delete(url);
        return blob;
      }).catch(() => {
        if (preparedAudio.get(url) === entry) preparedAudio.delete(url);
        return null;
      });
    preparedAudio.set(url, entry);
  }
}

function rememberPlayback(started = false) {
  const track = state.currentTrack;
  const audio = $("audio");
  if (!track || !Number.isFinite(audio.duration)) return;
  const playlistId = track.playlistId ?? null;
  const same = lastPlayed?.id === track.id && lastPlayed.playlistId === playlistId;
  if (!started && !same) return;
  const position = audio.ended ? 0 : Math.floor(audio.currentTime);
  if (same && lastPlayed.position === position) return;
  lastPlayed = { id: track.id, playlistId, position };
  try { localStorage.setItem(playbackKey, JSON.stringify(lastPlayed)); } catch {}
}

function restorePlayback() {
  if (state.currentTrack || !lastPlayed) return;
  const playlist = state.playlists.find((item) => item.id === lastPlayed.playlistId);
  const queue = playlist?.tracks ?? (lastPlayed.playlistId === null || !offline ? state.tracks : []);
  const track = queue.find((item) => item.id === lastPlayed.id);
  if (!track) return;
  play(track, queue, { resumeAt: Math.max(0, Number(lastPlayed.position) || 0), autoplay: false });
  revealCurrentTrack();
}
function playbackOrder() {
  const queue = state.queue;
  if (!shuffleEnabled) return queue;
  const current = queue[state.queueIndex];
  if (shuffleSource !== queue || shuffledTracks.length !== queue.length
      || !shuffledTracks.every((track) => queue.includes(track))) {
    shuffledTracks = queue.filter((track) => track !== current);
    for (let i = shuffledTracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [shuffledTracks[i], shuffledTracks[j]] = [shuffledTracks[j], shuffledTracks[i]];
    }
    if (current) shuffledTracks.unshift(current);
    shuffleSource = queue;
  }
  return shuffledTracks;
}

function stepPlayback(direction) {
  if (state.queueIndex < 0 || !state.queue.length) return;
  const order = playbackOrder();
  const index = order.indexOf(state.queue[state.queueIndex]) + direction;
  const next = repeatMode === "all" ? (index + order.length) % order.length : index;
  if (order[next]) play(order[next], state.queue);
  else if (direction > 0 && $("audio").ended) $("now-playing").textContent = "Playlist beendet";
}

function setRepeatMode(mode) {
  repeatMode = mode;
  $("audio").loop = mode === "one";
  updatePlayer();
}
function sendFavorite(id, favorite) {
  return request("/api/favorite/" + id, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ favorite }),
    signal: AbortSignal.timeout(2500),
  });
}

async function favorite(track) {
  const value = !track.favorite;
  const pending = JSON.parse(localStorage.getItem(favoritesKey) || "{}");
  pending[track.id] = value;
  localStorage.setItem(favoritesKey, JSON.stringify(pending));
  for (const item of [track, ...state.tracks, ...state.playlists.flatMap((playlist) => playlist.tracks)]) {
    if (item.id === track.id) item.favorite = value;
  }
  render();
  if (!offline && navigator.onLine) await syncFavorites([]);
}

async function syncFavorites(tracks) {
  const pending = JSON.parse(localStorage.getItem(favoritesKey) || "{}");
  for (const [id, value] of Object.entries(pending)) {
    for (const track of tracks) {
      if (String(track.id) === id) track.favorite = value;
    }
    if (offline || !navigator.onLine) continue;
    try {
      await sendFavorite(id, value);
      const current = JSON.parse(localStorage.getItem(favoritesKey) || "{}");
      if (current[id] === value) {
        const saved = savedOfflinePlaylists();
        for (const track of saved.flatMap((playlist) => playlist.tracks)) {
          if (String(track.id) === id) track.favorite = value;
        }
        if (saved.length) await saveOfflinePlaylists(saved);
        delete current[id];
        localStorage.setItem(favoritesKey, JSON.stringify(current));
      }
    } catch {
      // Retry the saved change on the next sync.
    }
  }
}

async function load({ preferLocal = false, manualSync = false, backgroundAlbum = null, startupSnapshot = null, resolvePlaylistConflict = null } = {}) {
  if (syncingOfflineOrders) return;
  const updateRevision = offlineUpdateRevision;
  let data;
  let connectionFailed = false;
  const saved = savedOfflinePlaylists();
  const hasLocalView = saved.length || offlineCatalog.length;
  try {
    if (manualSync || (!preferLocal && (!hasLocalView || navigator.onLine))) {
      const timeout = 15000;
      if (startupSnapshot) {
        const result = await startupSnapshot;
        if (result.error) throw result.error;
        data = result.data;
      } else {
        data = await request("/api/snapshot", { signal: AbortSignal.timeout(timeout) });
      }
    }
  } catch (error) {
    if (backgroundAlbum !== null) throw error;
    const connectionError = error instanceof TypeError || ["AbortError", "TimeoutError"].includes(error.name);
    if (manualSync && connectionError) {
      throw new Error("Mac nicht erreichbar. Deine Offline-Reihenfolge bleibt auf dem iPhone gespeichert.");
    }
    if (!hasLocalView || !connectionError) throw error;
    connectionFailed = true;
  }
  if (syncingOfflineOrders || (backgroundAlbum !== null && !canRefreshPlaylist(backgroundAlbum))) return;
  if (data) {
    for (const track of [...(data.tracks || []), ...(data.playlists || []).flatMap((playlist) => playlist.tracks)]) {
      track.audio_url = localAudioUrl(track.audio_url);
    }
  }
  if (manualSync) $("sync-status").textContent = "Gleiche Playlist-Änderungen ab …";
  offline = !data;
  const pendingOperations = readPlaylistOperations();
  if (offline) {
    const tracks = new Map(saved.flatMap((playlist) => playlist.tracks.map((track) => [track.id, { ...track, playlistId: undefined }])));
    const savedById = new Map(saved.map((playlist) => [playlist.id, playlist]));
    const catalogIds = new Set(offlineCatalog.map((playlist) => playlist.id));
    const playlists = [
      ...offlineCatalog.map((playlist) => {
        const snapshot = savedById.get(playlist.id);
        const available = new Map(snapshot?.tracks.map((track) => [track.album_track_id, track]));
        const localTracks = playlist.tracks.flatMap((entry) => {
          const track = available.get(entry.album_track_id) ?? tracks.get(entry.id);
          return track?.id === entry.id ? [{ ...entry, audio_url: track.audio_url }] : [];
        });
        return { ...playlist, tracks: localTracks, offlineEntries: playlist.tracks, offlinePartial: !snapshot
          || snapshot.offlinePartial || localTracks.length !== playlist.tracks.length };
      }),
      ...saved.filter((playlist) => !catalogIds.has(playlist.id)),
    ];
    for (const operation of pendingOperations) applyPlaylistOperation(playlists, operation);
    data = { tracks: [...tracks.values()], playlists };
  } else if (pendingOperations.length && !syncingOfflineOrders && !savingPlaylistOrder) {
    syncingOfflineOrders = true;
    try {
      await syncPlaylistOperations(data.playlists || [], saved, pendingOperations, resolvePlaylistConflict);
    } finally {
      syncingOfflineOrders = false;
    }
  }
  const serverPlaylists = !offline ? data.playlists : null;
  if (serverPlaylists && readPlaylistOperations().length) {
    data.playlists = serverPlaylists.map((playlist) => ({ ...playlist, tracks: [...playlist.tracks] }));
    for (const operation of readPlaylistOperations()) applyPlaylistOperation(data.playlists, operation);
  }
  const pending = JSON.parse(localStorage.getItem(notesKey) || "{}");
  const allTracks = [...(data.tracks || []), ...(data.playlists || []).flatMap((playlist) => playlist.tracks)];
  await syncFavorites(allTracks);
  const names = JSON.parse(localStorage.getItem(namesKey) || "{}");
  for (const [id, change] of Object.entries(names)) {
    const tracks = allTracks.filter((track) => String(track.id) === id);
    if (!tracks.length) continue;
    const remote = (tracks[0].display_name || "").replace(/\.[^.]+$/, "");
    if (!offline && (remote === change.base || remote === change.name)) {
      try {
        if (remote !== change.name) await sendTrackName(id, change.name);
        for (const track of [...tracks, ...saved.flatMap((playlist) => playlist.tracks)]) {
          if (String(track.id) !== id) continue;
          const extension = (track.display_name || "").match(/\.[^.]+$/)?.[0] ?? "";
          track.display_name = change.name + extension;
          delete track.pendingTitle;
        }
        if (saved.length) await saveOfflinePlaylists(saved);
        delete names[id];
        localStorage.setItem(namesKey, JSON.stringify(names));
      } catch {
        // Keep the pending title for the next sync.
      }
    }
    for (const track of tracks) track.pendingTitle = change.name;
  }
  for (const [id, change] of Object.entries(pending)) {
    const tracks = allTracks.filter((track) => String(track.id) === id);
    if (!tracks.length) continue;
    const remoteNotes = tracks[0].notes || "";
    if (!offline && (remoteNotes === change.base || remoteNotes === change.notes)) {
      try {
        if (remoteNotes !== change.notes) {
          await request("/api/notes/" + id, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ notes: change.notes }),
            signal: AbortSignal.timeout(2500),
          });
        }
        for (const track of saved.flatMap((playlist) => playlist.tracks)) {
          if (String(track.id) === id) track.notes = change.notes;
        }
        if (saved.length) await saveOfflinePlaylists(saved);
        delete pending[id];
        localStorage.setItem(notesKey, JSON.stringify(pending));
      } catch {
        // Keep the draft for the next sync.
      }
    }
    for (const track of tracks) track.notes = change.notes;
  }
  const queueAlbum = state.playlists.find((playlist) => playlist.tracks === state.queue);
  state.tracks = data.tracks || [];
  state.playlists = data.playlists || [];
  for (const playlist of state.playlists) {
    for (const track of playlist.tracks) track.playlistId = playlist.id;
  }
  if (queueAlbum) {
    const updatedQueue = state.playlists.find((playlist) => playlist.id === queueAlbum.id)?.tracks;
    const current = state.currentTrack;
    const index = current && updatedQueue ? updatedQueue.findIndex((track) =>
      track.album_track_id === current.album_track_id && track.id === current.id) : -1;
    if (index >= 0) {
      state.queue = updatedQueue;
      state.queueIndex = index;
    }
  }
  render();
  if (preferLocal) {
    const visiblePlaylists = state.playlists;
    void refreshOfflineStates().catch(console.warn).then(() => {
      if (state.playlists !== visiblePlaylists) return;
      render();
      restorePlayback();
    });
    return;
  }
  if (serverPlaylists) await savePlaylistCatalog(serverPlaylists).catch(console.warn);
  if (manualSync) $("sync-status").textContent = "Prüfe vorhandene Offline-Dateien …";
  let recoveryError;
  const recovery = !offline && backgroundAlbum === null && !downloading
    ? await recoverOfflinePlaylists().catch((error) => { recoveryError = error; return null; }) : null;
  if (!downloading && updateRevision === offlineUpdateRevision) await refreshOfflineStates().catch(console.warn);
  render();
  restorePlayback();
  if (!manualSync && backgroundAlbum === null && !preferLocal
      && !downloading && updateRevision === offlineUpdateRevision) {
    const status = $("sync-status");
    if (connectionFailed) {
      status.hidden = false;
      status.textContent = "Mac nicht erreichbar. Crate zeigt die gespeicherten Offline-Playlists.";
    } else if (recoveryError) {
      status.hidden = false;
      status.textContent = "Offline-Playlists konnten nicht aktualisiert werden. " + offlineStorageMessage(recoveryError);
    } else if (recovery) {
      status.hidden = false;
      status.textContent = `Offline auf diesem iPhone: ${savedOfflinePlaylists().length} Playlists · ${recovery.complete ? recovery.cachedFiles + " Audiodateien" : "Speicherprüfung unvollständig"} · Version 119`;
    }
  }
  return recovery;
}

let offlineSnapshots;
let offlineCatalog = [];
let offlineMetadataDb;
let offlineMetadataOpening;

function openOfflineMetadata() {
  if (offlineMetadataDb) return Promise.resolve(offlineMetadataDb);
  if (!offlineMetadataOpening) {
    offlineMetadataOpening = new Promise((resolve, reject) => {
      const opening = indexedDB.open("crate-offline-metadata", 2);
      let blocked = false;
      const timer = setTimeout(() => {
        blocked = true;
        reject(new Error("Offline-Datenbank antwortet nicht."));
      }, 5000);
      opening.onupgradeneeded = () => {
        const db = opening.result;
        if (!db.objectStoreNames.contains("playlists")) db.createObjectStore("playlists");
        if (!db.objectStoreNames.contains("audio")) db.createObjectStore("audio");
      };
      opening.onsuccess = () => {
        clearTimeout(timer);
        const db = opening.result;
        if (blocked) {
          db.close();
          return;
        }
        offlineMetadataDb = db;
        const release = () => {
          if (offlineMetadataDb === db) offlineMetadataDb = null;
        };
        db.onclose = release;
        db.onversionchange = () => {
          release();
          db.close();
        };
        resolve(db);
      };
      opening.onerror = () => { clearTimeout(timer); reject(opening.error); };
      opening.onblocked = () => {
        clearTimeout(timer);
        blocked = true;
        reject(new Error("Offline-Datenbank ist blockiert."));
      };
    }).finally(() => { offlineMetadataOpening = null; });
  }
  return offlineMetadataOpening;
}

async function offlineMetadata(mode, operation, storeName = "playlists") {
  let db = await openOfflineMetadata();
  let transaction;
  try {
    transaction = db.transaction(storeName, mode);
  } catch (error) {
    if (error.name !== "InvalidStateError") throw error;
    if (offlineMetadataDb === db) offlineMetadataDb = null;
    db = await openOfflineMetadata();
    transaction = db.transaction(storeName, mode);
  }
  return new Promise((resolve, reject) => {
    const request = operation(transaction.objectStore(storeName));
    let requestError;
    transaction.onerror = (event) => {
      requestError ??= event.target.error;
    };
    const timer = setTimeout(() => {
      reject(new Error("Offline-Datenbank antwortet nicht."));
      try { transaction.abort(); } catch { /* The transaction may have just finished. */ }
    }, storeName === "audio" && mode === "readwrite" ? 20000 : 5000);
    transaction.oncomplete = () => {
      clearTimeout(timer);
      resolve(request.result);
    };
    transaction.onabort = () => {
      clearTimeout(timer);
      reject(requestError || transaction.error || request.error || new DOMException("Offline-Speichern abgebrochen.", "AbortError"));
    };
  });
}

async function restoreOfflineMetadata() {
  const [snapshots, catalog] = await Promise.all([
    offlineMetadata("readonly", (store) => store.get(pilotKey)),
    offlineMetadata("readonly", (store) => store.get(pilotKey + ":catalog")).then((catalog) => catalog ?? []),
  ]);
  offlineSnapshots ??= snapshots;
  if (!offlineCatalog.length) offlineCatalog = catalog;
}

function savedOfflinePlaylists() {
  const saved = offlineSnapshots ?? JSON.parse(localStorage.getItem(pilotKey) || "null");
  const playlists = Array.isArray(saved) ? saved : saved ? [saved] : [];
  return playlists.map((playlist) => ({
    ...playlist,
    tracks: playlist.tracks.map((track) => ({ ...track, audio_url: localAudioUrl(track.audio_url) })),
  }));
}

async function saveOfflinePlaylists(playlists) {
  if (offlineMetadataDb) {
    try {
      await offlineMetadata("readwrite", (store) => store.put(playlists, pilotKey));
      offlineSnapshots = playlists;
      return;
    } catch (error) {
      console.warn("Offline-Datenbank konnte nicht gespeichert werden", error);
    }
  }
  localStorage.setItem(pilotKey, JSON.stringify(playlists));
  offlineSnapshots = playlists;
}

async function savePlaylistCatalog(playlists) {
  offlineCatalog = playlists.map((playlist) => ({
    ...playlist, tracks: playlist.tracks.map(({ pendingTitle, ...track }) => track),
  }));
  let storedLocally = false;
  try {
    localStorage.setItem(pilotKey + ":catalog", JSON.stringify(offlineCatalog));
    storedLocally = true;
  } catch (error) {
    if (!offlineMetadataDb) throw error;
  }
  if (offlineMetadataDb) {
    try {
      await offlineMetadata("readwrite", (store) => store.put(offlineCatalog, pilotKey + ":catalog"));
    } catch (error) {
      if (!storedLocally) throw error;
    }
  }
}

function readPlaylistOperations() {
  const queue = localStorage.getItem(operationKey);
  if (queue !== null) return JSON.parse(queue);
  const oldMoves = JSON.parse(localStorage.getItem(moveKey) || "null");
  const oldOrders = JSON.parse(localStorage.getItem(orderKey) || "{}");
  const operations = [
    ...(Array.isArray(oldMoves) ? oldMoves : oldMoves ? [oldMoves] : []),
    ...Object.entries(oldOrders).map(([id, change]) => ({ source: Number(id), ...change })),
  ];
  if (operations.length) savePlaylistOperations(operations);
  return operations;
}

function savePlaylistOperations(operations) {
  localStorage.setItem(operationKey, JSON.stringify(operations));
  localStorage.removeItem(orderKey);
  localStorage.removeItem(moveKey);
}

function playlistOrder(playlist) {
  return playlist.fullOrder ?? playlist.tracks.map((track) => track.album_track_id);
}

function orderedTracks(tracks, order) {
  const positions = new Map(order.map((id, index) => [id, index + 1]));
  return tracks.filter((track) => positions.has(track.album_track_id))
    .map((track) => ({ ...track, position: positions.get(track.album_track_id) }))
    .sort((a, b) => a.position - b.position);
}

function applyPlaylistOperation(playlists, operation, orders = null) {
  const source = playlists.find((playlist) => playlist.id === operation.source);
  const target = playlists.find((playlist) => playlist.id === (operation.target ?? operation.source));
  if (!orders) {
    if (!source || !target) return;
    if (operation.order) {
      const visible = new Set(operation.base);
      const full = playlistOrder(source);
      if (!operation.base.every((id) => full.includes(id))) return;
      const desired = operation.order.values();
      orders = { [source.id]: full.map((id) => visible.has(id) ? desired.next().value : id) };
    } else {
      const full = playlistOrder(source);
      if (!full.includes(operation.entry)) return;
      const sourceOrder = full.filter((id) => id !== operation.entry);
      const targetOrder = source === target ? sourceOrder : [...playlistOrder(target)];
      if (operation.anchor != null && !targetOrder.includes(operation.anchor)) return;
      if (targetOrder.includes(operation.entry)) return;
      const index = operation.anchor == null ? targetOrder.length
        : targetOrder.indexOf(operation.anchor) + Number(operation.after);
      targetOrder.splice(index, 0, operation.entry);
      orders = { [source.id]: sourceOrder, [target.id]: targetOrder };
    }
  }
  if (source && target && source !== target) {
    for (const field of ["offlineEntries", "tracks"]) {
      const song = source[field]?.find((track) => track.album_track_id === operation.entry);
      if (song && target[field] && !target[field].some((track) => track.album_track_id === operation.entry)) {
        target[field] = [...target[field], { ...song, playlistId: target.id }];
      }
    }
  }
  for (const playlist of new Set([source, target])) {
    const order = playlist && orders[playlist.id];
    if (!order) continue;
    playlist.fullOrder = order;
    playlist.tracks = orderedTracks(playlist.tracks, order);
    if (playlist.offlineEntries) playlist.offlineEntries = orderedTracks(playlist.offlineEntries, order);
  }
}

function rebaseLegacyPlaylistOperation(playlists, operation) {
  const source = playlists.find((playlist) => playlist.id === operation.source);
  if (!source) return null;
  const sourceBase = playlistOrder(source);
  if (operation.order) {
    const current = new Set(sourceBase);
    const order = operation.order.filter((id) => current.has(id));
    const known = new Set(order);
    return order.length
      ? { ...operation, base: sourceBase.filter((id) => known.has(id)), order, fullBase: sourceBase }
      : null;
  }
  const target = playlists.find((playlist) => playlist.id === operation.target);
  if (!target || !sourceBase.includes(operation.entry)) return null;
  const targetBase = playlistOrder(target);
  if (operation.anchor != null && !targetBase.includes(operation.anchor)) return null;
  return { ...operation, sourceBase, targetBase };
}

async function syncPlaylistOperations(playlists, saved, operations, resolution) {
  playlistConflict = "";
  playlistSyncError = "";
  for (const operation of operations) {
    try {
      const legacyOrder = Boolean(operation.order);
      const payload = JSON.stringify(operation) === resolution
        ? rebaseLegacyPlaylistOperation(playlists, operation) : operation;
      if (!payload) {
        playlistConflict = "Die gespeicherte Änderung passt zu keinem gültigen Ziel mehr.";
        return;
      }
      const result = await request(legacyOrder ? "/api/offline-playlist-order/" + operation.source
        : "/api/offline-playlist-move", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      if (result.conflict) {
        playlistConflict = result.reason || "Die Ausgangsreihenfolge wurde am Mac geändert.";
        return;
      }
      const orders = legacyOrder ? { [operation.source]: result.order } : result.orders;
      if (!orders || (legacyOrder && !Array.isArray(result.order))) {
        throw new Error("Der Mac hat die neue Playlist-Reihenfolge nicht bestätigt.");
      }
      const local = saved.find((playlist) => playlist.id === operation.source)?.tracks
        .find((track) => track.album_track_id === operation.entry);
      applyPlaylistOperation(playlists, operation, orders);
      if (local && operation.target !== operation.source
          && !saved.some((playlist) => playlist.id === operation.target)) {
        const destination = playlists.find((playlist) => playlist.id === operation.target);
        if (destination) saved.push({ ...destination, tracks: [], offlinePartial: true });
      }
      applyPlaylistOperation(saved, operation, orders);
      await saveOfflinePlaylists(saved);
      await savePlaylistCatalog(playlists);
      savePlaylistOperations(readPlaylistOperations().slice(1));
    } catch (error) {
      playlistSyncError = error.name === "TimeoutError"
        ? "Der Mac hat den Playlist-Abgleich nicht rechtzeitig bestätigt." : error.message;
      console.warn("Playlist-Änderung wartet auf Abgleich", error);
      return;
    }
  }
}

async function queuePlaylistOperation(playlist, track, anchor, placement, targetId) {
  const source = state.playlists.find((item) => item.id === playlist.id);
  const target = state.playlists.find((item) => item.id === (targetId ?? playlist.id));
  if (!source || !target) throw new Error("Die Playlist-Daten sind auf dem iPhone nicht verfügbar.");
  const operation = {
    relative: true, source: source.id, target: target.id, entry: track.album_track_id,
    anchor: anchor?.album_track_id ?? null, after: placement === "after",
  };
  if (operation.entry === operation.anchor || (source === target && !anchor)) return;
  if (source !== target && (target.offlineEntries ?? target.tracks).some((item) => item.id === track.id)) {
    throw new Error("Der Song ist bereits in der Ziel-Playlist.");
  }
  savePlaylistOperations([...readPlaylistOperations(), operation]);
  const queuePlaylist = state.playlists.find((item) => item.tracks === state.queue);
  applyPlaylistOperation(state.playlists, operation);
  if (queuePlaylist) {
    const destination = queuePlaylist === source && state.currentTrack?.id === track.id ? target : queuePlaylist;
    state.queue = destination.tracks;
    state.queueIndex = state.queue.findIndex((item) => item.id === state.currentTrack?.id);
  }
  if (source !== target) selectPlaylist(target.id);
}

function setDownloadButton(button, status) {
  const label = status === "ready" ? "Offline verfügbar · Downloads prüfen"
    : "Fehlende Dateien der Playlist herunterladen";
  button.classList.toggle("is-downloaded", status === "ready");
  button.classList.toggle("is-pending", status === "pending");
  button.setAttribute("aria-label", label);
  button.title = label;
}

function fetchOfflineAudio(url, reportProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("GET", url.href);
    request.responseType = "arraybuffer";
    request.timeout = 30000;
    request.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        reportProgress(Math.floor(event.loaded * 100 / event.total));
      }
    };
    request.onload = () => {
      const type = request.getResponseHeader("X-Crate-Audio-Type") ?? request.getResponseHeader("Content-Type");
      if (request.status !== 200 || !type?.startsWith("audio/") || !request.response?.byteLength) {
        reject(new Error(`Audiodatei konnte nicht geladen werden (HTTP ${request.status}).`));
        return;
      }
      resolve(new Response(request.response, { headers: { "Content-Type": type } }));
    };
    request.onerror = () => reject(new Error("Die Verbindung zum Mac wurde beim Download unterbrochen."));
    request.ontimeout = () => reject(new Error("Der Mac hat die Audiodatei nicht innerhalb von 30 Sekunden übertragen."));
    request.onabort = () => reject(new Error("Der Download wurde abgebrochen."));
    request.send();
  });
}

const offlineStates = new Map();
const offlineCacheCoverage = new Map();
let offlineAudioEntries = new Map();
let syncConfirmed = false;
let syncBusy = false;

function playlistAudioUrls(playlist) {
  return [...new Set(playlist.tracks.map((track) => new URL(track.audio_url, location.href))
    .filter((url) => url.searchParams.get("version") !== "instrumental")
    .map((url) => url.href))];
}

function offlinePreferences() {
  const stored = localStorage.getItem(pilotKey + ":selected");
  const saved = Object.fromEntries(
    savedOfflinePlaylists().map((playlist) => [playlist.id, playlistAudioUrls(playlist)])
  );
  return stored ? { ...saved, ...JSON.parse(stored) } : saved;
}

function saveOfflinePreferences(preferences) {
  localStorage.setItem(pilotKey + ":selected", JSON.stringify(preferences));
}

function pendingPlaylistChange(id) {
  return readPlaylistOperations().some((operation) =>
    [operation.source, operation.target].includes(Number(id)));
}

function syncPending() {
  return readPlaylistOperations().length > 0
    || Object.keys(JSON.parse(localStorage.getItem(favoritesKey) || "{}")).length > 0
    || Object.keys(JSON.parse(localStorage.getItem(namesKey) || "{}")).length > 0
    || Object.keys(JSON.parse(localStorage.getItem(notesKey) || "{}")).length > 0;
}

function updateSyncButton() {
  const button = $("reload");
  const pending = syncPending();
  const ready = syncConfirmed && !offline && !pending && !syncBusy;
  button.textContent = ready ? "✓" : "↻";
  button.dataset.status = ready ? "ready" : pending ? "pending" : "neutral";
  button.setAttribute("aria-label", ready ? "Synchron · erneut abgleichen"
    : pending ? "Änderungen ausstehend · abgleichen" : "Mit Mac abgleichen");
}

async function inspectAudioCache(cache, urls, thorough = false, includeOPFS = true) {
  const legacyCleared = Boolean(localStorage.getItem(legacyAudioResetKey));
  const inventory = legacyCleared
    ? { complete: true, entries: new Map(), issues: [] }
    : await inspectLegacyAudioCache(cache, urls, thorough);
  if (!includeOPFS) inventory.cacheEntries = new Map(inventory.entries);
  if (includeOPFS && localStorage.getItem(opfsPilotKey)) {
    try {
      const names = await withOfflineStorageDeadline((async () => {
        const directory = await openOPFSAudio();
        const present = new Set();
        for await (const [name, handle] of directory.entries()) {
          if (handle.kind === "file" && (await handle.getFile()).size) present.add(name);
        }
        return present;
      })());
      for (const url of urls) {
        const key = offlineAudioKey(url);
        if (key && names.has(opfsAudioName(key))) inventory.entries.set(key, url);
      }
    } catch (error) {
      if (error.name !== "NotFoundError") {
        inventory.complete = false;
        inventory.issues.push("OPFS: " + error.message);
      }
    }
  }
  if (typeof indexedDB === "undefined") return inventory;
  const keys = await offlineMetadata("readonly", (store) => store.getAllKeys(), "audio").catch((error) => {
    inventory.issues.push("Audiodatenbank: " + error.message);
    return null;
  });
  if (!keys) return { ...inventory, complete: false };
  databaseAudio.clear();
  const prefix = token + ":";
  for (const key of keys) {
    if (typeof key === "string" && key.startsWith(prefix)) databaseAudio.add(key.slice(prefix.length));
  }
  for (const url of urls) {
    const identity = offlineAudioKey(url);
    if (databaseAudio.has(identity)) inventory.entries.set(identity, url);
  }
  return inventory;
}

async function withOfflineStorageDeadline(operation, timeout = 5000) {
  let timer;
  try {
    return await Promise.race([operation, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("Offline-Speicher antwortet nicht.")), timeout);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function inspectLegacyAudioCache(cache, urls, thorough) {
  if (!cache) return { complete: false, entries: new Map(), issues: ["Audio-Cache lässt sich nicht öffnen"] };
  try {
    const entries = await withOfflineStorageDeadline(cache.keys(), thorough ? 30000 : 5000);
    return { complete: true, issues: [], entries: new Map(entries.flatMap(({ url }) => {
      const key = offlineAudioKey(url);
      return key ? [[key, url]] : [];
    })) };
  } catch (error) {
    const entries = thorough ? new Map() : new Map(offlineAudioEntries);
    const candidates = new Map();
    for (const url of urls) {
      const key = offlineAudioKey(url);
      if (!key) continue;
      if (!candidates.has(key)) candidates.set(key, new Set());
      candidates.get(key).add(url);
    }
    const checks = [...candidates];
    const deadline = Date.now() + (thorough ? 30000 : 5000);
    for (let offset = 0; offset < checks.length && Date.now() < deadline; offset += 8) {
      await Promise.allSettled(checks.slice(offset, offset + 8).map(async ([key, aliases]) => {
        if (entries.has(key)) aliases.add(entries.get(key));
        for (const url of aliases) {
          const response = await withOfflineStorageDeadline(cache.match(url), Math.min(2000, Math.max(0, deadline - Date.now()))).catch(() => undefined);
          if (response?.ok && response.status !== 206) {
            entries.set(key, url);
            return;
          }
        }
        if (Date.now() >= deadline) return;
        entries.delete(key);
        for (const url of aliases) {
          const matches = await withOfflineStorageDeadline(cache.keys(url, { ignoreSearch: true }), Math.min(2000, Math.max(0, deadline - Date.now()))).catch(() => []);
          const match = matches.find((entry) => offlineAudioKey(entry.url) === key);
          if (match) {
            entries.set(key, match.url);
            return;
          }
        }
      }));
    }
    return { complete: false, entries, issues: ["Audio-Cache konnte die Dateiliste nicht lesen. " + error.message] };
  }
}

let offlineInventoryComplete = false;

async function refreshOfflineStates(thorough = false) {
  const updateRevision = offlineUpdateRevision;
  const preferences = offlinePreferences();
  const saved = savedOfflinePlaylists();
  if (typeof caches === "undefined" && typeof indexedDB === "undefined") {
    return { entries: new Map(), issues: ["Kein Zugriff auf den lokalen Web-Speicher"] };
  }
  const cache = localStorage.getItem(legacyAudioResetKey) ? null
    : await withOfflineStorageDeadline(globalThis.caches?.open("crate-offline-audio-v1")).catch(() => null);
  const playlists = state.playlists.filter((playlist) => Object.hasOwn(preferences, playlist.id));
  const inventory = await inspectAudioCache(cache, [...[...playlists, ...saved].flatMap(playlistAudioUrls), ...Object.values(preferences).flat()], thorough);
  if (downloading || updateRevision !== offlineUpdateRevision) return inventory;
  offlineInventoryComplete = inventory.complete;
  offlineAudioEntries = inventory.entries;
  offlineStates.clear();
  for (const id of Object.keys(preferences)) offlineStates.set(String(id), "pending");
  offlineCacheCoverage.clear();
  for (const id of Object.keys(preferences)) {
    const snapshot = saved.find((playlist) => String(playlist.id) === id);
    const catalog = offlineCatalog.find((playlist) => String(playlist.id) === id);
    const live = state.playlists.find((playlist) => String(playlist.id) === id);
    const desired = offline ? catalog ?? snapshot : live;
    if (!desired) continue;
    const urls = playlistAudioUrls(desired);
    const present = urls.filter((url) => offlineAudioEntries.has(offlineAudioKey(url))).length;
    offlineCacheCoverage.set(id, { present, total: urls.length, verified: inventory.complete });
    if (!inventory.complete && present !== urls.length) offlineStates.set(id, "unverified");
    if (urls.length && present === urls.length && (catalog || !offline || !snapshot?.offlinePartial)) {
      offlineStates.set(id, "ready");
    }
  }
  return inventory;
}

function localAudioUrl(value) {
  const url = new URL(value, location.href);
  return new URL(url.pathname + url.search, location.origin).href;
}

function offlineAudioKey(value) {
  const url = new URL(value, location.href);
  if (url.searchParams.get("token") !== token
      || !/^\/api\/audio\/\d+$/.test(url.pathname)) return null;
  return url.pathname + (url.searchParams.get("version") === "instrumental" ? "?version=instrumental" : "");
}

async function recoverOfflinePlaylists(playlists = state.playlists) {
  if (typeof caches === "undefined" && !offlineMetadataDb) return null;
  const cache = localStorage.getItem(legacyAudioResetKey) ? null
    : await withOfflineStorageDeadline(globalThis.caches?.open("crate-offline-audio-v1")).catch(() => null);
  const inventory = await inspectAudioCache(cache, playlists.flatMap(playlistAudioUrls));
  const audio = inventory.entries;
  const saved = savedOfflinePlaylists();
  const snapshots = new Map(saved.map((playlist) => [String(playlist.id), playlist]));
  const removed = JSON.parse(localStorage.getItem(pilotKey + ":removed") || "[]");
  const selected = JSON.parse(localStorage.getItem(pilotKey + ":selected") || "{}");
  offlineCacheCoverage.clear();
  const recoveredIds = new Set();
  for (const playlist of playlists) {
    const id = String(playlist.id);
    if (removed.includes(id) || pendingPlaylistChange(id)) continue;
    const urls = playlistAudioUrls(playlist);
    const present = urls.filter((url) => audio.has(offlineAudioKey(url))).length;
    if (!present) {
      if (inventory.complete) snapshots.delete(id);
      continue;
    }
    offlineCacheCoverage.set(id, { present, total: urls.length });
    const tracks = playlist.tracks.flatMap((track) => {
      const original = new URL(track.audio_url, location.href);
      const instrumental = new URL(original);
      instrumental.searchParams.set("version", "instrumental");
      const hasBeat = track.has_instrumental && audio.has(offlineAudioKey(instrumental));
      if (audio.has(offlineAudioKey(original))) return [{ ...track, has_instrumental: hasBeat }];
      if (hasBeat) return [{ ...track, audio_url: instrumental.href, has_instrumental: false }];
      return [];
    });
    if (!Object.hasOwn(selected, id) || !snapshots.has(id)) recoveredIds.add(id);
    if (inventory.complete || !snapshots.has(id) || present === urls.length) {
      snapshots.set(id, { ...playlist, tracks, offlinePartial: present !== urls.length });
    }
  }
  const serialized = JSON.stringify([...snapshots.values()]);
  if (serialized !== JSON.stringify(saved)) await saveOfflinePlaylists([...snapshots.values()]);
  return { cachedFiles: audio.size, recoveredIds, complete: inventory.complete };
}

function opfsAudioName(key) {
  return encodeURIComponent(key);
}

async function openOPFSAudio(create = false) {
  if (!navigator.storage?.getDirectory) {
    throw new Error("Dieser Browser unterstützt den OPFS-Dateispeicher nicht.");
  }
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle("crate-audio-" + encodeURIComponent(token), { create });
}

async function isWaveAudio(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const container = String.fromCharCode(...bytes.slice(0, 4));
  return ["RIFF", "RF64", "BW64", "RIFX"].includes(container)
    && String.fromCharCode(...bytes.slice(8, 12)) === "WAVE";
}

async function removeOfflineWaveFiles() {
  let directory;
  try {
    directory = await openOPFSAudio();
  } catch (error) {
    if (error.name === "NotFoundError") return;
    throw error;
  }
  for await (const [name, handle] of directory.entries()) {
    if (handle.kind !== "file") continue;
    if (await isWaveAudio(await handle.getFile())) await directory.removeEntry(name);
  }
  preparedAudio.clear();
}

let waveCleanup;
function cleanOfflineWaveFiles() {
  waveCleanup ??= removeOfflineWaveFiles().catch((error) => {
    waveCleanup = null;
    throw error;
  });
  return waveCleanup;
}

async function opfsPlaybackBlob(file) {
  const bytes = await file.arrayBuffer();
  const header = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12));
  const tag = (start, end) => String.fromCharCode(...header.slice(start, end));
  let type = file.type;
  if (!type.startsWith("audio/")) {
    if (tag(0, 4) === "RIFF" && tag(8, 12) === "WAVE") type = "audio/wav";
    else if (tag(4, 8) === "ftyp") type = "audio/mp4";
    else if (tag(0, 4) === "fLaC") type = "audio/flac";
    else if (tag(0, 4) === "OggS") type = "audio/ogg";
    else if (tag(0, 4) === "FORM") type = "audio/aiff";
    else type = "audio/mpeg";
  }
  return new Blob([bytes], { type });
}

async function readOPFSAudio(key, directory = null) {
  if (!key) return null;
  try {
    return await withOfflineStorageDeadline((async () => {
      const storage = directory ?? await openOPFSAudio();
      const handle = await storage.getFileHandle(opfsAudioName(key));
      const file = await handle.getFile();
      return file.size ? (directory ? file : opfsPlaybackBlob(file)) : null;
    })());
  } catch (error) {
    if (error.name === "NotFoundError") return null;
    throw error;
  }
}

async function removeVerifiedCacheCopy(cache, cachedUrl, file) {
  const response = await withOfflineStorageDeadline(cache.match(cachedUrl));
  if (!response?.ok || response.status === 206) return false;
  const original = await withOfflineStorageDeadline(response.blob());
  if (!original.size || original.size !== file.size) return false;
  const blockSize = 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += blockSize) {
    const end = offset + blockSize;
    const saved = new Uint8Array(await withOfflineStorageDeadline(file.slice(offset, end).arrayBuffer()));
    const cached = new Uint8Array(await withOfflineStorageDeadline(original.slice(offset, end).arrayBuffer()));
    if (saved.length !== cached.length || !saved.every((byte, index) => byte === cached[index])) return false;
  }
  return withOfflineStorageDeadline(cache.delete(cachedUrl));
}

async function storeOPFSPlaylist(playlist, urls, directory, readLegacyInventory, report) {
  let reused = 0;
  let downloaded = 0;
  let removed = 0;
  let retained = 0;
  let unverified = 0;
  const failures = [];
  for (const [index, url] of urls.entries()) {
    const key = offlineAudioKey(url);
    const progress = `${index + 1}/${urls.length}`;
    let step;
    const mark = (message) => {
      step = message;
      report(message);
    };
    mark(`Prüfe Datei ${progress} …`);
    try {
      let opfsReadFailed = false;
      let file = await readOPFSAudio(key, directory).catch((error) => {
        if (!/transient|out of memory|connection is lost/i.test(error.message)) throw error;
        opfsReadFailed = true;
        return null;
      });
      if (!file && databaseAudio.has(key) && localStorage.getItem(legacyAudioResetKey)) {
        file = await readLegacyAudio(url);
      }
      const legacyInventory = await readLegacyInventory();
      let cacheUrl = legacyInventory.cacheEntries.get(key);
      if (!cacheUrl && !legacyInventory.complete && legacyInventory.cache) {
        const match = await withOfflineStorageDeadline(legacyInventory.cache.match(url), 1500).catch(() => null);
        if (match?.ok && match.status === 200) cacheUrl = url;
      }
      if (!file) {
        const cachedUrl = cacheUrl ?? legacyInventory.entries.get(key);
        let blob;
        if (cachedUrl) {
          mark(`Übernehme ${progress} …`);
          blob = await withOfflineStorageDeadline(readLegacyAudio(url, cachedUrl), 15000).catch(() => null);
          if (!blob?.size) {
            unverified += 1;
            continue;
          }
        } else {
          if (!legacyInventory.complete) {
            unverified += 1;
            continue;
          }
          mark(`Lade ${progress} …`);
          const source = new URL(url, location.href);
          source.searchParams.set("download", "1");
          source.searchParams.set("attempt", String(Date.now()));
          const response = await fetchOfflineAudio(source, (percent) => {
            mark(`Lade ${progress} · ${percent}%`);
          });
          mark(`Prüfe Format ${progress} …`);
          blob = await response.blob();
        }
        if (await isWaveAudio(blob)) throw new Error("Der Mac hat eine WAV-Datei geliefert. Für Downloads ist nur MP3 vorgesehen.");
        mark(`Schreibe Datei ${progress} nach OPFS (${blob.size} Bytes) …`);
        try {
          if (opfsReadFailed) throw new Error("OPFS vorübergehend nicht verfügbar.");
          const handle = await withOfflineStorageDeadline(directory.getFileHandle(opfsAudioName(key), { create: true }));
          const writable = await withOfflineStorageDeadline(handle.createWritable());
          try {
            const blockSize = 1024 * 1024;
            for (let offset = 0; offset < blob.size; offset += blockSize) {
              const block = await withOfflineStorageDeadline(blob.slice(offset, offset + blockSize).arrayBuffer());
              await withOfflineStorageDeadline(writable.write({ type: "write", position: offset, data: block }), 15000);
            }
            await withOfflineStorageDeadline(writable.close(), 15000);
          } catch (error) {
            await withOfflineStorageDeadline(writable.abort()).catch(() => {});
            throw error;
          }
          mark(`Lese Datei ${progress} aus OPFS zurück …`);
          file = await readOPFSAudio(key, directory);
          if (!file || file.size !== blob.size) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            file = await readOPFSAudio(key);
            if (!file || file.size !== blob.size) {
              await withOfflineStorageDeadline(directory.removeEntry(opfsAudioName(key))).catch(() => {});
              throw new Error(`OPFS konnte Datei ${progress} nicht vollständig bestätigen (${file?.size ?? 0} von ${blob.size} Bytes lesbar).`);
            }
          }
        } catch (error) {
          if (typeof indexedDB === "undefined" || error.name === "QuotaExceededError") throw error;
          mark(`Schreibe Datei ${progress} in die Audiodatenbank (${blob.size} Bytes) …`);
          await writeDatabaseAudio(key, blob);
          mark(`Lese Datei ${progress} aus der Audiodatenbank zurück …`);
          file = await readDatabaseAudio(key);
          if (file?.size !== blob.size) throw error;
          databaseAudio.add(key);
          legacyInventory.entries.set(key, url);
        }
        if (cachedUrl) reused += 1;
        else downloaded += 1;
      }
      if (cacheUrl && legacyInventory.cache) {
        report(`Räume alten Cache auf ${progress} …`);
        const deleted = await removeVerifiedCacheCopy(legacyInventory.cache, cacheUrl, file).catch(() => false);
        if (deleted) {
          legacyInventory.cacheEntries.delete(key);
          removed += 1;
        } else {
          retained += 1;
        }
      }
    } catch (error) {
      if (error.name === "QuotaExceededError" || /connection is lost/i.test(error.message)) throw error;
      failures.push({ index: index + 1, message: `${step} ${error.name}: ${error.message}` });
    }
  }
  if (unverified || failures.length) {
    offlineCacheCoverage.set(String(playlist.id), {
      present: urls.length - unverified - failures.length,
      total: urls.length,
      verified: true,
    });
    offlineStates.set(String(playlist.id), "pending");
    return { reused, downloaded, removed, retained, unverified, failures };
  }
  const saved = savedOfflinePlaylists().filter((item) => item.id !== playlist.id);
  report("Speichere die Playlist …");
  await saveOfflinePlaylists([...saved, { ...playlist, offlinePartial: false }]);
  offlineCacheCoverage.set(String(playlist.id), { present: urls.length, total: urls.length, verified: true });
  offlineStates.set(String(playlist.id), "ready");
  return { reused, downloaded, removed, retained, unverified, failures };
}

async function updateOfflinePlaylists(playlistIds) {
  if (downloading) return;
  const status = $("sync-status");
  offlineUpdateRevision += 1;
  status.hidden = false;
  if (syncBusy || syncingOfflineOrders) {
    status.textContent = "Crate gleicht gerade Änderungen mit dem Mac ab. Tippe danach erneut auf den Download-Pfeil.";
    return;
  }
  downloading = true;
  status.textContent = "Bereite Offline-Downloads vor …";
  try {
    render();
    if (!navigator.onLine) throw new Error("Verbinde das iPhone mit dem Heim-WLAN.");
    if (offline || playlistIds.some(pendingPlaylistChange)) await load({ manualSync: true });
    const preferences = offlinePreferences();
    const ids = new Set(playlistIds);
    const playlists = state.playlists.filter((playlist) => ids.has(String(playlist.id)));
    if (!ids.size) {
      status.textContent = "Wähle eine Playlist über ihren Download-Pfeil aus.";
      return;
    }
    const jobs = playlists.map((playlist) => {
        if (!pendingPlaylistChange(playlist.id)) return playlist;
        return offlineCatalog.find((item) => item.id === playlist.id);
      })
      .filter(Boolean)
      .map((playlist) => ({ playlist, urls: playlistAudioUrls(playlist) }))
      .filter(({ urls }) => urls.length);
    if (!jobs.length) {
      status.textContent = "Keine Audiodateien zum Laden verfügbar. Tippe auf ↻, um die Playlist-Daten vom Mac zu aktualisieren.";
      return;
    }
    status.textContent = "Warte auf den Offline-Dienst …";
    await withOfflineStorageDeadline(navigator.serviceWorker.ready, 8000);
    if (!navigator.serviceWorker.controller) throw new Error("Öffne Crate im Heim-WLAN erneut.");
    status.textContent = "Öffne den Offline-Dateispeicher …";
    if (navigator.storage?.getDirectory) await cleanOfflineWaveFiles();
    let directory = await withOfflineStorageDeadline(openOPFSAudio(true));
    localStorage.setItem(opfsPilotKey, "1");
    for (const { playlist, urls } of jobs) preferences[playlist.id] = urls;
    saveOfflinePreferences(preferences);
    const removedPlaylists = JSON.parse(localStorage.getItem(pilotKey + ":removed") || "[]");
    localStorage.setItem(pilotKey + ":removed", JSON.stringify(removedPlaylists.filter((id) => !ids.has(String(id)))));

    let inventory;
    const readLegacyInventory = async () => {
      if (!inventory) {
        status.textContent = "Prüfe bisherige Downloads …";
        const cache = localStorage.getItem(legacyAudioResetKey) ? null
          : await withOfflineStorageDeadline(globalThis.caches?.open("crate-offline-audio-v1")).catch(() => null);
        const urls = jobs.flatMap((job) => job.urls);
        inventory = await inspectAudioCache(cache, urls, true, false);
        inventory.cache = cache;
      }
      return inventory;
    };
    let ready = 0;
    let reused = 0;
    let downloaded = 0;
    let removed = 0;
    let retained = 0;
    let unverified = 0;
    const errors = new Map();
    for (const [index, { playlist, urls }] of jobs.entries()) {
      let step = "Vorbereitung";
      try {
        const report = (message) => {
          step = message;
          status.textContent = `${index + 1}/${jobs.length} · ${playlist.name} · ${message}`;
        };
        let result;
        try {
          result = await storeOPFSPlaylist(playlist, urls, directory, readLegacyInventory, report);
        } catch (error) {
          if (!/connection is lost/i.test(error.message)) throw error;
          report("Öffne den Offline-Dateispeicher erneut …");
          directory = await withOfflineStorageDeadline(openOPFSAudio(true));
          inventory = undefined;
          result = await storeOPFSPlaylist(playlist, urls, directory, readLegacyInventory, report);
        }
        if (!result.unverified && !result.failures.length) ready += 1;
        if (result.failures.length) {
          const first = result.failures[0];
          errors.set(`${result.failures.length} Dateien konnten nicht gespeichert werden. Erste betroffene Datei: ${first.index}/${urls.length}. ${first.message}`, 1);
        }
        unverified += result.unverified;
        reused += result.reused;
        downloaded += result.downloaded;
        removed += result.removed;
        retained += result.retained;
        render();
      } catch (error) {
        const message = `${playlist.name}, ${step} ${offlineStorageMessage(error)}`;
        errors.set(message, (errors.get(message) ?? 0) + 1);
        if (error.name === "QuotaExceededError" || /connection is lost/i.test(error.message)) break;
      }
    }
    status.textContent = (ready ? `${jobs[0].playlist.name} ist offline verfügbar.` : "Download unvollständig.")
      + (downloaded ? ` ${downloaded} Audiodateien neu geladen.` : "")
      + (reused || removed ? ` ${reused} Dateien übernommen, ${removed} alte Cache-Kopien gelöscht.` : "")
      + (playlistIds.some(pendingPlaylistChange) ? " Playlist-Änderungen warten noch auf den Mac-Abgleich." : "")
      + (unverified ? ` ${unverified} Dateieinträge konnten im alten Speicher noch nicht geprüft werden.` : "")
      + (retained ? ` ${retained} Cache-Kopien blieben zur Sicherheit erhalten.` : "")
      + (jobs.length < ids.size ? " Einige Playlists sind leer, fehlen oder warten auf den Abgleich." : "")
      + (errors.size ? " " + [...errors].map(([message, count]) => `(${count} Playlists) ${message}`).join(" ") : "");
    void navigator.storage?.persist?.().catch(() => {});
  } catch (error) {
    status.textContent = offlineStorageMessage(error);
  } finally {
    downloading = false;
    render();
  }
}

function offlineStorageMessage(error) {
  if (/connection is lost/i.test(error.message)) {
    return "Der Zugriff auf den Offline-Speicher wurde unterbrochen. Der Lauf kann fortgesetzt werden.";
  }
  return error.name === "QuotaExceededError"
    ? "Der Offline-Speicher von Crate ist voll."
    : error.message;
}

function versionKey(track) {
  return `crate:instrumental:${track.playlistId ?? "library"}:${track.id}`;
}

function instrumentalSelected(track) {
  return track.has_instrumental && localStorage.getItem(versionKey(track)) === "1";
}

function trackAudioUrl(track) {
  if (!instrumentalSelected(track)) return track.audio_url;
  const url = new URL(track.audio_url, location.href);
  url.searchParams.set("version", "instrumental");
  return url.href;
}
function trackCard(track, compact = false, queue = null) {
  const div = document.createElement("div");
  div.className = "track";
  div.dataset.trackId = String(track.id);
  div.dataset.playlistContext = String(track.playlistId ?? "library");
  div.innerHTML = `<div><div class="track-title"></div>${compact ? "" : '<div class="meta"></div>'}</div><div><button class="star" aria-label="Favorit">☆</button><button class="play">▶</button></div>`;
  const title = div.querySelector(".track-title");
  const titleText = document.createElement("span");
  titleText.textContent = trackTitle(track);
  if (compact) titleText.className = "playlist-track-title";
  title.appendChild(titleText);
  const comment = document.createElement("button");
  comment.className = "comment" + (track.notes?.trim() ? " active" : "");
  comment.type = "button";
  comment.title = "Titel und Notiz bearbeiten";
  comment.setAttribute("aria-label", comment.title);
  comment.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 20 1-5L16 4a2 2 0 0 1 3 0l1 1a2 2 0 0 1 0 3L9 19l-5 1ZM14 6l4 4"/></svg>';
  comment.onclick = () => openComment(track, queue);
  title.appendChild(comment);
  if (!compact) {
    div.querySelector(".meta").textContent = [track.bpm && `${track.bpm} BPM`, track.key, track.genre].filter(Boolean).join(" · ") || "—";
  }
  const star = div.querySelector(".star"); star.textContent = track.favorite ? "★" : "☆"; star.classList.toggle("active", !!track.favorite); star.onclick = () => favorite(track);
  const playButton = div.querySelector(".play");
  playButton.onclick = () => {
    if (state.currentTrack?.id === track.id && state.currentTrack.playlistId === track.playlistId) {
      togglePlayback();
    } else {
      play(track, queue);
    }
    updatePlayer();
  };
  return div;
}
function openComment(track, queue) {
  if (offline || !navigator.onLine) {
    const original = new URL(track.audio_url, location.href);
    const beat = new URL(original);
    beat.searchParams.set("version", "instrumental");
    if (original.href !== beat.href && offlineAudioEntries.has(offlineAudioKey(beat))) {
      track.has_instrumental = true;
    }
  }
  commentTrack = track;
  state.queue = queue ?? [track];
  state.queueIndex = state.queue.indexOf(track);
  if (!state.currentTrack || state.currentTrack.id !== track.id || state.currentTrack.playlistId !== track.playlistId) {
    void play(track, state.queue, { autoplay: false });
  }
  $("comment-name").value = trackTitle(track);
  $("comment-beat").disabled = !track.has_instrumental;
  $("comment-beat").title = track.has_instrumental ? "" : "Keine separate Beat-Version vorhanden";
  $("comment-mp3").textContent = track.instrumental_piece ? "Beat (Original)" : "MP3";
  $("comment-beat").hidden = Boolean(track.instrumental_piece && !track.has_instrumental);
  updateCommentVersionButtons();
  $("comment-text").value = track.notes || "";
  $("comment-modal").classList.remove("hidden");
  positionCommentDialog();
  updatePlayer();
  $("comment-text").focus();
}

function positionCommentDialog() {
  if (!commentTrack) return;
  const viewport = window.visualViewport;
  const dialog = $("comment-modal");
  dialog.style.setProperty("--comment-viewport-top", `${viewport?.pageTop ?? window.scrollY}px`);
  dialog.style.setProperty("--comment-viewport-height", `${viewport?.height ?? window.innerHeight}px`);
}

window.visualViewport?.addEventListener("resize", positionCommentDialog);
window.visualViewport?.addEventListener("scroll", positionCommentDialog);
window.addEventListener("resize", positionCommentDialog);
window.addEventListener("scroll", positionCommentDialog, { passive: true });

function closeComment() { commentTrack = null; $("comment-modal").classList.add("hidden"); }
async function saveComment() {
  const track = commentTrack;
  const save = $("comment-save");
  if (!track || save.disabled) return;
  const name = $("comment-name").value.trim();
  if (!name) {
    $("comment-name").focus();
    return;
  }
  const notes = $("comment-text").value;
  save.disabled = true;
  $("comment-cancel").disabled = true;
  try {
    const rename = name !== trackTitle(track);
    const notesChanged = notes !== (track.notes || "");
    if (notesChanged) {
      try {
        if (offline || !navigator.onLine) throw new TypeError("Offline");
        await request("/api/notes/" + track.id, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ notes }),
          signal: AbortSignal.timeout(2500),
        });
      } catch (error) {
        if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
        const pending = JSON.parse(localStorage.getItem(notesKey) || "{}");
        pending[track.id] = { base: pending[track.id]?.base ?? (track.notes || ""), notes };
        localStorage.setItem(notesKey, JSON.stringify(pending));
      }
      for (const song of [track, ...state.tracks, ...state.playlists.flatMap((playlist) => playlist.tracks)]) {
        if (song.id === track.id) song.notes = notes;
      }
    }
    if (rename) {
      try {
        if (offline || !navigator.onLine) throw new TypeError("Offline");
        await renameCommentTrack(track, name);
      } catch (error) {
        if (!(error instanceof TypeError) && error.name !== "TimeoutError") throw error;
        const names = JSON.parse(localStorage.getItem(namesKey) || "{}");
        names[track.id] = { base: names[track.id]?.base ?? trackTitle(track), name };
        localStorage.setItem(namesKey, JSON.stringify(names));
        for (const song of [track, state.currentTrack, ...state.tracks, ...state.playlists.flatMap((item) => item.tracks)]) {
          if (song?.id === track.id) song.pendingTitle = name;
        }
        if (state.currentTrack?.id === track.id) $("now-playing").textContent = name;
      }
    }
    closeComment();
    render();
  } finally {
    save.disabled = false;
    $("comment-cancel").disabled = false;
  }
}
function enableTabSorting(tabs, key, previousOrder) {
  let tab, startX, startY, x, timer, frame, active, suppressClick;
  let original;
  function update() {
    if (!tabs.isConnected) { end(false); return; }
    const bounds = tabs.getBoundingClientRect();
    if (x < bounds.left + 26) tabs.scrollLeft -= 5;
    if (x > bounds.right - 26) tabs.scrollLeft += 5;
    const before = [...tabs.children].find(other => {
      const rect = other.getBoundingClientRect();
      return other !== tab && x < rect.left + rect.width / 2;
    });
    if (tab.nextElementSibling !== (before ?? null)) tabs.insertBefore(tab, before ?? null);
    frame = requestAnimationFrame(update);
  }
  function end(commit) {
    clearTimeout(timer);
    cancelAnimationFrame(frame);
    if (active) {
      tab.classList.remove("sorting-tab");
      if (commit) {
        const ids = [...tabs.children].map(item => item.dataset.playlistId);
        // Keep the positions of playlists hidden in offline mode.
        const visible = new Set(ids);
        const merged = previousOrder.map(id => visible.has(id) ? ids.shift() : id);
        localStorage.setItem(key, JSON.stringify([...merged, ...ids]));
      } else tabs.append(...original);
      suppressClick = true;
    }
    active = false;
    tab = null;
  }
  function start(target, clientX, clientY) {
    if (tab) end(false);
    tab = target.closest("button");
    if (!tab) return;
    suppressClick = false;
    original = [...tabs.children];
    startX = x = clientX;
    startY = clientY;
    timer = setTimeout(() => {
      if (!tabs.isConnected) return;
      active = true;
      tab.classList.add("sorting-tab");
      frame = requestAnimationFrame(update);
    }, 350);
  }
  function move(event, point) {
    if (!tab) return;
    x = point.clientX;
    if (active) event.preventDefault();
    else if (Math.hypot(x - startX, point.clientY - startY) > 8) end(false);
  }
  tabs.addEventListener("touchstart", e => {
    if (e.touches.length === 1) start(e.target, e.touches[0].clientX, e.touches[0].clientY);
    else end(false);
  }, { passive: true });
  tabs.addEventListener("touchmove", e => move(e, e.touches[0]), { passive: false });
  tabs.addEventListener("touchend", () => end(true));
  tabs.addEventListener("touchcancel", () => end(false));
  tabs.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" && e.button === 0) {
      start(e.target, e.clientX, e.clientY);
      if (tab) tab.setPointerCapture(e.pointerId);
    }
  });
  tabs.addEventListener("pointermove", e => { if (e.pointerType === "mouse") move(e, e); });
  tabs.addEventListener("pointerup", e => { if (e.pointerType === "mouse") end(true); });
  tabs.addEventListener("click", e => {
    if (suppressClick) { e.stopPropagation(); suppressClick = false; }
  }, true);
}

function render() {
  updateSyncButton();
  const tracks = state.tracks.filter((track) => trackTitle(track).toLowerCase().includes(state.filter.toLowerCase()));
  const target = $("tracks"); target.replaceChildren(...tracks.map((track) => trackCard(track, false, tracks)));
  const container = $("playlists");
  const scrollLeft = container.querySelector(".playlist-tabs")?.scrollLeft ?? 0;
  const selected = state.playlists.find((playlist) => playlist.id === selectedPlaylistId)
    ?? playlistHistory.map((id) => state.playlists.find((playlist) => playlist.id === id)).find(Boolean)
    ?? state.playlists[0];
  if (selected) {
    if (selectedPlaylistId !== selected.id) selectPlaylist(selected.id);
    const tabs = document.createElement("div");
    tabs.className = "playlist-tabs";
    const tabOrderKey = pilotKey + ":tab-order";
    let savedOrder = [];
    try {
      const saved = JSON.parse(localStorage.getItem(tabOrderKey));
      if (Array.isArray(saved)) savedOrder = saved;
    } catch {}
    const rank = new Map(savedOrder.map((id, index) => [id, index]));
    const ordered = [...state.playlists].sort((a, b) =>
      (rank.get(String(a.id)) ?? Infinity) - (rank.get(String(b.id)) ?? Infinity));
    for (const playlist of ordered) {
      const tab = document.createElement("button");
      tab.textContent = playlist.name;
      tab.dataset.playlistId = playlist.id;
      tab.setAttribute("aria-pressed", String(playlist.id === selected.id));
      tab.onclick = () => {
        selectPlaylist(playlist.id);
        render();
        revealCurrentTrack();
      };
      tabs.appendChild(tab);
    }
    enableTabSorting(tabs, tabOrderKey, savedOrder);
    preparePlaylistAudio(selected.tracks);
    container.replaceChildren(tabs, renderPlaylist(selected));
    tabs.scrollLeft = scrollLeft;
    const activeTab = tabs.querySelector('[aria-pressed="true"]');
    const activeBounds = activeTab.getBoundingClientRect();
    const tabBounds = tabs.getBoundingClientRect();
    if (activeBounds.left < tabBounds.left) tabs.scrollLeft += activeBounds.left - tabBounds.left;
    if (activeBounds.right > tabBounds.right) tabs.scrollLeft += activeBounds.right - tabBounds.right;
  } else {
    container.replaceChildren();
  }
  refreshPlayingIndicators();
}
let playlistHistory = [];
try {
  const saved = JSON.parse(localStorage.getItem("crate:playlist-history"));
  if (Array.isArray(saved)) playlistHistory = saved.filter(Number.isInteger);
} catch {
  // Recover from invalid stored history.
}
const previousSelection = Number(localStorage.getItem("crate:last-playlist"));
if (!playlistHistory.length && previousSelection) playlistHistory.push(previousSelection);
let selectedPlaylistId = null;
let savingPlaylistOrder = false;

function selectPlaylist(id) {
  selectedPlaylistId = id;
  if (playlistHistory[0] === id) return;
  playlistHistory = [id, ...playlistHistory.filter((previous) => previous !== id)];
  localStorage.setItem("crate:playlist-history", JSON.stringify(playlistHistory));
}

function renderPlaylist(playlist) {
  const box = document.createElement("div");
  box.className = "playlist";
  box.dataset.playlistBody = playlist.id;
  const title = document.createElement("h3");
  title.textContent = playlist.name;
  const heading = document.createElement("div");
  heading.className = "playlist-heading";
  heading.appendChild(title);
  box.appendChild(heading);
  const tracks = playlist.tracks;
  if (offline && playlist.offlinePartial && !tracks.length) {
    const message = document.createElement("p");
    message.textContent = "Für diese Playlist sind keine Songs offline verfügbar.";
    box.appendChild(message);
  }
  const operations = readPlaylistOperations();
  const pendingHere = operations.some((operation) =>
    [operation.source, operation.target].includes(playlist.id));
  const first = operations[0];
  const conflictHere = playlistConflict && [first?.source, first?.target].includes(playlist.id);
  if (pendingHere) {
    const status = document.createElement("p");
    status.textContent = conflictHere
      ? playlistConflict + " Die Offline-Änderungen bleiben gespeichert."
      : "Offline-Änderungen warten auf Abgleich.";
    box.appendChild(status);
    if (conflictHere && !offline) {
      if (!first.relative) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.textContent = first.order ? "iPhone-Reihenfolge übernehmen" : "iPhone-Verschiebung übernehmen";
        retry.disabled = syncBusy;
        retry.onclick = async () => {
          if (syncBusy || syncingOfflineOrders) return;
          const prompt = first.order
            ? "Die Reihenfolge der betroffenen Songs vom iPhone übernehmen? Neue Songs vom Mac bleiben erhalten."
            : "Die gespeicherte Verschiebung auf die aktuelle Playlist anwenden?";
          if (!confirm(prompt)) return;
          retry.disabled = true;
          const message = $("sync-status");
          const resolution = JSON.stringify(first);
          message.hidden = false;
          message.textContent = "Verbinde mit dem Mac …";
          try {
            await load({ manualSync: true, resolvePlaylistConflict: resolution });
            message.textContent = JSON.stringify(readPlaylistOperations()[0]) === resolution
              ? (playlistConflict || "Der Abgleich ist noch ausstehend.") + " Die Änderung bleibt gespeichert."
              : "iPhone-Änderung übernommen.";
          } catch (error) {
            message.textContent = error.message;
          } finally {
            render();
          }
        };
        box.appendChild(retry);
      }
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Blockierte Änderung überspringen";
      cancel.disabled = syncBusy;
      cancel.onclick = async () => {
        if (syncingOfflineOrders || !confirm("Nur diese blockierte Änderung überspringen?")) return;
        savePlaylistOperations(readPlaylistOperations().slice(1));
        playlistConflict = "";
        await load().catch((error) => alert(error.message));
      };
      box.appendChild(cancel);
    }
  }
  if (tracks.length || !offline) {
    const pilot = document.createElement("button");
    pilot.type = "button";
    pilot.className = "offline-pilot";
    const downloadState = offlineStates.get(String(playlist.id))
      ?? (Object.hasOwn(offlinePreferences(), playlist.id) ? "pending" : undefined);
    const coverage = offlineCacheCoverage.get(String(playlist.id));
    pilot.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v9m-4-4 4 4 4-4"/></svg>';
    setDownloadButton(pilot, downloadState);
    const progress = document.createElement("span");
    progress.className = "offline-progress";
    progress.setAttribute("role", "status");
    progress.hidden = !coverage || downloadState === "ready";
    if (coverage?.verified === false) {
      const snapshot = savedOfflinePlaylists().find((item) => item.id === playlist.id);
      const listed = snapshot?.tracks.length ?? 0;
      progress.textContent = listed
        ? `${listed} Titel offline gelistet · Speicherprüfung unvollständig`
        : "Speicherprüfung unvollständig";
    } else if (coverage) {
      progress.textContent = `${coverage.present}/${coverage.total} Dateien vorhanden`;
    }
    pilot.disabled = downloading || syncBusy;
    pilot.onclick = () => void updateOfflinePlaylists([String(playlist.id)]);
    heading.append(progress, pilot);
  }
  const available = new Map(tracks.map((track) => [track.album_track_id, track]));
  const rows = playlist.offlineEntries ?? tracks;
  rows.forEach((entry) => {
    const track = available.get(entry.album_track_id);
    if (!track) {
      const row = document.createElement("div");
      row.className = "track";
      row.dataset.entryId = entry.album_track_id;
      row.style.opacity = "0.55";
      row.textContent = trackTitle(entry);
      row.setAttribute("aria-label", trackTitle(entry) + " · Offline nicht verfügbar");
      box.appendChild(row);
      return;
    }
    const row = trackCard(track, true, tracks);
    row.dataset.entryId = track.album_track_id;
    const title = row.querySelector(".playlist-track-title");
    title.addEventListener("pointerdown", (event) => {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      const pointerId = event.pointerId;
      const timer = setTimeout(() => {
        stop();
        if (title.isConnected) dragPlaylistTrack(event, playlist, track, row);
      }, 450);
      function stop() {
        clearTimeout(timer);
        for (const type of ["pointermove", "pointerup", "pointercancel"]) {
          window.removeEventListener(type, cancel);
        }
      }
      function cancel(next) {
        if (next.pointerId !== pointerId) return;
        if (next.type !== "pointermove" || Math.hypot(next.clientX - event.clientX, next.clientY - event.clientY) > 8) stop();
      }
      for (const type of ["pointermove", "pointerup", "pointercancel"]) {
        window.addEventListener(type, cancel);
      }
    });
    title.addEventListener("contextmenu", (event) => event.preventDefault());
    const grip = document.createElement("span");
    grip.className = "playlist-grip";
    grip.textContent = "⠿";
    grip.setAttribute("aria-hidden", "true");
    grip.addEventListener("pointerdown", (event) => dragPlaylistTrack(event, playlist, track, row));
    row.prepend(row.querySelector(".play"));
    row.appendChild(grip);
    box.appendChild(row);
  });
  return box;
}

function sendTrackName(id, name) {
  return request("/api/track-name/" + id, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(2500),
  });
}

async function renameCommentTrack(track, name) {
  await sendTrackName(track.id, name);
  const names = JSON.parse(localStorage.getItem(namesKey) || "{}");
  delete names[track.id];
  localStorage.setItem(namesKey, JSON.stringify(names));
  delete track.pendingTitle;
  if (state.currentTrack?.id === track.id) delete state.currentTrack.pendingTitle;
  const queuePlaylist = state.playlists.find((playlist) => playlist.tracks === state.queue);
  await load();
  if (queuePlaylist) {
    state.queue = state.playlists.find((playlist) => playlist.id === queuePlaylist.id)?.tracks ?? [];
    state.queueIndex = state.queue.findIndex((item) => item.id === state.currentTrack?.id);
  }
  if (state.currentTrack?.id === track.id) {
    const renamed = state.tracks.find((item) => item.id === track.id);
    if (renamed) state.currentTrack.display_name = renamed.display_name;
    $("now-playing").textContent = trackTitle(state.currentTrack);
  }
  const renamed = state.tracks.find((item) => item.id === track.id);
  if (renamed) track.display_name = renamed.display_name;
}

function dragPlaylistTrack(event, playlist, track, row) {
  if (event.button !== 0 || !event.isPrimary || savingPlaylistOrder || syncingOfflineOrders) return;
  event.preventDefault();
  const capture = $("playlists");
  capture.setPointerCapture(event.pointerId);
  document.body.classList.add("playlist-dragging");
  window.getSelection()?.removeAllRanges();
  const label = document.createElement("div");
  label.className = "playlist-drag-label";
  label.textContent = trackTitle(track);
  document.body.appendChild(label);
  let x = event.clientX;
  let y = event.clientY;
  let frame;
  let destination;
  let placement;
  let hoveredTab;
  let hoverStarted;
  const initialScroll = window.scrollY;

  function update(allowPreview = true) {
    destination?.classList.remove("drop-target", "drop-before", "drop-after");
    const element = document.elementFromPoint(x, y);
    destination = element?.closest("[data-playlist-id], [data-entry-id], [data-playlist-body]");
    const tabId = Number(destination?.dataset.playlistId);
    if (tabId && tabId !== selectedPlaylistId) {
      if (hoveredTab !== tabId) {
        hoveredTab = tabId;
        hoverStarted = performance.now();
      } else if (allowPreview && performance.now() - hoverStarted >= 180) {
        const preview = state.playlists.find((item) => item.id === tabId);
        if (!preview) return;
        selectedPlaylistId = tabId;
        const tabs = capture.querySelector(".playlist-tabs");
        capture.querySelector("[data-playlist-body]").replaceWith(renderPlaylist(preview));
        for (const tab of tabs.children) {
          tab.setAttribute("aria-pressed", String(Number(tab.dataset.playlistId) === tabId));
        }
        refreshPlayingIndicators();
        update(false);
        return;
      }
    } else {
      hoveredTab = null;
    }
    if (destination === row || Number(destination?.dataset.playlistId) === playlist.id) destination = null;
    if (Number(destination?.dataset.playlistBody) === playlist.id) destination = null;
    if (destination?.dataset.playlistBody && destination.querySelector("[data-entry-id]")) destination = null;
    placement = null;
    if (destination?.dataset.entryId) {
      const bounds = destination.getBoundingClientRect();
      placement = y < bounds.top + bounds.height / 2 ? "before" : "after";
    }
    destination?.classList.add(placement ? "drop-" + placement : "drop-target");
    label.style.left = `${Math.min(x + 10, innerWidth - label.offsetWidth - 4)}px`;
    label.style.top = `${Math.max(4, y - 44)}px`;
  }

  function scroll() {
    const tabs = $("playlists").querySelector(".playlist-tabs");
    const bounds = tabs?.getBoundingClientRect();
    const tabUnderPointer = document.elementFromPoint(x, y)?.closest("[data-playlist-id]");
    if (bounds && y >= bounds.top && y <= bounds.bottom) {
      if (!tabUnderPointer || Number(tabUnderPointer.dataset.playlistId) === selectedPlaylistId) {
        if (x < bounds.left + 18) tabs.scrollLeft -= 7;
        else if (x > bounds.right - 18) tabs.scrollLeft += 7;
      }
    } else if (bounds && y < bounds.bottom + 45) {
      window.scrollBy(0, -7);
    } else if (y > $("now-playing").getBoundingClientRect().top - 55) {
      window.scrollBy(0, 7);
    }
    update();
    frame = requestAnimationFrame(scroll);
  }

  function move(pointer) {
    x = pointer.clientX;
    y = pointer.clientY;
  }

  function finish(pointer) {
    cancelAnimationFrame(frame);
    if (pointer.type === "pointerup") {
      move(pointer);
      update(false);
    }
    destination?.classList.remove("drop-target", "drop-before", "drop-after");
    label.remove();
    document.body.classList.remove("playlist-dragging");
    capture.removeEventListener("pointermove", move);
    capture.removeEventListener("pointerup", finish);
    capture.removeEventListener("lostpointercapture", finish);
    if (pointer.type !== "pointerup" || !destination) {
      selectedPlaylistId = playlist.id;
      render();
      window.scrollTo(0, initialScroll);
      return;
    }
    if (placement) {
      const targetPlaylist = state.playlists.find((item) => item.id === selectedPlaylistId);
      const target = (targetPlaylist?.offlineEntries ?? targetPlaylist?.tracks)?.find((item) => item.album_track_id === Number(destination.dataset.entryId));
      if (target?.album_track_id !== track.album_track_id && target) {
        void movePlaylistTrack(playlist, track, target, placement,
          targetPlaylist.id === playlist.id ? null : targetPlaylist.id);
      }
    } else {
      void movePlaylistTrack(playlist, track, null, null,
        Number(destination.dataset.playlistId ?? destination.dataset.playlistBody));
    }
  }

  capture.addEventListener("pointermove", move);
  capture.addEventListener("pointerup", finish);
  capture.addEventListener("lostpointercapture", finish);
  scroll();
}

async function movePlaylistTrack(playlist, track, target, placement = "swap", targetPlaylistId = null) {
  if (savingPlaylistOrder || syncingOfflineOrders) return;
  savingPlaylistOrder = true;
  render();
  try {
    const moving = targetPlaylistId !== null;
    if (offline || readPlaylistOperations().length) {
      await queuePlaylistOperation(playlist, track, target, placement, targetPlaylistId);
      return;
    }
    const { order } = await request(moving ? "/api/playlist-move/" + targetPlaylistId : "/api/playlist-order/" + playlist.id, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(moving ? {
        entry: track.album_track_id,
        position: target ? target.position + (placement === "after" ? 1 : 0) : null,
      } : {
        first: track.album_track_id, second: target.album_track_id, placement,
      }),
    });
    if (moving) {
      const queuePlaylist = state.playlists.find((item) => item.tracks === state.queue);
      selectPlaylist(targetPlaylistId);
      await load();
      if (queuePlaylist) {
        const updated = state.playlists.find((item) => item.id === queuePlaylist.id);
        const destination = state.playlists.find((item) => item.id === targetPlaylistId);
        state.queue = updated?.tracks.some((item) => item.id === state.currentTrack?.id)
          ? updated.tracks : destination?.tracks ?? [];
        state.queueIndex = state.queue.findIndex((item) => item.id === state.currentTrack?.id);
      }
      window.scrollTo(0, 0);
      return;
    }
    playlist.fullOrder = order;
    playlist.tracks.splice(0, playlist.tracks.length, ...orderedTracks(playlist.tracks, order));
    if (state.queue === playlist.tracks) {
      state.queueIndex = state.queue.findIndex((item) => item.id === state.currentTrack?.id);
    }
  } catch (error) {
    if (error instanceof TypeError) {
      try {
        await queuePlaylistOperation(playlist, track, target, placement, targetPlaylistId);
      } catch (offlineError) {
        alert(offlineError.message);
      }
      return;
    }
    alert(error.message);
  } finally {
    savingPlaylistOrder = false;
    render();
  }
}
document.querySelectorAll(".tab").forEach((tab) => tab.onclick = () => { document.querySelectorAll(".tab").forEach((item)=>item.classList.toggle("active",item===tab)); $("library-view").hidden=tab.dataset.view!=="library"; $("playlists-view").hidden=tab.dataset.view!=="playlists"; });
$("search").oninput = (event) => { state.filter = event.target.value; render(); };
$("dismiss-sync-status").onclick = () => {
  $("sync-status").hidden = true;
};
$("reload").onclick = async () => {
  if (downloading || syncBusy) return;
  const button = $("reload");
  const status = $("sync-status");
  syncBusy = true;
  syncConfirmed = false;
  button.disabled = true;
  button.setAttribute("aria-busy", "true");
  status.hidden = false;
  status.textContent = "Verbinde mit dem Mac …";
  try {
    await load({ manualSync: true });
    syncConfirmed = !syncPending();
    status.textContent = syncConfirmed ? "Playlist-Änderungen sind mit dem Mac abgeglichen."
      : playlistConflict ? playlistConflict + " Deine Änderungen bleiben gespeichert."
      : playlistSyncError ? playlistSyncError + " Deine Änderungen bleiben gespeichert."
      : "Einige Änderungen warten noch auf den Mac-Abgleich.";
  } catch (error) {
    status.textContent = error.message;
  } finally {
    syncBusy = false;
    button.disabled = false;
    button.removeAttribute("aria-busy");
    render();
  }
};
$("audio").onended = () => { stepPlayback(1); updatePlayer(); };
$("audio").onerror = () => {
  if (!$("audio").getAttribute("src") || startingAudio?.request === playbackRequest) return;
  if (retryFromCache) {
    retryFromCache();
    return;
  }
  showPlaybackError(new Error(playbackObjectUrl
    ? "Die gespeicherte Audiodatei konnte nicht gelesen werden."
    : "Audio konnte nicht geladen werden."));
};
$("audio").ontimeupdate = () => { rememberPlayback(); updatePlayer(); };
$("audio").onloadedmetadata = () => {
  const audio = $("audio");
  if (playbackPosition > 0 && Number.isFinite(audio.duration)) {
    audio.currentTime = Math.min(playbackPosition, audio.duration);
  }
  playbackPosition = 0;
  updatePlayer();
};
$("audio").onpause = () => { rememberPlayback(); updatePlayer(); };
$("audio").onplay = updatePlayer;
const mobileTop = document.querySelector(".mobile-top");
if (mobileTop && typeof ResizeObserver !== "undefined") {
  new ResizeObserver(() => {
    document.documentElement.style.setProperty("--mobile-top-height", `${mobileTop.offsetHeight}px`);
  }).observe(mobileTop);
}

let revealedPlayback = -1;
function revealCurrentTrack() {
  const id = state.currentTrack?.id;
  if (id == null) return;
  const playlist = $("playlists-view");
  const container = playlist.hidden ? $("tracks") : playlist;
  const row = [...container.querySelectorAll(".track[data-track-id]")]
    .find((item) => item.dataset.trackId === String(id));
  row?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

$("audio").onplaying = () => {
  retryFromCache = null;
  if (state.currentTrack) $("now-playing").textContent = trackTitle(state.currentTrack);
  rememberPlayback(true);
  if (revealedPlayback !== playbackRequest) {
    revealedPlayback = playbackRequest;
    revealCurrentTrack();
    preparePlaylistAudio(state.queue);
  }
  updatePlayer();
};
document.addEventListener("visibilitychange", () => {
  if (document.hidden) rememberPlayback();
});
$("play-pause").onclick = togglePlayback;
if (navigator.mediaSession) {
  const handlers = {
    play: () => { if ($("audio").paused) togglePlayback(); },
    pause: () => $("audio").pause(),
    previoustrack: () => stepPlayback(-1),
    seekbackward: () => {
      const audio = $("audio");
      audio.currentTime = Math.max(0, audio.currentTime - 15);
    },
    nexttrack: null,
    seekforward: null,
  };
  for (const [action, handler] of Object.entries(handlers)) {
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch (error) {
      if (handler) console.warn(error);
    }
  }
}
$("prev").onclick = () => stepPlayback(-1);
$("next").onclick = () => stepPlayback(1);
$("shuffle").onclick = () => {
  shuffleEnabled = !shuffleEnabled;
  shuffleSource = null;
  if (shuffleEnabled) playbackOrder();
  updatePlayer();
};
$("repeat").onclick = () => setRepeatMode({ off: "all", all: "one", one: "off" }[repeatMode]);
$("seek").oninput = (event) => { $("audio").currentTime = Number(event.target.value); };
$("comment-cancel").onclick = closeComment;
$("comment-save").onclick = () => saveComment().catch((error) => alert(error.message));
$("comment-modal").onclick = (event) => { if (event.target === $("comment-modal")) closeComment(); };
$("comment-play").onclick = togglePlayback;
function updateCommentVersionButtons() {
  const beat = Boolean(commentTrack && instrumentalSelected(commentTrack));
  $("comment-mp3").setAttribute("aria-pressed", String(!beat));
  $("comment-beat").setAttribute("aria-pressed", String(beat));
}

function chooseCommentVersion(beat) {
  if (!commentTrack?.has_instrumental || Boolean(instrumentalSelected(commentTrack)) === beat) return;
  if (beat) localStorage.setItem(versionKey(commentTrack), "1");
  else localStorage.removeItem(versionKey(commentTrack));
  updateCommentVersionButtons();

  const audio = $("audio");
  const sameTrack = state.currentTrack?.id === commentTrack.id;
  play(commentTrack, state.queue, {
    resumeAt: sameTrack ? audio.currentTime : 0,
    autoplay: sameTrack && !audio.paused,
  });
}
$("comment-mp3").onclick = () => chooseCommentVersion(false);
$("comment-beat").onclick = () => chooseCommentVersion(true);
$("comment-seek").oninput = (event) => {
  $("audio").currentTime = Number(event.target.value);
  updatePlayer();
};
$("comment-loop").onclick = () => {
  setRepeatMode(repeatMode === "one" ? "off" : "one");
};
const displayButton = $("keep-display-awake");
let wantAwake = false;
let screenLock;
async function keepDisplayAwake() {
  if (!wantAwake || document.hidden || (screenLock && !screenLock.released)) return;
  try {
    const lock = await navigator.wakeLock.request("screen");
    if (!wantAwake) {
      await lock.release();
      return;
    }
    screenLock = lock;
    displayButton.setAttribute("aria-pressed", "true");
    lock.addEventListener("release", () => {
      if (screenLock === lock) displayButton.setAttribute("aria-pressed", "false");
    });
  } catch {
    wantAwake = false;
    displayButton.setAttribute("aria-pressed", "false");
    $("sync-status").hidden = false;
    $("sync-status").textContent = "Das Display konnte nicht wach gehalten werden.";
  }
}
displayButton.onclick = async () => {
  wantAwake = !wantAwake;
  if (wantAwake) await keepDisplayAwake();
  else if (screenLock && !screenLock.released) await screenLock.release();
};
document.addEventListener("visibilitychange", () => void keepDisplayAwake());

async function start() {
  if (localStorage.getItem(opfsPilotKey) && navigator.storage?.getDirectory) {
    try {
      await cleanOfflineWaveFiles();
    } catch (error) {
      console.warn("WAV-Downloads konnten nicht entfernt werden", error);
    }
  }
  const startupSnapshot = navigator.onLine
    ? request("/api/snapshot", { signal: AbortSignal.timeout(15000) })
      .then((data) => ({ data }), (error) => ({ error }))
    : null;
  try {
    offlineCatalog = JSON.parse(localStorage.getItem(pilotKey + ":catalog")) ?? offlineCatalog;
  } catch (error) {
    console.warn(error);
  }
  let storageTimer;
  try {
    await Promise.race([
      restoreOfflineMetadata(),
      new Promise((resolve) => { storageTimer = setTimeout(resolve, 2000); }),
    ]);
  } catch (error) {
    console.warn(error);
  } finally {
    clearTimeout(storageTimer);
  }
  const hasLocalView = savedOfflinePlaylists().length || offlineCatalog.length;
  if (hasLocalView) {
    await load({ preferLocal: true });
    if (!navigator.onLine && offlineCatalog.length) {
      await recoverOfflinePlaylists(offlineCatalog).catch(console.warn);
      if (offline && !syncBusy) await load({ preferLocal: true });
    }
  }
  if (navigator.onLine && !syncBusy) await load({ startupSnapshot });
  else if (!hasLocalView && !syncBusy) {
    $("playlists").textContent = "Crate braucht einmal die Playlist-Liste vom Mac.";
  }
}

function canRefreshPlaylist(albumId) {
  return navigator.onLine && !offline && !document.hidden && !$("playlists-view").hidden
    && selectedPlaylistId === albumId && !$("reload").disabled && !commentTrack
    && !downloading && !savingPlaylistOrder && !syncingOfflineOrders
    && !document.body.classList.contains("playlist-dragging")
    && !readPlaylistOperations().length;
}

let checkingPlaylist = false;
async function refreshOpenPlaylist() {
  const id = selectedPlaylistId;
  if (!id || checkingPlaylist || !canRefreshPlaylist(id)) return;
  checkingPlaylist = true;
  try {
    const playlist = state.playlists.find((item) => item.id === id);
    if (!playlist) return;
    const { order } = await request("/api/playlist-state/" + id, { signal: AbortSignal.timeout(3000) });
    const current = playlist.fullOrder ?? playlist.tracks.map((track) => track.album_track_id);
    if (Array.isArray(order) && (order.length !== current.length || order.some((entry, index) => entry !== current[index]))) {
      if (canRefreshPlaylist(id)) await load({ backgroundAlbum: id });
    }
  } catch {
    // Keep the current view if the Mac is briefly unreachable.
  } finally {
    checkingPlaylist = false;
  }
}

window.setInterval(refreshOpenPlaylist, 5000);

window.addEventListener("online", () => {
  if ((offline || !state.playlists.length || readPlaylistOperations().length) && !syncBusy && !downloading) void load().catch(console.warn);
});

if (navigator.onLine && navigator.serviceWorker) {
  void navigator.serviceWorker.register("/offline-worker.js").catch(console.warn);
}

start().catch((error) => {
  if (state.playlists.length) {
    console.warn("Crate konnte den Mac nicht aktualisieren", error);
    return;
  }
  $("playlists").textContent = error.message;
  $("tracks").textContent = error.message;
});
