/**
 * End-to-end smoke test against the running Dub substrate.
 *
 *   ANTHROPIC_API_KEY=... pnpm exec tsx action/test/smoke.ts pr-11
 *   ANTHROPIC_API_KEY=... pnpm exec tsx action/test/smoke.ts pr-8
 *
 * Loads ANTHROPIC_API_KEY from repo-root .env if not in env.
 * Output: action/test/out/<pr>/recording-*.webm + metadata.json
 */

import { readFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run as iterate } from '../src/iteration.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..');

{
  const envPath = resolve(REPO_ROOT, '.env');
  if (existsSync(envPath) && !process.env.ANTHROPIC_API_KEY) {
    for (const line of readFileSync(envPath, 'utf-8').split('\n')) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m) continue;
      const [, k, v] = m;
      if (!process.env[k]) process.env[k] = v.replace(/^["']|["']$/g, '');
    }
  }
}

interface Fixture {
  prId: string;
  diffFile: string;
  changedFiles: string[];
  prTitle: string;
  prBody: string;
  appUrl: string;
  suspectedPageUrl: string;
  storageStatePath: string;
}

const FIXTURES: Record<string, Fixture> = {
  'pr-11': {
    prId: 'pr-11',
    diffFile: 'validation/synthetic-pr-11.diff',
    changedFiles: ['apps/web/lib/links/links-display.ts'],
    prTitle: 'Default link sort: Total clicks instead of Date created',
    prBody:
      "Reorder `linksSortOptions` so 'Total clicks' is the first option. " +
      "The Sort menu defaults to the first option in the list, so this makes 'Total clicks' " +
      'the new default sort on the Links page. Higher-traffic links surface at the top.',
    appUrl: 'http://localhost:8888',
    suspectedPageUrl: 'http://localhost:8888/acme/links',
    storageStatePath: 'validation/storage-states/owner.json',
  },
  'pr-9': {
    prId: 'pr-9',
    diffFile: 'validation/synthetic-pr-9.diff',
    changedFiles: ['apps/web/app/app.dub.co/(dashboard)/[slug]/(ee)/settings/security/page-client.tsx'],
    prTitle: "Add 'Require 2FA for owners' workspace security toggle",
    prBody:
      'New workspace security setting: an admin can require all owners to enrol in 2FA before signing in. Toggle appears as a new card at the top of Security settings. Defaults to OFF.',
    appUrl: 'http://localhost:8888',
    suspectedPageUrl: 'http://localhost:8888/acme/settings/security',
    storageStatePath: 'validation/storage-states/owner.json',
  },
  'pr-8': {
    prId: 'pr-8',
    diffFile: 'validation/synthetic-pr-8.diff',
    changedFiles: ['apps/web/ui/links/links-container.tsx'],
    prTitle: "Add a 'Folder' filter chip above the links list",
    prBody:
      "Adds a small filter chip above the link list that lets you scope the view to a single folder. " +
      "Shows the currently-selected folder ('All folders' default) and opens a dropdown with workspace folders.",
    appUrl: 'http://localhost:8888',
    suspectedPageUrl: 'http://localhost:8888/acme/links',
    storageStatePath: 'validation/storage-states/owner.json',
  },
};

async function main() {
  const prId = process.argv[2];
  if (!prId || !FIXTURES[prId]) {
    console.error(`usage: tsx action/test/smoke.ts <${Object.keys(FIXTURES).join('|')}>`);
    process.exit(1);
  }
  if (!process.env.ANTHROPIC_API_KEY) {
    console.error('ANTHROPIC_API_KEY required (set in env or repo-root .env)');
    process.exit(1);
  }

  const fx = FIXTURES[prId];
  const diff = readFileSync(resolve(REPO_ROOT, fx.diffFile), 'utf-8');
  const outDir = resolve(__dirname, 'out', fx.prId);

  console.log(`▶ Smoke test: ${fx.prId}`);
  console.log(`  diff:    ${fx.diffFile}`);
  console.log(`  page:    ${fx.suspectedPageUrl}`);
  console.log(`  output:  ${outDir}\n`);

  const result = await iterate({
    diff,
    prTitle: fx.prTitle,
    prBody: fx.prBody,
    prLabels: ['releaseclip'],
    changedFiles: fx.changedFiles,
    appUrl: fx.appUrl,
    suspectedPageUrl: fx.suspectedPageUrl,
    storageStatePath: fx.storageStatePath,
    repoRoot: REPO_ROOT,
    outputDir: outDir,
    recordingBaseName: fx.prId,
  });

  console.log(`\n=== Result ===`);
  console.log(`shipped: ${result.shipped}${result.reason ? ` (${result.reason})` : ''}`);
  console.log(`iterations: ${result.iterationCount}`);
  console.log(`best quality: ${result.bestAttempt?.quality.toFixed(2) ?? 'n/a'}`);
  console.log(`total cost: $${result.totalLlmCostUsd.toFixed(4)}`);
  console.log(`elapsed: ${(result.totalElapsedMs / 1000).toFixed(1)}s`);
  if (result.bestAttempt?.recordingPath) {
    console.log(`recording: ${result.bestAttempt.recordingPath}`);
  }
  process.exit(result.shipped ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
