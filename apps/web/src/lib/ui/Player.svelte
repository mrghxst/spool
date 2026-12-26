<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { app, decodeTestCa } from '../state.svelte';
  import { formatBytes, formatClock } from '../core/format';
  import type { Cue, Track } from '../core/tracks';
  import { stream } from '../stream';
  import type { JobFileSummary } from '../types';
  import Icon, { type IconName } from './Icon.svelte';

  let { jobId, videos, initial, close }: {
    jobId: string; videos: JobFileSummary[]; initial: number; close: () => void;
  } = $props();
  type Menu = 'audio' | 'subtitles' | 'files';

  let dialog: HTMLDialogElement;
  let root: HTMLElement;
  let video: HTMLVideoElement;
  let index = $state(untrack(() => videos.findIndex(f => f.idx === initial)));
  let error = $state('');
  let busy = $state(true);
  let paused = $state(true);
  let time = $state(0);
  let duration = $state(0);
  let buffered = $state(0);
  let volume = $state(1);
  let muted = $state(false);
  let fullscreen = $state(false);
  let menu = $state<Menu | null>(null);
  let awake = $state(true);
  /** The position under the pointer, and the one being dragged to. */
  let hover = $state<number | null>(null);
  let drag = $state<number | null>(null);

  let tracks = $state.raw<Track[]>([]);
  let audio = $state(0);
  let subtitle = $state(0);
  let lines = $state('');
  // Kept across files, so the next episode starts in the same languages.
  let wanted: { audio?: string; subtitle?: string } = {};
  let cues = new Map<string, Cue>();
  let captions: TextTrack;
  let source: ((audio?: number) => string) | undefined;
  let session: AbortController | undefined;
  let idle: number | undefined;

  const current = $derived(videos[index]);
  const audioTracks = $derived(tracks.filter(t => t.kind === 'audio'));
  const subtitleTracks = $derived(tracks.filter(t => t.kind === 'subtitle'));
  const bars = $derived(awake || paused || !!menu || !!error);
  const position = $derived(drag ?? time);
  const percent = (value: number) => (duration ? Math.min(100, value / duration * 100) : 0) + '%';
  const chromium = /Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent);
  const notice = $derived.by(() => {
    const track = audioTracks.find(t => t.id === audio);
    if (track && !track.supported) {
      return `This browser can't play the ${track.detail || track.label} sound. Try Edge, or download the file.`;
    }
    return !chromium && /\.mkv$/i.test(current.name) ? 'MKV may not play in Firefox or Safari. Try desktop Edge or Chrome.' : '';
  });

  onMount(() => {
    const modal = dialog, media = video;
    captions = media.addTextTrack('subtitles');
    captions.mode = 'hidden';
    captions.oncuechange = () => lines = [...captions.activeCues ?? []].map(c => (c as VTTCue).text).join('\n');
    modal.showModal();
    root.focus();
    void play(index);
    return () => {
      session?.abort();
      clearTimeout(idle);
      media.removeAttribute('src');
      media.load();
      modal.close();
    };
  });

  function wake() {
    awake = true;
    clearTimeout(idle);
    idle = window.setTimeout(() => awake = false, 3000);
  }

  async function play(i: number) {
    session?.abort();
    const controller = session = new AbortController();
    const { signal } = controller;
    index = i;
    menu = null;
    error = '';
    busy = true;
    time = duration = buffered = 0;
    tracks = [];
    audio = 0;
    cues.clear();
    selectSubtitle(0);
    video.removeAttribute('src');
    video.load();
    wake();
    function fail(message: string) {
      if (signal.aborted) return;
      error = message;
      controller.abort();
    }
    try {
      if (!navigator.serviceWorker) throw new Error('Streaming needs HTTPS and service workers.');
      if (import.meta.env.DEV) await navigator.serviceWorker.register('./playback.js');
      if (!navigator.serviceWorker.controller) {
        await new Promise<void>((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Reload this page to enable playback.')), 8000);
          navigator.serviceWorker.addEventListener('controllerchange', () => {
            clearTimeout(timeout);
            resolve();
          }, { once: true, signal });
        });
      }
      signal.throwIfAborted();
      const ids = await app.articles(jobId, current.idx);
      const providers = app.providers.filter(p => p.enabled).sort((a,b) => Number(a.backup) - Number(b.backup));
      const opened = await stream(ids, current.name.split('.').pop()!.toLowerCase(), providers,
        app.settings.relay, decodeTestCa(), signal, fail, addCue);
      signal.throwIfAborted();
      source = opened.src;
      tracks = opened.tracks;
      const playable = audioTracks.filter(t => t.supported);
      audio = (playable.find(t => t.label === wanted.audio) ?? playable.find(t => t.isDefault) ?? playable[0]
        ?? audioTracks[0])?.id ?? 0;
      selectSubtitle(subtitleTracks.find(t => t.supported && t.label === wanted.subtitle)?.id ?? 0);
      video.addEventListener('error', () => fail("This browser can't play this video. Try Edge, or download the file."), { signal });
      video.src = source(audio);
      await video.play();
    } catch (e) {
      // AbortError: a newer load replaced this one.
      if (signal.aborted || (e as Error).name === 'AbortError') return;
      if ((e as Error).name === 'NotAllowedError') busy = false;
      else fail((e as Error).message);
    }
  }

  function addCue(cue: Cue) {
    const key = `${cue.track} ${cue.start} ${cue.text}`;
    if (cues.has(key)) return;
    cues.set(key, cue);
    if (cue.track === subtitle) captions.addCue(new VTTCue(cue.start, cue.end, cue.text));
  }

  function selectSubtitle(id: number) {
    subtitle = id;
    lines = '';
    while (captions.cues?.length) captions.removeCue(captions.cues[0]);
    for (const cue of cues.values()) {
      if (cue.track === id) captions.addCue(new VTTCue(cue.start, cue.end, cue.text));
    }
  }

  function selectAudio(id: number) {
    if (id === audio || !source) return;
    audio = id;
    // The browser reads the track list only once, so open the video again here.
    const at = video.currentTime, resume = !video.paused;
    busy = true;
    video.src = source(id);
    video.currentTime = at;
    if (resume) void video.play().catch(() => {});
  }

  function choose(kind: 'audio' | 'subtitle', id: number) {
    wanted[kind] = tracks.find(t => t.kind === kind && t.id === id)?.label;
    if (kind === 'audio') selectAudio(id);
    else selectSubtitle(id);
    closeMenu();
  }

  function closeMenu() {
    menu = null;
    root.focus();
  }

  function toggle() {
    if (error) return;
    if (video.paused) void video.play().catch(() => {});
    else video.pause();
  }

  function seek(to: number) {
    if (duration) video.currentTime = time = Math.max(0, Math.min(duration, to));
  }

  function setVolume(to: number) {
    video.volume = Math.max(0, Math.min(1, to));
    video.muted = false;
  }

  function toggleFullscreen() {
    if (document.fullscreenElement) void document.exitFullscreen();
    else if (root.requestFullscreen) void root.requestFullscreen().catch(() => {});
    // iPhones only let the video itself go full screen.
    else (video as HTMLVideoElement & { webkitEnterFullscreen?(): void }).webkitEnterFullscreen?.();
  }

  function progress() {
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= video.currentTime + 0.5) buffered = video.buffered.end(i);
    }
  }

  function keydown(e: KeyboardEvent) {
    wake();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement;
    const vertical = e.key === 'ArrowUp' ? 1 : e.key === 'ArrowDown' ? -1 : 0;
    if (menu && vertical) {
      const rows = [...root.querySelectorAll<HTMLElement>('.panel li button:not(:disabled)')];
      rows[(rows.indexOf(target) - vertical + rows.length) % rows.length]?.focus();
    } else if (e.key === ' ' && target.closest('button')) return;
    else if (e.key === ' ' || e.key === 'k') toggle();
    else if (target.matches('.volume input') && e.key.startsWith('Arrow')) return;
    else if (e.key === 'ArrowLeft') seek(video.currentTime - 10);
    else if (e.key === 'ArrowRight') seek(video.currentTime + 10);
    else if (vertical) setVolume(video.volume + vertical * 0.05);
    else if (e.key === 'm') video.muted = !video.muted;
    else if (e.key === 'f') toggleFullscreen();
    else if (e.key === 'n' && index + 1 < videos.length) void play(index + 1);
    else if (e.key === 'p' && index > 0) void play(index - 1);
    else return;
    e.preventDefault();
  }

  const selected = (panel: HTMLElement) => panel.querySelector<HTMLElement>('[aria-pressed=true]')?.focus();
