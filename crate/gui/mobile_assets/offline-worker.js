const shellCache = "crate-shell-v98";
const audioCache = "crate-offline-audio-v1";

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const response = await fetch("/", { cache: "reload" });
    if (!response.ok) throw new Error("Crate konnte nicht geladen werden.");
    const html = await response.clone().text();
    const assets = [...html.matchAll(/(?:src|href)="((?:app\.(?:css|js)\?v=\d+)|logo\.png)"/g)]
      .map((match) => "/" + match[1]);
    const cache = await caches.open(shellCache);
    await cache.addAll([...new Set(assets)].map((url) => new Request(url, { cache: "reload" })));
    await cache.put("/", response);
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/audio/")) {
    if (url.searchParams.has("download") || url.searchParams.has("stream")) return;
    event.respondWith(offlineAudio(request));
  } else if (request.mode === "navigate" || /^\/(?:app\.(?:js|css)|logo\.png)$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(shellCache);
      const saved = await cache.match(request.mode === "navigate" ? "/" : request);
      return saved ?? fetch(request);
    })());
  }
});

async function offlineAudio(request) {
  const cache = await caches.open(audioCache);
  const range = request.headers.get("Range");
  const url = new URL(request.url);
  const localOnly = url.searchParams.has("offline");
  url.searchParams.delete("offline");
  let saved = await cache.match(url.href);
  if (!saved) {
    const candidates = await cache.keys();
    const compatible = candidates.find(({ url: value }) => {
      const candidate = new URL(value);
      return candidate.pathname === url.pathname
        && candidate.searchParams.get("token") === url.searchParams.get("token")
        && (candidate.searchParams.get("version") === "instrumental")
          === (url.searchParams.get("version") === "instrumental");
    });
    if (compatible) saved = await cache.match(compatible);
  }
  if (!saved) return localOnly ? new Response(null, { status: 404 }) : fetch(request);
  if (!range) return saved;
  const blob = await saved.blob();
  const match = /^bytes=(\d*)-(\d*)$/.exec(range);
  const start = match?.[1] ? Number(match[1]) : Math.max(0, blob.size - Number(match?.[2]));
  const end = match?.[1] && match[2] ? Math.min(Number(match[2]), blob.size - 1) : blob.size - 1;
  if (!match || (!match[1] && !match[2]) || start > end) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${blob.size}` } });
  }
  return new Response(blob.slice(start, end + 1), {
    status: 206,
    headers: {
      "Content-Type": blob.type || "audio/mpeg",
      "Content-Length": String(end - start + 1),
      "Content-Range": `bytes ${start}-${end}/${blob.size}`,
      "Accept-Ranges": "bytes",
    },
  });
}
