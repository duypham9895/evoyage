import { test, expect } from 'playwright/test';
import { mockAPIs, navigateToPlan, completeTripPlan } from './helpers/app';

test.describe('F7: Share Trip — Link + QR + Image', () => {
  test.beforeEach(async ({ page }) => {
    await mockAPIs(page);
    await navigateToPlan(page);
  });

  test('opens share modal with copy link and download options', async ({ page, isMobile }) => {
    // Complete a trip plan first (handles desktop/mobile tab flow)
    await completeTripPlan(page, isMobile);

    // Click Share button (Vietnamese: "Chia sẻ")
    const shareButton = page.locator('button:has-text("Share"), button:has-text("Chia sẻ"), button[aria-label*="hare"]').first();
    await shareButton.waitFor({ state: 'visible', timeout: 10_000 });
    await shareButton.click();

    // Verify share modal opened — wait for "Sao chép liên kết" (Copy link) button
    // This is the most reliable indicator the modal is fully rendered
    const copyButton = page.locator('button:has-text("Sao chép liên kết"), button:has-text("Copy link")').first();
    await expect(copyButton).toBeVisible({ timeout: 10_000 });

    // Verify download option exists (Vietnamese: "Tải ảnh PNG")
    const downloadOption = page.locator('button:has-text("Tải ảnh PNG"), button:has-text("Save as PNG")').first();
    await expect(downloadOption).toBeVisible();

    // Generate share card PNG and verify non-blank pixel content across browsers (#261, #262)
    await downloadOption.click();
    const previewImg = page.locator('img[alt="Trip share card"]');
    await expect(previewImg).toBeVisible({ timeout: 10_000 });

    const stats = await previewImg.evaluate(async (img: HTMLImageElement) => {
      if (!img.complete) {
        await new Promise<void>((resolve, reject) => {
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('Preview image failed to load'));
        });
      }
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2d context unavailable');
      ctx.drawImage(img, 0, 0);
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0;
      let nonBgPixels = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i]!;
        const g = data[i + 1]!;
        const b = data[i + 2]!;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (g < minG) minG = g;
        if (g > maxG) maxG = g;
        if (b < minB) minB = b;
        if (b > maxB) maxB = b;
        if (Math.abs(r - 13) + Math.abs(g - 17) + Math.abs(b - 23) > 30) {
          nonBgPixels++;
        }
      }
      return { width: canvas.width, height: canvas.height, minR, maxR, minG, maxG, minB, maxB, nonBgPixels };
    });

    expect(stats.width).toBe(2400);
    expect(stats.height).toBe(1260);
    expect(stats.maxR - stats.minR).toBeGreaterThan(100);
    expect(stats.maxG - stats.minG).toBeGreaterThan(100);
    expect(stats.maxB - stats.minB).toBeGreaterThan(100);
    expect(stats.nonBgPixels).toBeGreaterThan(5000);
  });
});
