import { beforeAll, describe, expect, it } from 'vitest';
import mkv from './fixtures/tracks.mkv?inline';
import mp4 from './fixtures/tracks.mp4?inline';
import { probe, type Cue } from './tracks';

// Ten seconds of video with English and German audio. The MKV has SRT and ASS
// subtitles, the MP4 has tx3g.
const files = { mkv, mp4 };

async function open(file: Uint8Array, extension: string) {
  const media = await probe(async (a, b) => file.slice(a, b), file.length, extension, (mime) => mime.includes('opus'));
  const feed = async (from: number, to: number, step: number) => {
    const cues: Cue[] = [];
    for (let at = from; at < to; at += step) cues.push(...await media.feed(at, file.slice(at, Math.min(to, at + step))));
    return cues;
  };
  return { media, feed };
}

const texts = (cues: Cue[], track: number) => cues.filter((c) => c.track === track).map((c) => [c.start, c.end, c.text]);
const LINES = [[1, 3, 'Hello there'], [7.5, 9, 'Second line\ntwo rows']];

describe.each(['mkv', 'mp4'] as const)('%s', (extension) => {
  let file: Uint8Array;
  beforeAll(async () => {
    file = new Uint8Array(await (await fetch(files[extension])).arrayBuffer());
  });

  it('lists audio and subtitle tracks', async () => {
    const { media } = await open(file, extension);
    const audio = media.tracks.filter((t) => t.kind === 'audio');
    expect(audio.map((t) => [t.label, t.supported])).toEqual([['English', true], ['German', true]]);
    expect(audio[1].detail).toContain('Opus');
    expect(media.tracks.filter((t) => t.kind === 'subtitle')[0]).toMatchObject({ label: 'English', supported: true });
  });

  it.each([1 << 20, 1000, 7])('reads subtitles from %i-byte pieces', async (step) => {
    const { media, feed } = await open(file, extension);
    const cues = await feed(0, file.length, step);
    for (const t of media.tracks.filter((x) => x.kind === 'subtitle')) expect(texts(cues, t.id)).toEqual(LINES);
  });

  it('picks subtitles up again after a seek', async () => {
    const { media, feed } = await open(file, extension);
    const sub = media.tracks.find((t) => t.kind === 'subtitle')!;
    const cues = await feed(Math.floor(file.length * 0.4), file.length, 500);
    expect(texts(cues, sub.id)).toContainEqual(LINES[1]);
  });

  it('hides one audio track without moving anything', async () => {
    const { media } = await open(file, extension);
    const edited = file.slice();
    const edit = media.edits.find((x) => !x.chosen)!;
    edited.set(edit.bytes, edit.at);
    const after = await open(edited, extension);
    expect(after.media.tracks.filter((t) => t.kind === 'audio').map((t) => t.label)).toEqual(['German']);
    expect(edited.length).toBe(file.length);
  });
});

it('ignores files it cannot parse', async () => {
  for (const extension of ['mkv', 'mp4']) {
    const { media } = await open(new Uint8Array(4096).fill(0x1f), extension);
    expect(media.tracks).toEqual([]);
  }
});
