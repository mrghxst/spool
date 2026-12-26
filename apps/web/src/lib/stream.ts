import { tunnelUrl } from './core/relay';
import { probe, type Cue } from './core/tracks';
import type { Provider } from './types';
import type { FromNet, ToNet } from './workers/protocol';

type Part = { begin: number; data: ArrayBuffer; fileSize: number };
type Pending = { resolve(part: Part): void; reject(error: Error): void; timer: number };

function pool(provider: Provider, relay: string, testCa: Uint8Array | null) {
  const worker = new Worker(new URL('./workers/net.worker.ts', import.meta.url), { type: 'module' });
  const { port1, port2 } = new MessageChannel();
  worker.postMessage({ type: 'wire', testCa }, [port2]);
  const send = (msg: ToNet) => port1.postMessage(msg);
  const pending = new Map<number, Pending>();
  const ready = new Set<number>();
  const live = new Set<number>();
  const assigned = new Map<number, number>();
  const queue = new Map<number, string>();
  let error = 'Could not connect to ' + provider.name + '. Check your provider and relay.';

  function finish(id: number, part?: Part) {
    const p = pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    pending.delete(id);
    assigned.delete(id);
    queue.delete(id);
    if (part) p.resolve(part);
    else p.reject(new Error(live.size ? 'Article unavailable or damaged. Download for repair.' : error));
  }

  function schedule() {
    for (const connId of ready) {
      if (!queue.size) break;
      if ([...assigned.values()].includes(connId)) continue;
      const [id, msg] = queue.entries().next().value!;
      queue.delete(id);
      assigned.set(id, connId);
      send({ type: 'request', connId, items: [[id, 0, msg]] });
    }
  }

  port1.onmessage = ({ data: m }: MessageEvent<FromNet>) => {
    if (!live.has(m.connId)) return;
    if (m.type === 'auth-ok') ready.add(m.connId);
    if (m.type === 'closed' || m.type === 'auth-failed' || m.type === 'busy') {
      if (m.type === 'auth-failed') error = 'Provider login failed.';
      live.delete(m.connId);
      ready.delete(m.connId);
      for (const id of pending.keys()) {
        if (!live.size || assigned.get(id) === m.connId) finish(id);
      }
    }
    if (m.type === 'missing' || m.type === 'segment') {
      const valid = m.type === 'segment' && m.crcOk && m.data && Number.isSafeInteger(m.fileSize)
        && Number.isSafeInteger(m.begin) && m.begin >= 0 && m.begin + m.bytes <= m.fileSize;
      finish(m.segId, valid ? { begin: m.begin, fileSize: m.fileSize, data: m.data! } : undefined);
    }
    schedule();
  };
  for (let connId = 1; connId <= Math.min(4, provider.connections); connId++) {
    live.add(connId);
    send({ type: 'open', connId, url: tunnelUrl(relay, provider.host, provider.port),
      host: provider.host.trim(), user: provider.username, pass: provider.password });
  }
  let next = 0;
  return {
    request(msg: string) {
      return new Promise<Part>((resolve, reject) => {
        if (!live.size) return reject(new Error(error));
        const id = ++next;
        const timer = window.setTimeout(() => { finish(id); schedule(); }, 15000);
        pending.set(id, { resolve, reject, timer });
        queue.set(id, msg);
        schedule();
      });
    },
    close() {
      live.clear();
      for (const id of pending.keys()) finish(id);
      port1.close();
      worker.terminate();
    },
  };
}

