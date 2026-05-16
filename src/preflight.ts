import { chromium, type Page, type Locator } from 'playwright';
import { resolve } from 'node:path';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import type { Flow, Selector, FailureType } from '../shared/flow.schema.ts';
import { captureDomSnapshot, type DomSnapshot } from './dom-snapshot.ts';

export interface PreflightResult {
  ok: boolean;
  failedStep?: number;
  failureType?: FailureType;
  failureDetail?: string;
  failureScreenshotPath?: string;
  failureDomSnapshot?: DomSnapshot;
}

export interface PreflightInput {
  flow: Flow;
  storageStatePath?: string;
  repoRoot: string;
  failureScreenshotDir: string;
}

export async function preflight(input: PreflightInput): Promise<PreflightResult> {
  const { flow } = input;
  const browser = await chromium.launch({ headless: true });
  const ssAbs = input.storageStatePath
    ? resolve(input.repoRoot, input.storageStatePath)
    : flow.auth?.storageState
      ? resolve(input.repoRoot, flow.auth.storageState)
      : undefined;
  const ctx = await browser.newContext({
    storageState: ssAbs && existsSync(ssAbs) ? ssAbs : undefined,
    viewport: flow.viewport,
  });
  const page = await ctx.newPage();

  try {
    for (const [i, step] of flow.steps.entries()) {
      try {
        if (step.action === 'navigate') {
          if (!step.url.startsWith('/') && !step.url.startsWith('http')) {
            return await fail(page, i, 'invalid_url', `navigate.url must be a relative path starting with "/" — got "${step.url}"`, input);
          }
          const fullUrl = step.url.startsWith('http') ? step.url : flow.appUrl + step.url;
          await page.goto(fullUrl, { waitUntil: 'domcontentloaded' });
          if (step.waitFor) {
            const ok = await selectorExists(page, step.waitFor, 8_000);
            if (!ok) return await fail(page, i, 'selector_miss', `waitFor selector did not resolve after navigate to ${step.url}: ${describe(step.waitFor)}`, input);
          }
        } else if (step.action === 'click') {
          const ok = await selectorExists(page, step.target, 5_000);
          if (!ok) return await fail(page, i, 'selector_miss', `click target did not resolve: ${describe(step.target)}`, input);
          const loc = resolveLocator(page, step.target);
          await loc.click({ timeout: 5_000 }).catch((err) => {
            throw err;
          });
          if (step.waitFor) {
            const ok2 = await selectorExists(page, step.waitFor, 8_000);
            if (!ok2) return await fail(page, i, 'selector_miss', `post-click waitFor did not resolve: ${describe(step.waitFor)}`, input);
          }
        } else {
          const ok = await selectorExists(page, step.target, 5_000);
          if (!ok) return await fail(page, i, 'selector_miss', `${step.action} target did not resolve: ${describe(step.target)}`, input);
        }
      } catch (err) {
        const msg = (err as Error).message ?? String(err);
        const type: FailureType = /click.*intercept/i.test(msg) ? 'click_intercepted' : 'timeout';
        return await fail(page, i, type, msg.split('\n')[0], input);
      }
    }
    return { ok: true };
  } finally {
    await browser.close().catch(() => {});
  }
}

async function fail(
  page: Page,
  index: number,
  type: FailureType,
  detail: string,
  input: PreflightInput,
): Promise<PreflightResult> {
  let screenshotPath: string | undefined;
  let domSnapshot: DomSnapshot | undefined;
  try {
    mkdirSync(input.failureScreenshotDir, { recursive: true });
    const path = resolve(input.failureScreenshotDir, `preflight-fail-step-${index}.png`);
    const buf = await page.screenshot({ type: 'png', fullPage: false });
    writeFileSync(path, buf);
    screenshotPath = path;
  } catch {}
  try {
    domSnapshot = await captureDomSnapshot(page);
  } catch {}
  return {
    ok: false,
    failedStep: index,
    failureType: type,
    failureDetail: detail,
    failureScreenshotPath: screenshotPath,
    failureDomSnapshot: domSnapshot,
  };
}

function resolveLocator(page: Page, sel: Selector): Locator {
  if ('role' in sel) {
    return page.getByRole(sel.role as Parameters<Page['getByRole']>[0], sel.name ? { name: sel.name } : undefined).first();
  }
  if ('text' in sel) return page.getByText(sel.text, { exact: false }).first();
  return page.locator(sel.selector).first();
}

async function selectorExists(page: Page, sel: Selector, timeout: number): Promise<boolean> {
  const loc = resolveLocator(page, sel);
  try {
    await loc.waitFor({ state: 'visible', timeout });
    return true;
  } catch {
    if ('text' in sel && sel.fallbackSelector) {
      try {
        await page.locator(sel.fallbackSelector).first().waitFor({ state: 'visible', timeout: 2_000 });
        return true;
      } catch {}
    }
    return false;
  }
}

function describe(sel: Selector): string {
  if ('role' in sel) return `{role: "${sel.role}"${sel.name ? `, name: "${sel.name}"` : ''}}`;
  if ('text' in sel) return `{text: "${sel.text}"}`;
  return `{selector: "${sel.selector}"}`;
}
