import { join } from 'node:path';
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
  await page.getByRole('button', { name: 'Forward 10 seconds' }).click();
  await expect.poll(time).toBeGreaterThan(10);
  await page.getByRole('button', { name: /Files ·/ }).click();
  await page.getByRole('navigation', { name: 'Videos in this NZB' }).getByText('02.mkv').click();
  await expect(video).toHaveAttribute('src', /\.mkv\?/);
  await expect.poll(time).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Close player' }).click();
  await expect(page.getByLabel('All files')).not.toBeChecked();
  expect(errors).toEqual([]);
});
