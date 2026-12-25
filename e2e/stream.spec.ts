import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { open, addProvider, PORTS, WORK } from './helpers';

test('stream, seek and switch files without changing the download selection', async ({ page }) => {
  const errors = await open(page);
  await addProvider(page, { name: 'Video', port: PORTS.full });
  await page.locator('input[type=file][accept*=nzb]').setInputFiles(join(WORK, 'mock', 'video.nzb'));
  await page.getByLabel('All files').uncheck();
  await page.getByRole('button', { name: 'Stream 01.webm' }).click();
  const video = page.locator('video');
  const time = () => video.evaluate((v: HTMLVideoElement) => v.currentTime);
  await expect.poll(time).toBeGreaterThan(0);
  const file = readFileSync(join(WORK, 'fixtures', 'video', '01.webm'));
  const range = await video.evaluate(async (v: HTMLVideoElement) => {
    const res = await fetch(v.src, { headers: { Range: 'bytes=524270-524310' } });
    return [res.status, res.headers.get('content-range'), [...new Uint8Array(await res.arrayBuffer())]];
  });
  expect(range).toEqual([206, 'bytes 524270-524310/' + file.length, [...file.subarray(524270, 524311)]]);
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await expect.poll(time).toBeGreaterThan(10);
  await page.getByRole('button', { name: /Files ·/ }).click();
  await page.getByRole('navigation', { name: 'Videos in this NZB' }).getByText('02.mkv').click();
  await expect(video).toHaveAttribute('src', /\.mkv\?/);
  await expect.poll(time).toBeGreaterThan(0);
  await page.getByRole('button', { name: /Next/ }).click();
  await expect(video).toHaveAttribute('src', /\.mp4\?/);
  await expect.poll(time).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close player' }).click();
  await expect(page.getByLabel('All files')).not.toBeChecked();
  expect(errors).toEqual([]);
});