</script>

{#snippet round(icon: IconName, label: string, onclick: () => void, extra: { class?: string; expanded?: boolean } = {})}
  <button class={['round', extra.class]} aria-label={label} title={label} aria-expanded={extra.expanded} {onclick}>
    <Icon name={icon} />
  </button>
{/snippet}

{#snippet opener(name: Menu, icon: IconName, label: string)}
  {@render round(icon, label, () => menu = menu === name ? null : name, { expanded: menu === name })}
{/snippet}

{#snippet row(label: string, detail: string, on: boolean, onclick: () => void, disabled = false)}
  <li>
    <button aria-pressed={on} {disabled} {onclick}>
      <span class="tick">{#if on}<Icon name="check" size={16} />{/if}</span>
      <span class="label">{label}{#if detail}<small>{detail}</small>{/if}</span>
    </button>
  </li>
{/snippet}

<dialog bind:this={dialog} aria-label="Video player" onclose={close}
  oncancel={e => { e.preventDefault(); if (menu) closeMenu(); else close(); }}>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions (keyboard shortcuts) -->
  <div class="player" class:bars role="group" aria-label="Player" tabindex="0" bind:this={root}
    onkeydown={keydown} onpointermove={wake} onpointerdown={wake} onfullscreenchange={() => fullscreen = !!document.fullscreenElement}>
    <!-- svelte-ignore a11y_media_has_caption, a11y_click_events_have_key_events, a11y_no_noninteractive_element_interactions (shortcuts and captions are handled here) -->
    <video bind:this={video} playsinline aria-label={current.name}
      onclick={() => menu ? closeMenu() : toggle()} ondblclick={toggleFullscreen}
      onplay={() => paused = false} onpause={() => paused = true}
      onwaiting={() => busy = true} onseeking={() => busy = true} oncanplay={() => busy = false} onplaying={() => busy = false}
      ontimeupdate={() => { if (!video.seeking) time = video.currentTime; }} onprogress={progress}
      ondurationchange={() => { if (Number.isFinite(video.duration)) duration = video.duration; }}
      onvolumechange={() => { volume = video.volume; muted = video.muted; }}></video>

    {#if lines}<p class="captions">{lines}</p>{/if}

    {#if error}
      <div class="error" role="alert">
        <p>{error}</p>
        <button class="retry" onclick={() => play(index)}>Try again</button>
      </div>
    {:else if busy}
      <div class="spinner" role="status"><span class="sr-only">Buffering</span></div>
    {/if}

    <header inert={!bars}>
      {@render round('back', 'Close player', close)}
      <div class="title">
        <strong title={current.name}>{current.name}</strong>
        <small>{videos.length > 1 ? `${index + 1} of ${videos.length} · ` : ''}{formatBytes(current.bytes)}</small>
        {#if notice}<p role="status">{notice}</p>{/if}
      </div>
    </header>

    <footer inert={!bars}>
      <!-- svelte-ignore a11y_no_static_element_interactions (the range input inside is the control) -->
      <div class="slider seek" onpointermove={e => {
        const box = e.currentTarget.getBoundingClientRect();
        hover = Math.max(0, Math.min(1, (e.clientX - box.left) / box.width)) * duration;
      }} onpointerleave={() => hover = null}>
        <div class="track">
          <span class="loaded" style:width={percent(buffered)}></span>
          <span style:width={percent(position)}></span>
        </div>
        {#if duration && (drag ?? hover) !== null}
          <output style:left={percent(drag ?? hover ?? 0)}>{formatClock(drag ?? hover ?? 0)}</output>
        {/if}
        <input type="range" min="0" max={duration || 1} step="any" value={position} disabled={!duration}
          aria-label="Position" aria-valuetext={`${formatClock(position)} of ${formatClock(duration)}`}
          oninput={e => drag = e.currentTarget.valueAsNumber}
          onchange={e => { seek(e.currentTarget.valueAsNumber); drag = null; }} />
      </div>
      <div class="controls">
        {#if index > 0}{@render round('previous', 'Previous video', () => play(index - 1), { class: 'wide' })}{/if}
        {@render round('rewind', 'Back 10 seconds', () => seek(video.currentTime - 10))}
        {@render round(paused ? 'play' : 'pause', paused ? 'Play' : 'Pause', toggle)}
        {@render round('forward', 'Forward 10 seconds', () => seek(video.currentTime + 10))}
        {#if index + 1 < videos.length}{@render round('next', 'Next video', () => play(index + 1))}{/if}
        {@render round(muted || !volume ? 'muted' : 'volume', muted ? 'Unmute' : 'Mute', () => video.muted = !video.muted, { class: 'wide' })}
        <div class="slider volume wide">
          <div class="track"><span style:width={(muted ? 0 : volume * 100) + '%'}></span></div>
          <input type="range" min="0" max="1" step="0.05" value={muted ? 0 : volume} aria-label="Volume"
            aria-valuetext={Math.round((muted ? 0 : volume) * 100) + '%'}
            oninput={e => setVolume(e.currentTarget.valueAsNumber)} />
        </div>
        <span class="time">{formatClock(position)} / {formatClock(duration)}</span>
        {#if audioTracks.length > 1}{@render opener('audio', 'audio', 'Audio')}{/if}
        {#if subtitleTracks.length}{@render opener('subtitles', 'subtitles', 'Subtitles')}{/if}
        {#if videos.length > 1}{@render opener('files', 'files', 'Files')}{/if}
        {@render round(fullscreen ? 'minimize' : 'maximize', fullscreen ? 'Exit full screen' : 'Full screen', toggleFullscreen)}
      </div>
    </footer>

    {#if menu}
      {#key menu}
        <section class="panel" aria-label={menu === 'files' ? 'Videos in this NZB' : menu === 'audio' ? 'Audio' : 'Subtitles'} {@attach selected}>
          <div class="heading">
            <h2>{menu === 'files' ? 'Files' : menu === 'audio' ? 'Audio' : 'Subtitles'}</h2>
            <button class="round small" aria-label="Close menu" onclick={closeMenu}><Icon name="close" size={16} /></button>
          </div>
          <ul>
            {#if menu === 'files'}
              {#each videos as file, i (file.idx)}
                {@render row(file.name, formatBytes(file.bytes), i === index, () => i === index ? closeMenu() : play(i))}
              {/each}
            {:else if menu === 'audio'}
              {#each audioTracks as t (t.id)}
                {@render row(t.label, t.supported ? t.detail : `${t.detail} · Not supported by this browser`, t.id === audio, () => choose('audio', t.id), !t.supported)}
              {/each}
            {:else}
              {@render row('Off', '', !subtitle, () => choose('subtitle', 0))}
              {#each subtitleTracks as t (t.id)}
                {@render row(t.label, t.detail, t.id === subtitle, () => choose('subtitle', t.id), !t.supported)}
              {/each}
            {/if}
          </ul>
        </section>
      {/key}
    {/if}
  </div>
</dialog>

<style>
  dialog {
    width: 100vw;
    height: 100dvh;
    max-width: none;
    max-height: none;
    border: 0;
    padding: 0;
    background: #000;
    color: #fff;
    color-scheme: dark;
    overflow: hidden;
  }
  .player {
    --pad: max(28px, env(safe-area-inset-left), env(safe-area-inset-right));
    position: relative;
    width: 100%;
    height: 100%;
    background: #000;
    outline: none;
    cursor: none;
    user-select: none;
    -webkit-tap-highlight-color: transparent;
  }
  .player.bars { cursor: default; }
  .player :focus-visible { outline-color: #fff; }
  video { display: block; width: 100%; height: 100%; object-fit: contain; }

  header, footer {
    position: absolute;
    inset-inline: 0;
    opacity: 0;
    pointer-events: none;
    transition: opacity 220ms;
  }
  .bars header, .bars footer { opacity: 1; }
  .bars header > :global(*), .bars footer > * { pointer-events: auto; }
  header {
    top: 0;
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: max(18px, env(safe-area-inset-top)) 18px 40px;
    background: linear-gradient(#000000d1, #0000009e 60%, transparent);
  }
  .title { min-width: 0; display: grid; }
  .title strong { font-size: 18px; font-weight: 600; letter-spacing: -0.01em; line-height: 1.35;
    overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .title small { font-size: var(--t13); color: #ffffffbf; }
  .title p { margin-top: 8px; max-width: 65ch; font-size: var(--t13); }
  footer {
    bottom: 0;
    padding: 72px var(--pad) max(18px, env(safe-area-inset-bottom));
    display: grid;
    gap: 6px;
    background: linear-gradient(transparent, #000000ad 40%, #000000e0);
  }
  .controls { display: flex; align-items: center; gap: 4px; margin-inline: -10px; }
  .time { flex: 1; min-width: 0; padding-left: 12px; font-size: var(--t16); font-weight: 600; white-space: nowrap; }

  .round {
    flex: none;
    width: 44px;
    height: 44px;
    display: grid;
    place-items: center;
    padding: 0;
    border: 0;
    border-radius: 50%;
    background: transparent;
    color: #ffffffeb;
    cursor: pointer;
    transition: background-color 160ms;
  }
  .round.small { width: 32px; height: 32px; }
  .round[aria-expanded='true'] { background: #ffffff29; color: #fff; }
  .round:active { background: #ffffff3d; }

  .slider { position: relative; height: 24px; display: flex; align-items: center; border-radius: 12px; }
  .slider:has(:focus-visible) { outline: 2px solid #fff; outline-offset: 2px; }
  .volume { width: 104px; margin-left: 4px; }
  .track {
    position: relative;
    width: 100%;
    height: 9px;
    border-radius: 6px;
    overflow: hidden;
    background: #16161ac9;
    box-shadow: inset 0 0 0 1px #ffffff4d;
    transition: height 160ms;
  }
  .track span { position: absolute; inset: 0 auto 0 0; border-radius: 6px; background: #fff; }
  .track .loaded { background: #ffffff40; }
  .slider input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; touch-action: none; }
  output {
    position: absolute;
    bottom: 30px;
    translate: -50%;
    padding: 4px 10px;
    border-radius: 6px;
    background: #0c0c0ee6;
    font-size: var(--t13);
    font-weight: 600;
    pointer-events: none;
  }
  @media (hover: hover) {
    .round:hover { background: #ffffff29; }
    .slider:hover .track { height: 12px; }
  }

  .captions {
    position: absolute;
    inset: auto 5% max(5%, 24px);
    margin: 0;
    text-align: center;
    white-space: pre-line;
    font-size: clamp(18px, 2.7vw, 46px);
    font-weight: 500;
    line-height: 1.3;
    text-shadow: 0 1px 2px #000, 0 0 4px #000, 0 2px 10px #000c;
    pointer-events: none;
    transition: transform 220ms var(--ease);
  }
  .bars .captions { transform: translateY(-104px); }

  .panel {
    position: absolute;
    right: 16px;
    bottom: 118px;
    width: min(400px, calc(100% - 32px));
    max-height: min(480px, calc(100% - 134px));
    display: flex;
    flex-direction: column;
    overflow: hidden;
    background: #111114fc;
    border: 1px solid #ffffff1f;
    border-radius: 14px;
    cursor: default;
    animation: rise 160ms var(--ease);
  }
  @keyframes rise { from { opacity: 0; transform: translateY(6px); } }
  .heading { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 8px 8px 20px; }
  .heading h2 { font-size: var(--t14); }
  ul { list-style: none; margin: 0; padding: 0 8px 8px; overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; }
  li button {
    width: 100%;
    min-height: 44px;
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 8px 12px;
    border: 0;
    border-radius: 10px;
    background: transparent;
    color: #ffffffd9;
    font-size: var(--t14);
    text-align: left;
    cursor: pointer;
  }
  li button:hover:not(:disabled) { background: #ffffff12; }
  li button[aria-pressed='true'] { background: #ffffff1f; color: #fff; font-weight: 600; }
  li button:focus-visible { outline-offset: -2px; }
  li button:disabled { color: #ffffff8c; cursor: not-allowed; }
  .tick { flex: none; width: 16px; height: 16px; }
  .label { min-width: 0; overflow-wrap: anywhere; line-height: 1.4; }
  .label small { display: block; color: #b9b9c2; font-size: var(--t13); font-weight: 400; }

  .error {
    position: absolute;
    inset: 0;
    margin: auto;
    width: min(420px, calc(100% - 48px));
    height: fit-content;
    display: grid;
    gap: 16px;
    justify-items: center;
    text-align: center;
    font-size: var(--t16);
    text-wrap: balance;
  }
  .retry { height: 40px; padding: 0 20px; border: 0; border-radius: 10px; background: #fff; color: #000; font-weight: 600; cursor: pointer; }
  .retry:hover { background: #e8e8ec; }

  /* Appears late, so a quick seek doesn't flash it. */
  .spinner {
    position: absolute;
    inset: 0;
    margin: auto;
    width: 44px;
    height: 44px;
    border: 3px solid #ffffff33;
    border-top-color: #fff;
    border-radius: 50%;
    pointer-events: none;
    animation: spin 900ms linear infinite, appear 200ms 350ms backwards;
  }
  @keyframes spin { to { rotate: 1turn; } }
  @keyframes appear { from { opacity: 0; } }

  @media (max-width: 640px) {
    .player { --pad: 16px; }
    header { padding-inline: 8px; }
    .title strong { font-size: var(--t16); }
    .controls { flex-wrap: wrap; justify-content: space-between; gap: 0; }
    .time { order: -1; flex: 0 0 100%; padding: 0 10px; font-size: var(--t14); }
    .wide { display: none; }
    .round { width: 40px; }
    .bars .captions { transform: translateY(-120px); }
    .panel { bottom: 136px; max-height: calc(100% - 152px); }
  }
  @media (max-height: 480px) {
    .panel { bottom: 16px; max-height: calc(100% - 32px); }
  }
</style>
