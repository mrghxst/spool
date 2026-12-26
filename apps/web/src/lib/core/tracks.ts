// Finds the audio and subtitle tracks of MKV, WebM and MP4 files, and picks
// text subtitles out of the bytes that stream past on their way to the video
// element. Browsers have no API for either.

export type Track = {
  id: number;
  kind: 'audio' | 'subtitle';
  label: string;
  detail: string;
  isDefault: boolean;
  supported: boolean;
};
export type Cue = { track: number; start: number; end: number; text: string };
export type Media = {
  tracks: Track[];
  /** Same-length edits that make the browser play an audio track (`chosen`) or ignore it. */
  edits: { track: number; chosen: boolean; at: number; bytes: number[] }[];
  /** Takes file bytes starting at `at`; returns the subtitles found in them. */
  feed(at: number, data: Uint8Array): Promise<Cue[]>;
};
/** Reads the bytes from `start` up to, but not including, `end`. */
export type Read = (start: number, end: number) => Promise<Uint8Array>;
type CanPlay = (mime: string) => boolean;

const NONE: Media = { tracks: [], edits: [], feed: async () => [] };

export function probe(read: Read, size: number, extension: string, canPlay: CanPlay): Promise<Media> {
  return /^(mkv|webm)$/.test(extension) ? probeMkv(read, size, canPlay) : probeMp4(read, size, canPlay);
}

// ---------------------------------------------------------------- labels

/** Codec id prefix (MKV, MP4), name, and the type to ask the browser about. */
const AUDIO: [RegExp, string, string][] = [
  [/^(A_AAC|mp4a)/, 'AAC', 'audio/mp4; codecs="mp4a.40.2"'],
  [/^(A_EAC3|ec-3)/, 'Dolby Digital Plus', 'audio/mp4; codecs="ec-3"'],
  [/^(A_AC3|ac-3)/, 'Dolby Digital', 'audio/mp4; codecs="ac-3"'],
  [/^(A_TRUEHD|mlpa)/, 'Dolby TrueHD', 'audio/mp4; codecs="mlpa"'],
  [/^(A_DTS|dts)/, 'DTS', 'audio/mp4; codecs="dtsc"'],
  [/^(A_OPUS|Opus)/, 'Opus', 'audio/webm; codecs="opus"'],
  [/^A_VORBIS/, 'Vorbis', 'audio/webm; codecs="vorbis"'],
  [/^(A_FLAC|fLaC)/, 'FLAC', 'audio/flac'],
  [/^(A_MPEG\/L3|\.mp3)/, 'MP3', 'audio/mpeg'],
  [/^A_PCM/, 'PCM', 'audio/wav'],
];
const CHANNELS: Record<number, string> = { 1: 'Mono', 2: 'Stereo', 6: '5.1', 8: '7.1' };
/** Matroska's older three-letter codes that Intl doesn't know. */
const BIBLIOGRAPHIC: Record<string, string> = {
  alb: 'sq', arm: 'hy', baq: 'eu', bur: 'my', chi: 'zh', cze: 'cs', dut: 'nl', fre: 'fr', geo: 'ka', ger: 'de',
  gre: 'el', ice: 'is', mac: 'mk', mao: 'mi', may: 'ms', per: 'fa', rum: 'ro', slo: 'sk', tib: 'bo', wel: 'cy',
};

function language(code: string): string {
  if (!code || code === 'und') return '';
  try {
    return new Intl.DisplayNames(['en'], { type: 'language' }).of(BIBLIOGRAPHIC[code] ?? code) ?? code;
  } catch {
    return code;
  }
}

type Found = { id: number; codec: string; lang: string; name?: string; channels?: number; forced?: boolean; isDefault?: boolean };

function describe(kind: Track['kind'], found: Found, nth: number, text: boolean, canPlay: CanPlay): Track {
  const audio = AUDIO.find(([id]) => id.test(found.codec));
  const lang = language(found.lang);
  const label = lang || found.name || `Track ${nth}`;
  const detail = kind === 'audio'
    ? [found.name, audio?.[1] ?? found.codec, CHANNELS[found.channels ?? 0]]
    : [found.name, found.forced && 'Forced', !text && "Picture subtitles can't be shown here"];
  return {
    id: found.id,
    kind,
    label,
    detail: detail.filter((d) => d && d !== label).join(' · '),
    isDefault: found.isDefault ?? true,
    supported: kind === 'audio' ? !!audio && canPlay(audio[2]) : text,
  };
}

