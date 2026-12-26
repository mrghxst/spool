import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { open, addProvider, PORTS, WORK } from './helpers';

const time = (page: Page) => page.locator('video').evaluate((v: HTMLVideoElement) => v.currentTime);

async function start(page: Page, name: string) {
  const errors = await open(page);
  await addProvider(page, { name: 'Video', port: PORTS.full });
  await page.locator('input[type=file][accept*=nzb]').setInputFiles(join(WORK, 'mock', 'video.nzb'));
  await page.getByLabel('All files').uncheck();
  await page.getByRole('button', { name: `Stream ${name}` }).click();
  await expect.poll(() => time(page)).toBeGreaterThan(0);
  return errors;
}

/** The loudest frequency playing now, in Hz. */
const tone = (page: Page) => page.locator('video').evaluate(async (v: HTMLVideoElement & { heard?: AnalyserNode }) => {
  if (!v.heard) {
    const context = new AudioContext();
    v.heard = context.createAnalyser();
    context.createMediaElementSource(v).connect(v.heard);
  }
  const levels = new Uint8Array(v.heard.frequencyBinCount);
  v.heard.getByteFrequencyData(levels);
  const peak = levels.reduce((best, level, i) => (level > levels[best] ? i : best), 0);
  return Math.round((peak * v.heard.context.sampleRate) / v.heard.fftSize);
});

test('stream, seek and switch files without changing the download selection', async ({ page }) => {
  const errors = await start(page, '01.webm');
  const video = page.locator('video');
  await expect(video).not.toHaveAttribute('controls');
  const file = readFileSync(join(WORK, 'fixtures', 'video', '01.webm'));
  const range = await video.evaluate(async (v: HTMLVideoElement) => {
    const res = await fetch(v.src, { headers: { Range: 'bytes=524270-524310' } });
    return [res.status, res.headers.get('content-range'), [...new Uint8Array(await res.arrayBuffer())]];
  });
  expect(range).toEqual([206, 'bytes 524270-524310/' + file.length, [...file.subarray(524270, 524311)]]);
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await expect.poll(() => time(page)).toBeGreaterThan(10);
  await page.getByRole('button', { name: 'Files' }).click();
  await page.getByRole('region', { name: 'Videos in this NZB' }).getByText('02.mkv').click();
  await expect(video).toHaveAttribute('src', /\.mkv\?/);
  await expect.poll(() => time(page)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Next video' }).click();
  await expect(video).toHaveAttribute('src', /\.mp4\?/);
  await expect.poll(() => time(page)).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close player' }).click();
  await expect(page.getByLabel('All files')).not.toBeChecked();
  expect(errors).toEqual([]);
});

for (const name of ['02.mkv', '03.mp4']) {
  test(`choose audio and subtitles in ${name}`, async ({ page }) => {
    const errors = await start(page, name);
    await expect.poll(async () => Math.abs((await tone(page)) - 300)).toBeLessThan(100);

    await page.getByRole('button', { name: 'Subtitles' }).click();
    await page.getByRole('region', { name: 'Subtitles' }).getByRole('button', { name: 'English' }).click();
    await expect(page.getByText('First line')).toBeVisible();

    const before = await time(page);
    await page.getByRole('button', { name: 'Audio' }).click();
    const audio = page.getByRole('region', { name: 'Audio' });
    if (name.endsWith('mkv')) await expect(audio.getByRole('button', { name: /French.*Not supported/ })).toBeDisabled();
    await audio.getByRole('button', { name: 'German' }).click();
    await expect.poll(() => tone(page)).toBeGreaterThan(2500);
    expect(await time(page)).toBeGreaterThanOrEqual(before);

    // Subtitles go on after a seek, and turn off.
    await page.getByRole('slider', { name: 'Position' }).fill('21');
    await expect(page.getByText('Second line')).toBeVisible();
    await page.getByRole('button', { name: 'Subtitles' }).click();
    await page.getByRole('button', { name: 'Off' }).click();
    await expect(page.getByText('Second line')).toBeHidden();
    expect(errors).toEqual([]);
  });
}

test('player keys and hiding controls', async ({ page }) => {
  await start(page, '01.webm');
  const video = page.locator('video');
  const paused = () => video.evaluate((v: HTMLVideoElement) => v.paused);
  await page.keyboard.press('ArrowRight');
  await expect.poll(() => time(page)).toBeGreaterThan(10);
  // Controls leave while it plays, and stay while it is paused.
  await expect(page.locator('.player.bars')).toHaveCount(0);
  await page.keyboard.press('k');
  await expect.poll(paused).toBe(true);
  await page.waitForTimeout(3300);
  await expect(page.locator('.player.bars')).toHaveCount(1);
  await page.keyboard.press('m');
  await expect(page.getByRole('button', { name: 'Unmute' })).toBeVisible();
  // Escape closes the menu first, then the player.
  await page.getByRole('button', { name: 'Files' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Videos in this NZB' })).toHaveCount(0);
  await expect(video).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(video).toHaveCount(0);
});
