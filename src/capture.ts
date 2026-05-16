import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import type { InteractiveNode, Landmark } from '../shared/dom-types.ts';

/**
 * Headless page snapshot used at /v1/plan time. Captures:
 *   - PNG screenshot (1280×720 @ 2x)
 *   - List of currently-visible interactive elements (buttons, links,
 *     inputs, anything with role= or aria-haspopup= or data-testid=)
 *   - Text landmarks (headings, badge-ish elements) for orientation
 *
 * Runs inside the customer's CI runner (the only place the preview
 * deploy is reachable). The output ships to the service as part of
 * the PlanRequest payload, where the planner uses it as visual +
 * structural grounding alongside the diff.
 */

export interface PageCapture {
  screenshot: Buffer;
  interactive: InteractiveNode[];
  landmarks: Landmark[];
}

export async function capturePage(url: string, storageStateAbs: string | undefined): Promise<PageCapture> {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext({
    storageState: storageStateAbs && existsSync(storageStateAbs) ? storageStateAbs : undefined,
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 2,
  });
  const page = await ctx.newPage();
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForLoadState('networkidle').catch(() => {});

  const screenshot = await page.screenshot({ type: 'png', fullPage: false });

  const interactive = (await page.evaluate(() => {
    const out: InteractiveNode[] = [];
    const sel =
      'button, a, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="switch"], [role="tab"], [role="combobox"], [aria-haspopup], [data-testid]';
    document.querySelectorAll(sel).forEach((n) => {
      const el = n as HTMLElement;
      const r = el.getBoundingClientRect();
      if (r.y < -100 || r.y > 820) return;
      out.push({
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role'),
        ariaLabel: el.getAttribute('aria-label'),
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
        visible: r.width > 0 && r.height > 0,
        type: el.getAttribute('type'),
        ariaHaspopup: el.getAttribute('aria-haspopup'),
        rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      });
    });
    return out;
  })) as InteractiveNode[];

  const landmarks = (await page.evaluate(() => {
    const out: Landmark[] = [];
    document.querySelectorAll('h1, h2, h3, [class*="badge"], [class*="Pill"]').forEach((n) => {
      const el = n as HTMLElement;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return;
      if (r.y < -100 || r.y > 820) return;
      out.push({
        tag: el.tagName.toLowerCase(),
        text: (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80),
        rect: { x: Math.round(r.x), y: Math.round(r.y) },
      });
    });
    return out;
  })) as Landmark[];

  await browser.close();
  return { screenshot, interactive, landmarks };
}
