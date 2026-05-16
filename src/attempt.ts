import { chromium, type Page, type Locator } from 'playwright';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Flow, Selector, Step, StepResult, FailureType, AttemptRecord } from '../shared/flow.schema.ts';
import { OVERLAY_INIT_SCRIPT } from './overlay.ts';
import { captureDomSnapshot, type DomSnapshot } from './dom-snapshot.ts';

export interface AttemptInput {
  attemptN: number;
  flow: Flow;
  storageStatePath?: string;
  repoRoot: string;
  outputDir: string;
  recordingBaseName: string;
  llmCostUsd: number;
}

export type AttemptOutput = AttemptRecord;

export async function attempt(input: AttemptInput): Promise<AttemptOutput> {
  const startedAt = new Date().toISOString();
  const { flow } = input;

  mkdirSync(input.outputDir, { recursive: true });
  const tmpDir = resolve(input.outputDir, `_tmp-attempt-${input.attemptN}`);
  if (existsSync(tmpDir)) rmSync(tmpDir, { recursive: true, force: true });
  mkdirSync(tmpDir, { recursive: true });

  const browser = await chromium.launch({
    headless: true,
    args: ['--host-resolver-rules=MAP partners.localhost 127.0.0.1, MAP api.localhost 127.0.0.1, MAP admin.localhost 127.0.0.1'],
  });

  const ssAbs = input.storageStatePath
    ? resolve(input.repoRoot, input.storageStatePath)
    : flow.auth?.storageState
      ? resolve(input.repoRoot, flow.auth.storageState)
      : undefined;
  const ssExists = ssAbs ? existsSync(ssAbs) : false;
  const context = await browser.newContext({
    viewport: flow.viewport,
    deviceScaleFactor: 2,
    recordVideo: { dir: tmpDir, size: flow.viewport },
    storageState: ssAbs && ssExists ? ssAbs : undefined,
  });
  await context.addInitScript(OVERLAY_INIT_SCRIPT);

  const page = await context.newPage();

  const stepLog: StepResult[] = [];
  let firstFailure: { index: number; type: FailureType; detail: string } | null = null;
  let failureScreenshotPath: string | undefined;
  let failureDomSnapshot: DomSnapshot | undefined;

  for (const [i, step] of flow.steps.entries()) {
    const tier = selectorTier(step);
    try {
      await runStep(page, flow, step, i);
      stepLog.push({ index: i, action: step.action, ok: true, selectorTier: tier });
    } catch (err) {
      const msg = (err as Error).message ?? String(err);
      const type = classifyFailure(msg);
      // Build a richer detail that names the selector that failed — Playwright's
      // first line drops it (e.g. "Timeout 5000ms exceeded.") so we re-attach the
      // step's intended target for the planner's benefit on replan.
      const targetDescr = describeStepTarget(step);
      const detail = `step ${i} ${step.action}${targetDescr ? ` on ${targetDescr}` : ''} — ${msg.split('\n')[0]}`;
      stepLog.push({ index: i, action: step.action, ok: false, selectorTier: tier, error: detail });
      if (!firstFailure) firstFailure = { index: i, type, detail };
      // Capture page state at failure moment so replan has a structured
      // handle on what's actually on screen — not just the failure string.
      try {
        const path = resolve(input.outputDir, `${input.recordingBaseName}-attempt-${input.attemptN}-fail-step-${i}.png`);
        const buf = await page.screenshot({ type: 'png', fullPage: false });
        writeFileSync(path, buf);
        failureScreenshotPath = path;
      } catch {}
      try {
        failureDomSnapshot = await captureDomSnapshot(page);
      } catch {}
      break;
    }
  }

  await page.evaluate(() => (window as Window & { __rc?: { hideCaption?: () => void } }).__rc?.hideCaption?.()).catch(() => {});
  await page.waitForTimeout(400);
  await page.close();
  await context.close();
  await browser.close();

  let recordingPath: string | undefined;
  const files = readdirSync(tmpDir).filter((f) => f.endsWith('.webm'));
  if (files.length) {
    const latest = files.sort().reverse()[0];
    const dest = resolve(input.outputDir, `${input.recordingBaseName}-attempt-${input.attemptN}.webm`);
    if (existsSync(dest)) rmSync(dest);
    renameSync(resolve(tmpDir, latest), dest);
    recordingPath = dest;
  }
  rmSync(tmpDir, { recursive: true, force: true });

  const quality = computeQuality(stepLog);

  return {
    attemptN: input.attemptN,
    plan: flow,
    preflight: { passed: true },
    recordingPath,
    stepLog,
    quality,
    failureType: firstFailure?.type,
    failureDetail: firstFailure?.detail,
    failureScreenshotPath,
    failureDomSnapshot,
    llmCostUsd: input.llmCostUsd,
    startedAt,
    completedAt: new Date().toISOString(),
  };
}

