// Included in the production service worker and used standalone in dev.
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (!url.href.startsWith(self.registration.scope + '__play/')) return;
  event.stopImmediatePropagation();
  event.respondWith(playback(event, url));
});

async function playback(event, url) {
  const client = await self.clients.get(event.clientId);
  if (!client) return Response.error();
  const size = Number(url.searchParams.get('size'));
  const range = event.request.headers.get('range');
  const match = range?.match(/^bytes=(\d*)-(\d*)$/i);
  let start = 0, end = size - 1;
  if (match) {
    start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    if (match[1] && match[2]) end = Math.min(end, Number(match[2]));
  }
  if (!Number.isSafeInteger(size) || size <= 0 || start > end || (range && !match)) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } });
  }
  const headers = new Headers({
    'Content-Type': url.pathname.endsWith('.webm') ? 'video/webm' :
      url.pathname.endsWith('.mkv') ? 'video/x-matroska' : 'video/mp4',
    'Content-Length': String(end - start + 1),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (range) headers.set('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  let cancel;
  const body = new ReadableStream({
    pull(controller) {
      return new Promise(resolve => {
        const {port1, port2} = new MessageChannel();
        const timeout = setTimeout(() => finish(null), 35000);
        function finish(data) {
          clearTimeout(timeout);
          port1.close();
          if (data === null) controller.error(new Error('Stream unavailable'));
          else if (data) {
            controller.enqueue(new Uint8Array(data));
            start += data.byteLength;
            if (start > end) controller.close();
          }
          resolve();
        }
        cancel = () => finish();
        port1.onmessage = e => finish(e.data);
        client.postMessage({ playback: url.href, start, end }, [port2]);
      });
    },
    cancel() { cancel?.(); }
  });
  return new Response(body, { status: range ? 206 : 200, headers });
}
