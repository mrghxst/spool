<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import { app, decodeTestCa } from '../state.svelte';
  import { formatBytes } from '../core/format';
  import { stream } from '../stream';
  import type { JobFileSummary } from '../types';

  let { jobId, videos, initial, close }: {
    jobId: string; videos: JobFileSummary[]; initial: number; close: () => void;
  } = $props();
  let dialog: HTMLDialogElement;
  let video: HTMLVideoElement;
  let index = $state(untrack(() => videos.findIndex(f => f.idx === initial)));
  let list = $state(false);
  let error = $state('');
  let status = $state('');
  let session: AbortController | undefined;
  const current = $derived(videos[index]);
  const mkv = $derived(/\.mkv$/i.test(current.name));
  const chromium = /Chrome\/|Chromium\/|Edg\//.test(navigator.userAgent);

  onMount(() => {
    const modal = dialog;
    const media = video;
    modal.showModal();
    void play(index);
    return () => {
      session?.abort();
      media.removeAttribute('src');
      media.load();
      modal.close();
    };
  });

  async function play(i: number) {
    session?.abort();
    const controller = session = new AbortController();
    const { signal } = controller;
    index = i;
    list = false;
    error = '';
    status = 'Connecting…';
    video.removeAttribute('src');
    video.load();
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
      const url = await stream(ids, current.name.split('.').pop()!.toLowerCase(), providers,
        app.settings.relay, decodeTestCa(), signal, fail);
      signal.throwIfAborted();
      video.addEventListener('error', () => fail('Cannot play this format or track. Try Edge or download the file.'), { signal });
      video.src = url;
      status = 'Buffering…';
      await video.play();
    } catch (e) {
      if (signal.aborted) return;
      if ((e as Error).name === 'NotAllowedError') status = '';
      else fail((e as Error).message);
    }
  }

  function skip(seconds: number) {
    if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + seconds));
  }
</script>

<dialog bind:this={dialog} aria-label="Video player" oncancel={close}>
  <header>
    <button onclick={close} aria-label="Close player">← Back</button>
    <strong title={current.name}>{current.name}</strong>
    {#if videos.length > 1}
      <button aria-expanded={list} onclick={() => list = !list}>Files · {index + 1}/{videos.length}</button>
    {/if}
  </header>
  <div class="stage">
    <!-- svelte-ignore a11y_media_has_caption (the user's media supplies its own tracks) -->
    <video bind:this={video} controls playsinline aria-label={current.name}
      onwaiting={() => status = 'Buffering…'} oncanplay={() => status = ''} onplaying={() => status = ''}></video>
    {#if error}
      <div class="message" role="alert">{error} <button onclick={() => play(index)}>Retry</button></div>
    {:else if status}
      <div class="message" role="status">{status}</div>
    {/if}
    {#if list}
      <nav aria-label="Videos in this NZB">
        {#each videos as file, i (file.idx)}
          <button aria-current={i === index} onclick={() => i === index ? list = false : play(i)}>
            <span class="mono">{i === index ? '▶' : String(i + 1).padStart(2, '0')}</span>
            <span>{file.name}</span><small>{formatBytes(file.bytes)}</small>
          </button>
        {/each}
      </nav>
    {/if}
  </div>
  <footer>
    <small>Direct play</small>
    <button onclick={() => skip(-10)} aria-label="Back 10 seconds">−10 s</button>
    <button onclick={() => skip(10)} aria-label="Forward 10 seconds">+10 s</button>
    {#if index + 1 < videos.length}<button onclick={() => play(index + 1)}>Next →</button>{/if}
  </footer>
  {#if mkv}
    <p>{chromium ? 'MKV audio and video support depends on your device.' : 'MKV may not play in Firefox or Safari. Try desktop Edge or Chrome.'}</p>
  {/if}
</dialog>

<style>
  dialog {
    background: #111113;
    color: #fafafa;
    color-scheme: dark;
    width: min(1100px, 96vw);
    max-width: none;
    border: 1px solid #ffffff20;
    border-radius: 14px;
    padding: 0;
    box-shadow: 0 32px 90px #0008;
  }
  dialog::backdrop { background: #050506db; }
  header, footer { display: flex; align-items: center; gap: 8px; padding: 10px; }
  strong { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
  button {
    white-space: nowrap;
    color: inherit;
    font: inherit;
    background: transparent;
    border: 0;
    border-radius: 7px;
    padding: 9px 12px;
    cursor: pointer;
  }
  button:hover, button[aria-expanded=true], button[aria-current=true] { background: #ffffff17; }
  .stage { position: relative; background: black; }
  video { width: 100%; aspect-ratio: 16/9; max-height: 68dvh; display: block; }
  .message { position: absolute; inset: 38% 5% auto; text-align: center; pointer-events: none; }
  .message button { pointer-events: auto; background: #333; }
  nav {
    position: absolute;
    inset: 8px 8px auto auto;
    max-height: calc(100% - 16px);
    width: min(430px, 95%);
    overflow: auto;
    background: #19191bf5;
    border: 1px solid #ffffff20;
    border-radius: 10px;
    padding: 6px;
  }
  nav button { display: grid; grid-template-columns: 24px 1fr auto; align-items: center; gap: 8px;
    text-align: left; white-space: normal; overflow-wrap: anywhere; width: 100%; }
  small, .mono { color: #bcbcc4; white-space: nowrap; }
  footer small { margin-right: auto; padding-left: 10px; }
  p { padding: 0 20px 14px; color: #fcd34d; font-size: var(--t13); }
  @media (max-width: 480px) {
    button { padding: 9px 6px; }
    header, footer { gap: 4px; }
  }
</style>