async function runStep(page: Page, flow: Flow, step: Step, i: number): Promise<void> {
  if (step.action === 'navigate') {
    const fullUrl = step.url.startsWith('http') ? step.url : flow.appUrl + step.url;
    await page.goto(fullUrl, { waitUntil: 'domcontentloaded' });
    await waitForSelector(page, step.waitFor);
    await showCaption(page, step.narration);
    await page.waitForTimeout(step.settleMs ?? 500);
    return;
  }
  if (step.action === 'highlight') {
    const loc = resolveLocator(page, step.target);
    await loc.waitFor({ state: 'visible', timeout: 5_000 });
    await smoothMoveTo(page, loc);
    await highlight(page, loc);
    await showCaption(page, step.narration);
    await page.waitForTimeout(step.holdMs ?? 1_500);
    await unhighlight(page, loc);
    return;
  }
  if (step.action === 'click') {
    const loc = resolveLocator(page, step.target);
    await loc.waitFor({ state: 'visible', timeout: 5_000 });
    await smoothMoveTo(page, loc);
    await showCaption(page, step.narration);
    await page.waitForTimeout(200);
    await loc.click();
    await waitForSelector(page, step.waitFor);
    await page.waitForTimeout(step.settleMs ?? 500);
    return;
  }
  if (step.action === 'zoom') {
    const loc = resolveLocator(page, step.target);
    await loc.waitFor({ state: 'visible', timeout: 5_000 });
    await smoothMoveTo(page, loc);
    const scale = step.scale ?? 1.6;
    await loc.evaluate((el, s) => (window as Window & { __rc?: { zoomTo?: (el: Element, scale: number, duration: number) => void } }).__rc?.zoomTo?.(el, s, 700), scale);
    await showCaption(page, step.narration);
    await page.waitForTimeout(step.holdMs ?? 1_800);
    await page.evaluate(() => (window as Window & { __rc?: { zoomOut?: (duration: number) => void } }).__rc?.zoomOut?.(600));
    await page.waitForTimeout(700);
  }
}

function resolveLocator(page: Page, sel: Selector): Locator {
  if ('role' in sel) {
    return page.getByRole(sel.role as Parameters<Page['getByRole']>[0], sel.name ? { name: sel.name } : undefined).first();
  }
  if ('text' in sel) return page.getByText(sel.text, { exact: false }).first();
  return page.locator(sel.selector).first();
}

async function waitForSelector(page: Page, sel: Selector | undefined, timeout = 10_000) {
  if (!sel) return;
  const loc = resolveLocator(page, sel);
  try {
    await loc.waitFor({ state: 'visible', timeout });
  } catch (err) {
    if ('text' in sel && sel.fallbackSelector) {
      await page.locator(sel.fallbackSelector).first().waitFor({ state: 'visible', timeout });
      return;
    }
    throw err;
  }
}

async function smoothMoveTo(page: Page, locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) return;
  const x = Math.round(box.x + box.width / 2);
  const y = Math.round(box.y + box.height / 2);
  await page.evaluate(
    ([x, y]) => (window as Window & { __rc?: { setCursor?: (x: number, y: number) => void } }).__rc?.setCursor?.(x, y),
    [x, y],
  );
  await page.waitForTimeout(650);
}

async function showCaption(page: Page, text?: string) {
  if (!text) return;
  await page.evaluate(
    (t) => (window as Window & { __rc?: { caption?: (t: string) => void } }).__rc?.caption?.(t),
    text,
  );
}

async function highlight(page: Page, locator: Locator) {
  await locator.evaluate(
    (el) => (window as Window & { __rc?: { highlight?: (el: Element) => void } }).__rc?.highlight?.(el),
  );
}

async function unhighlight(page: Page, locator: Locator) {
  await locator
    .evaluate(
      (el) => (window as Window & { __rc?: { unhighlight?: (el: Element) => void } }).__rc?.unhighlight?.(el),
    )
    .catch(() => {});
}

function describeStepTarget(step: Step): string | undefined {
  const sel = step.action === 'navigate' ? step.waitFor : step.target;
  if (!sel) return step.action === 'navigate' ? `url=${step.url}` : undefined;
  if ('role' in sel) return `{role:"${sel.role}"${sel.name ? `,name:"${sel.name}"` : ''}}`;
  if ('text' in sel) return `{text:"${sel.text}"}`;
  return `{selector:"${sel.selector}"}`;
}

function selectorTier(step: Step): StepResult['selectorTier'] {
  const sel: Selector | undefined = step.action === 'navigate' ? step.waitFor : step.target;
  if (!sel) return 'role_name';
  if ('role' in sel) return 'role_name';
  if ('text' in sel) return 'text';
  return 'css';
}

function classifyFailure(msg: string): FailureType {
  if (/click.*intercept|outside the viewport|element is not (clickable|stable)/i.test(msg)) return 'click_intercepted';
  if (/Timeout|exceeded|waiting for/i.test(msg)) {
    if (/locator.*resolved to 0|did not match any/i.test(msg)) return 'selector_miss';
    return 'timeout';
  }
  if (/Cannot navigate|invalid URL/i.test(msg)) return 'invalid_url';
  return 'selector_miss';
}

function computeQuality(stepLog: StepResult[]): number {
  if (!stepLog.length) return 0;
  const scores: number[] = stepLog.map((s) => {
    if (!s.ok) return 0;
    if (s.selectorTier === 'role_name') return 1.0;
    if (s.selectorTier === 'text') return 0.7;
    if (s.selectorTier === 'css') return 0.4;
    return 1.0;
  });
  return scores.reduce((a, b) => a + b, 0) / scores.length;
}