const utf8 = new TextDecoder();

function clean(text: string): string {
  return text
    .replace(/\{[^}]*\}|<[^>]*>/g, '')
    .replace(/\\N|\\n|\r\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

// -------------------------------------------------------------- Matroska

const SEGMENT = 0x18538067, INFO = 0x1549a966, TRACKS = 0x1654ae6b, CLUSTER = 0x1f43b675;
const BLOCK_GROUP = 0xa0, BLOCK = 0xa1, SIMPLE_BLOCK = 0xa3, BLOCK_DURATION = 0x9b, TIMESTAMP = 0xe7;

type Element = { id: number; size: number; start: number };

function uint(b: Uint8Array, at: number, length: number): number {
  let n = 0;
  for (let i = 0; i < length; i++) n = n * 256 + b[at + i];
  return n;
}

/** Length of the EBML number at `at`: 1 to 8, or 9 when it isn't one. */
const vint = (b: Uint8Array, at: number) => Math.clz32(b[at]) - 23;

/** Null: needs more bytes. Id 0: not an element. */
function element(b: Uint8Array, at: number): Element | null {
  if (at >= b.length) return null;
  const sizeAt = at + vint(b, at);
  if (sizeAt - at > 4) return { id: 0, size: 0, start: at };
  if (sizeAt >= b.length) return null;
  const length = vint(b, sizeAt);
  if (length > 8) return { id: 0, size: 0, start: at };
  const start = sizeAt + length;
  if (start > b.length) return null;
  const size = (b[sizeAt] & (0xff >> length)) * 256 ** (length - 1) + uint(b, sizeAt + 1, length - 1);
  return { id: uint(b, at, sizeAt - at), size: size >= 2 ** (7 * length) - 1 ? Infinity : size, start };
}

function* children(b: Uint8Array, at = 0, end = b.length): Generator<Element> {
  while (at < end) {
    const e = element(b, at);
    if (!e?.id) return;
    yield e;
    at = e.start + e.size;
  }
}

type Subtitle = { ass: boolean; zlib: boolean; prefix: Uint8Array };
type Raw = { track: number; start: number; end: number; data: Uint8Array };

async function probeMkv(read: Read, size: number, canPlay: CanPlay): Promise<Media> {
  let scale = 1e6;
  const media: Media = { ...NONE, tracks: [], edits: [] };
  const subtitles = new Map<number, Subtitle>();
  let info = false, tracks = false;
  for (let at = 0; at < size && !(info && tracks); ) {
    const e = element(await read(at, Math.min(size, at + 12)), 0);
    if (!e?.id || e.id === CLUSTER) break;
    at += e.start;
    if (e.id === SEGMENT) continue;
    if (e.id === INFO || e.id === TRACKS) {
      if (e.size > 16 * 1024 * 1024) break;
      const b = await read(at, at + e.size);
      if (e.id === INFO) {
        info = true;
        for (const c of children(b)) if (c.id === 0x2ad7b1) scale = uint(b, c.start, c.size);
      } else {
        tracks = true;
        for (const c of children(b)) if (c.id === 0xae) track(b, c, at);
      }
    }
    at += e.size;
  }

  function track(b: Uint8Array, entry: Element, base: number) {
    const found: Found = { id: 0, codec: '', lang: 'eng' };
    const sub: Subtitle = { ass: false, zlib: false, prefix: new Uint8Array(0) };
    let type = 0, typeAt = 0, readable = true;
    const text = (e: Element) => utf8.decode(b.subarray(e.start, e.start + e.size)).replace(/\0+$/, '');
    for (const e of children(b, entry.start, entry.start + entry.size)) {
      const end = e.start + e.size;
      if (e.id === 0xd7) found.id = uint(b, e.start, e.size);
      else if (e.id === 0x83) {
        type = uint(b, e.start, e.size);
        typeAt = base + end - 1;
      } else if (e.id === 0x86) found.codec = text(e);
      else if (e.id === 0x536e) found.name = text(e);
      else if (e.id === 0x22b59c || e.id === 0x22b59d) found.lang = text(e);
      else if (e.id === 0x88) found.isDefault = uint(b, e.start, e.size) === 1;
      else if (e.id === 0x55aa) found.forced = uint(b, e.start, e.size) === 1;
      else if (e.id === 0xe1) {
        for (const a of children(b, e.start, end)) if (a.id === 0x9f) found.channels = uint(b, a.start, a.size);
      } else if (e.id === 0x6d80) {
        for (const encoding of children(b, e.start, end)) {
          for (const c of children(b, encoding.start, encoding.start + encoding.size)) {
            if (c.id === 0x5035) readable = false;
            if (c.id !== 0x5034) continue;
            let algorithm = 0;
            for (const s of children(b, c.start, c.start + c.size)) {
              if (s.id === 0x4254) algorithm = uint(b, s.start, s.size);
              if (s.id === 0x4255) sub.prefix = b.slice(s.start, s.start + s.size);
            }
            sub.zlib = algorithm === 0;
            if (algorithm === 1 || algorithm === 2) readable = false;
          }
        }
      }
    }
    if (type !== 2 && type !== 0x11) return;
    const kind = type === 2 ? 'audio' : 'subtitle';
    const isText = readable && /^S_TEXT\/(UTF8|ASS|SSA|WEBVTT)$/.test(found.codec);
    const nth = media.tracks.filter((t) => t.kind === kind).length + 1;
    media.tracks.push(describe(kind, found, nth, isText, canPlay));
    // Track type 0x10 (logo) is defined but nothing plays it.
    if (type === 2) media.edits.push({ track: found.id, chosen: false, at: typeAt, bytes: [0x10] });
    else if (isText) subtitles.set(found.id, { ...sub, ass: /ASS|SSA/.test(found.codec) });
  }

  async function decode(raw: Raw): Promise<Cue> {
    const s = subtitles.get(raw.track)!;
    let text: string;
    if (s.zlib) {
      const stream = new Blob([raw.data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
      text = await new Response(stream).text();
    } else text = utf8.decode(s.prefix) + utf8.decode(raw.data);
    // ReadOrder, Layer, Style, Name, three margins, Effect, Text. \p1 draws shapes.
    if (s.ass) text = /\\p[1-9]/.test(text) ? '' : text.split(',').slice(8).join(',');
    return { track: raw.track, start: raw.start, end: raw.end, text: clean(text) };
  }

  const scanners: { next: number; scan: ReturnType<typeof scanner> }[] = [];
  media.feed = async (at, data) => {
    if (!subtitles.size) return [];
    let s = scanners.find((x) => x.next === at);
    if (!s) {
      s = { next: at, scan: scanner(subtitles, scale / 1e9) };
      scanners.unshift(s);
      scanners.length = Math.min(scanners.length, 4);
    }
    s.next = at + data.length;
    const cues = await Promise.all(s.scan(data).map((raw) => decode(raw).catch(() => null)));
    return cues.filter((c): c is Cue => !!c?.text);
  };
  return media;
}

/** Walks clusters block by block, reading headers only and copying nothing but subtitles. */
function scanner(wanted: Map<number, unknown>, unit: number) {
  let rest = new Uint8Array(0);
  let skip = 0, time = 0, synced = false;
  let pending: Raw | null = null;

  return (data: Uint8Array): Raw[] => {
    const out: Raw[] = [];
    const flush = () => {
      if (pending) out.push(pending);
      pending = null;
    };
    if (skip >= data.length) {
      skip -= data.length;
      return out;
    }
    let b = data.subarray(skip);
    skip = 0;
    if (rest.length) {
      const joined = new Uint8Array(rest.length + b.length);
      joined.set(rest);
      joined.set(b, rest.length);
      b = joined;
    }
    let at = 0;
    for (;;) {
      if (!synced) {
        const found = findCluster(b, at);
        if (found < 0) {
          at = Math.max(at, b.length - 16);
          break;
        }
        at = found;
        synced = true;
      }
      const e = element(b, at);
      if (!e) break;
      const end = e.start + e.size;
      if (e.id === CLUSTER || e.id === SEGMENT || e.id === BLOCK_GROUP) {
        flush();
        at = e.start;
        continue;
      }
      if (!e.id || end === Infinity) {
        synced = false;
        at++;
        continue;
      }
      if (e.id === TIMESTAMP || e.id === BLOCK_DURATION) {
        if (end > b.length) break;
        const value = uint(b, e.start, e.size);
        if (e.id === TIMESTAMP) time = value;
        else if (pending) pending.end = pending.start + value * unit;
      } else if (e.id === BLOCK || e.id === SIMPLE_BLOCK) {
        if (b.length < Math.min(end, e.start + 12)) break;
        const length = vint(b, e.start);
        const track = uint(b, e.start, length) - 2 ** (7 * length);
        if (wanted.has(track)) {
          if (end > b.length) break;
          flush();
          const header = e.start + length;
          const start = (time + ((uint(b, header, 2) << 16) >> 16)) * unit;
          pending = { track, start, end: start + 4, data: b.slice(header + 3, end) };
          if (e.id === SIMPLE_BLOCK) flush();
        }
      }
      if (end > b.length) {
        skip = end - b.length;
        at = b.length;
        break;
      }
      at = end;
    }
    rest = b.slice(at);
    return out;
  };
}

/** After a seek the bytes start mid-cluster: look for the next cluster's header. */
function findCluster(b: Uint8Array, from: number): number {
  for (let i = b.indexOf(0x1f, from); i >= 0; i = b.indexOf(0x1f, i + 1)) {
    if (b[i + 1] !== 0x43 || b[i + 2] !== 0xb6 || b[i + 3] !== 0x75) continue;
    const e = element(b, i);
    // A timestamp, CRC-32, void, position or previous size comes first.
    if (e && [TIMESTAMP, 0xbf, 0xec, 0xa7, 0xab].includes(b[e.start])) return i;
  }
  return -1;
}

// ------------------------------------------------------------------- MP4

type Box = { type: string; at: number; start: number; end: number };

function box(b: Uint8Array, at: number, limit: number): Box | null {
  if (at + 8 > b.length) return null;
  let size = uint(b, at, 4), header = 8;
  if (size === 1) {
    if (at + 16 > b.length) return null;
    size = uint(b, at + 8, 8);
    header = 16;
  } else if (size === 0) size = limit - at;
  if (size < header) return null;
  return { type: String.fromCharCode(...b.subarray(at + 4, at + 8)), at, start: at + header, end: at + size };
}

function boxes(b: Uint8Array, at: number, end: number): Map<string, Box> & { all: Box[] } {
  const found = Object.assign(new Map<string, Box>(), { all: [] as Box[] });
  for (let x = box(b, at, end); x && x.end <= end; x = box(b, x.end, end)) {
    found.all.push(x);
    if (!found.has(x.type)) found.set(x.type, x);
  }
  return found;
}

type Sample = { track: number; at: number; size: number; start: number; end: number };

async function probeMp4(read: Read, size: number, canPlay: CanPlay): Promise<Media> {
  const media: Media = { ...NONE, tracks: [], edits: [] };
  const samples: Sample[] = [];
  for (let at = 0; at + 8 < size; ) {
    const head = box(await read(at, Math.min(size, at + 16)), 0, size - at);
    if (!head) break;
    if (head.type !== 'moov') {
      at += head.end;
      continue;
    }
    if (head.end > 64 * 1024 * 1024) break;
    const b = await read(at, at + head.end);
    for (const trak of boxes(b, head.start, b.length).all) if (trak.type === 'trak') track(b, trak, at);
    break;
  }
  samples.sort((a, b) => a.at - b.at);

  function track(b: Uint8Array, trak: Box, base: number) {
    const inside = (parent?: Box) => boxes(b, parent?.start ?? 0, parent?.end ?? 0);
    const top = inside(trak), mdia = inside(top.get('mdia'));
    const tkhd = top.get('tkhd'), mdhd = mdia.get('mdhd'), hdlr = mdia.get('hdlr');
    const stbl = inside(inside(mdia.get('minf')).get('stbl'));
    const stsd = stbl.get('stsd');
    if (!tkhd || !mdhd || !hdlr || !stsd) return;
    const handler = utf8.decode(b.subarray(hdlr.start + 8, hdlr.start + 12));
    const codec = utf8.decode(b.subarray(stsd.start + 12, stsd.start + 16));
    const id = uint(b, tkhd.start + (b[tkhd.start] ? 20 : 12), 4);
    const timescale = uint(b, mdhd.start + (b[mdhd.start] ? 20 : 12), 4) || 1;
    const packed = uint(b, mdhd.start + (b[mdhd.start] ? 32 : 20), 2);
    const lang = String.fromCharCode(...[10, 5, 0].map((shift) => ((packed >> shift) & 31) + 96));
    const isText = codec === 'tx3g';
    const kind = handler === 'soun' ? 'audio' : isText || /^(sbtl|subt|subp)$/.test(handler) ? 'subtitle' : null;
    if (!kind) return;
    const nth = media.tracks.filter((t) => t.kind === kind).length + 1;
    const found = { id, codec, lang, channels: kind === 'audio' ? uint(b, stsd.start + 32, 2) : 0 };
    media.tracks.push(describe(kind, found, nth, isText, canPlay));
    if (kind === 'audio') {
      media.edits.push(
        { track: id, chosen: false, at: base + trak.at + 4, bytes: [...'free'].map((c) => c.charCodeAt(0)) },
        // Alternative tracks are often marked as disabled, and Chromium won't play those.
        { track: id, chosen: true, at: base + tkhd.start + 3, bytes: [b[tkhd.start + 3] | 1] },
      );
    } else if (isText) samples.push(...sampleTable(b, stbl, id, timescale));
  }

  media.feed = async (at, data) => {
    let lo = 0, hi = samples.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (samples[mid].at < at) lo = mid + 1;
      else hi = mid;
    }
    // Copy or request everything before awaiting: the caller gives `data` away.
    const found: Promise<Cue | null>[] = [];
    for (; lo < samples.length && samples[lo].at < at + data.length; lo++) {
      const s = samples[lo], from = s.at - at;
      const bytes = from + s.size <= data.length
        ? Promise.resolve(data.slice(from, from + s.size))
        : read(s.at, s.at + s.size);
      found.push(bytes.then((b) => {
        const text = b.subarray(2, 2 + uint(b, 0, 2));
        const utf16 = text[0] === 0xfe && text[1] === 0xff;
        return { ...s, text: clean((utf16 ? new TextDecoder('utf-16be') : utf8).decode(text)) };
      }, () => null));
    }
    return (await Promise.all(found)).filter((c): c is Cue & Sample => !!c?.text);
  };
  return media;
}

function sampleTable(b: Uint8Array, stbl: Map<string, Box>, track: number, timescale: number): Sample[] {
  const stts = stbl.get('stts'), stsc = stbl.get('stsc'), stsz = stbl.get('stsz');
  const chunks = stbl.get('stco') ?? stbl.get('co64');
  if (!stts || !stsc || !stsz || !chunks) return [];
  const out: Sample[] = [];
  const wide = chunks.type === 'co64' ? 8 : 4;
  const fixed = uint(b, stsz.start + 4, 4), total = uint(b, stsz.start + 8, 4);
  const runs = uint(b, stsc.start + 4, 4);
  let time = 0, tick = stts.start + 8, left = uint(b, tick, 4), run = 0;
  for (let chunk = 0; chunk < uint(b, chunks.start + 4, 4) && out.length < total; chunk++) {
    while (run + 1 < runs && uint(b, stsc.start + 8 + (run + 1) * 12, 4) <= chunk + 1) run++;
    let at = uint(b, chunks.start + 8 + chunk * wide, wide);
    const count = uint(b, stsc.start + 12 + run * 12, 4);
    for (let i = 0; i < count && out.length < total; i++) {
      while (!left && tick + 16 <= stts.end) left = uint(b, (tick += 8), 4);
      const duration = uint(b, tick + 4, 4);
      const size = fixed || uint(b, stsz.start + 12 + out.length * 4, 4);
      out.push({ track, at, size, start: time / timescale, end: (time + duration) / timescale });
      at += size;
      time += duration;
      left--;
    }
  }
  return out;
}
