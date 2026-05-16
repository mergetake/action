import type { Page } from 'playwright';
import type { InteractiveNode, Landmark, DomSnapshot } from '../shared/dom-types.ts';

export type { DomSnapshot };

/**
 * Capture a structured DOM snapshot from the current page state. Same
 * extractor used at plan-time in service/test/capture.ts; centralised here so
 * preflight + attempt failure paths can also use it without duplicating the
 * page.evaluate body.
 */
export async function captureDomSnapshot(page: Page): Promise<DomSnapshot> {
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

  return { interactive, landmarks };
}