export async function stream(ids: string[], extension: string, providers: Provider[], relay: string,
  testCa: Uint8Array | null, signal: AbortSignal, fail: (message: string) => void,
  cue: (cue: Cue) => void) {
  signal.throwIfAborted();
  if (!ids.length || !providers.length) throw new Error('No articles or providers available.');
  const pools = new Map<Provider, ReturnType<typeof pool>>();
  const cache = new Map<number, Promise<Part>>();
  let bytes = 0;
  const sizes = new Map<number, number>();
  signal.addEventListener('abort', () => {
    for (const p of pools.values()) p.close();
    cache.clear();
  }, { once: true });

  async function fetchPart(i: number) {
    for (const provider of providers) {
      signal.throwIfAborted();
      if (!pools.has(provider)) pools.set(provider, pool(provider, relay, testCa));
      try {
        return await pools.get(provider)!.request(ids[i]);
      } catch (e) {
        if (provider === providers.at(-1)) throw e;
      }
    }
    throw new Error('No provider available.');
  }

  function get(i: number) {
    const hit = cache.get(i);
    if (hit) return hit;
    const result = fetchPart(i);
    cache.set(i, result);
    result.then(part => {
      sizes.set(i, part.data.byteLength);
      bytes += part.data.byteLength;
      while (bytes > 24 * 1024 * 1024 && cache.size > 1) {
        const key = sizes.keys().next().value!;
        cache.delete(key);
        bytes -= sizes.get(key)!;
        sizes.delete(key);
      }
    }, () => cache.delete(i));
    return result;
  }

  const first = await get(0);
  if (first.begin !== 0) throw new Error('Missing the beginning of this file. Download for repair.');
  const size = first.fileSize;
  const url = new URL('./__play/' + crypto.randomUUID() + '.' + extension + '?size=' + size, location.href);
  let cursor = 0, nextOffset = 0;
  async function read(start: number, end: number) {
    // NZB sizes include encoding overhead. Check the actual yEnc offsets after each seek.
    let lo = 0, hi = ids.length - 1;
    let i = Math.min(hi, Math.floor(start / first.data.byteLength));
    if (start === nextOffset && cursor <= hi) i = cursor;
    while (lo <= hi) {
      const part = await get(i);
      if (part.fileSize !== size) throw new Error('Inconsistent video size.');
      if (start < part.begin) hi = i - 1;
      else if (start >= part.begin + part.data.byteLength) lo = i + 1;
      else {
        cursor = i + 1;
        nextOffset = part.begin + part.data.byteLength;
        for (let j = cursor; j < Math.min(ids.length, cursor + 4) && end >= part.begin + part.data.byteLength; j++) {
          void get(j);
        }
        return part.data.slice(start - part.begin, end - part.begin + 1);
      }
      const guess = Math.floor(start / first.data.byteLength);
      i = guess >= lo && guess <= hi ? guess : Math.floor((lo + hi) / 2);
    }
    throw new Error('Missing video data. Download for repair.');
  }
  async function readAll(start: number, end: number) {
    const out = new Uint8Array(end - start);
    for (let at = start; at < end;) {
      const data = new Uint8Array(await read(at, end - 1));
      out.set(data, at - start);
      at += data.length;
    }
    return out;
  }

  const probeAudio = document.createElement('audio');
  const media = await probe(readAll, size, extension, mime => probeAudio.canPlayType(mime) !== '').catch(e => {
    // Playback can still work without track details.
    signal.throwIfAborted();
    console.warn('Could not read the track list:', e);
    return null;
  });

  navigator.serviceWorker.addEventListener('message', async e => {
    if (!e.data?.playback || !e.ports[0]) return;
    const requested = new URL(e.data.playback);
    if (requested.pathname !== url.pathname) return;
    const port = e.ports[0];
    try {
      const { start, end } = e.data as { start: number; end: number };
      const data = await read(start, end);
      const bytes = new Uint8Array(data);
      void media?.feed(start, bytes).then(cues => { if (!signal.aborted) cues.forEach(cue); });
      const audio = Number(requested.searchParams.get('audio'));
      for (const edit of media?.edits ?? []) {
        if (!audio || edit.chosen !== (edit.track === audio)) continue;
        edit.bytes.forEach((byte, i) => {
          const at = edit.at + i - start;
          if (at >= 0 && at < bytes.length) bytes[at] = byte;
        });
      }
      port.postMessage(data, [data]);
    } catch (err) {
      port.postMessage(null);
      if (!signal.aborted) fail((err as Error).message);
    } finally {
      port.close();
    }
  }, { signal });
  return {
    tracks: media?.tracks ?? [],
    /** The video's address, with every audio track except this one hidden. */
    src: (audio?: number) => url.href + (audio ? '&audio=' + audio : ''),
  };
}
