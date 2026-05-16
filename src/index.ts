import * as core from '@actions/core';
import { execSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { run as iterate } from './iteration.ts';
import { serviceHttpPlanner, type AuthMode } from './http-planner.ts';
import { uploadAndComplete } from './uploader.ts';

interface PrEvent {
  pull_request?: {
    number?: number;
    title?: string;
    body?: string;
    labels?: Array<{ name: string }>;
    base?: { sha?: string };
    head?: { sha?: string };
  };
  repository?: {
    id?: number;
    full_name?: string;
  };
}

function input(name: string, required = false, fallback = ''): string {
  const v = process.env[`INPUT_${name.toUpperCase().replace(/-/g, '_')}`] ?? '';
  if (!v && required) throw new Error(`Missing required input: ${name}`);
  return v || fallback;
}

function readPrDiff(repoRoot: string, baseSha: string): string {
  try {
    return execSync(`git -C "${repoRoot}" diff ${baseSha}...HEAD`, { encoding: 'utf-8' });
  } catch {
    return execSync(`git -C "${repoRoot}" diff HEAD~1`, { encoding: 'utf-8' });
  }
}

function changedFilesFromDiff(diff: string): string[] {
  const files = new Set<string>();
  for (const line of diff.split('\n')) {
    const m = line.match(/^diff --git a\/(\S+) b\/(\S+)/);
    if (m) files.add(m[2]);
  }
  return [...files];
}

function readPrEvent(): PrEvent | null {
  const path = process.env.GITHUB_EVENT_PATH;
  if (!path) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as PrEvent;
  } catch {
    return null;
  }
}

function resolveStorageStatePath(authMethod: string, authState: string, repoRoot: string): string | undefined {
  if (authMethod !== 'storage-state' || !authState) return undefined;
  const trimmed = authState.trim();
  if (trimmed.startsWith('{')) {
    const path = join(tmpdir(), `mergetake-storage-${Date.now()}.json`);
    writeFileSync(path, trimmed, { mode: 0o600 });
    return path;
  }
  return resolve(repoRoot, trimmed);
}

function pickAuthMode(): AuthMode {
  // Local-dev / eval path: explicit bearer wins if present. Production = OIDC.
  const bearer = input('bearer', false);
  if (bearer) return { mode: 'bearer', token: bearer };
  const audience = input('oidc-audience', false, 'https://mergetake.com');
  return {
    mode: 'oidc',
    getToken: async () => {
      try {
        return await core.getIDToken(audience);
      } catch (err) {
        throw new Error(
          `Could not mint OIDC token (audience=${audience}). ` +
            `Make sure the workflow has \`permissions: id-token: write\`. Cause: ${(err as Error).message}`,
        );
      }
    },
  };
}

async function main() {
  const repoRoot = process.env.GITHUB_WORKSPACE || process.cwd();
  const outDir = process.env.MERGETAKE_OUTPUT_DIR || join(repoRoot, 'mergetake-output');
  mkdirSync(outDir, { recursive: true });

  const serviceUrl = input('service-url', false, 'https://eye-service.fly.dev').replace(/\/$/, '');
  const appUrl = input('app-url', true);
  const targetUrl = input('target-url', false, '');
  const authMethod = input('auth', false, 'none');
  const authState = input('auth-state', false, '');
  const event = readPrEvent();
  const baseSha =
    input('base-sha', false) || event?.pull_request?.base?.sha || 'origin/main';
  const headSha = event?.pull_request?.head?.sha ?? 'HEAD';
  const prNumber = event?.pull_request?.number ?? null;
  const prTitle = event?.pull_request?.title ?? input('pr-title', false, '(no title)');
  const prBody = event?.pull_request?.body ?? input('pr-body', false, '');
  const prLabels = (event?.pull_request?.labels ?? []).map((l) => l.name);

  const repoFullName = event?.repository?.full_name ?? process.env.GITHUB_REPOSITORY ?? '';
  const githubRepoId = event?.repository?.id ? String(event.repository.id) : '0';

  if (!prNumber) {
    console.log('▶ MergeTake: not a pull_request event — nothing to do.');
    return;
  }

  console.log('▶ MergeTake action');
  console.log(`  service:  ${serviceUrl}`);
  console.log(`  repo:     ${repoFullName} (id=${githubRepoId})`);
  console.log(`  PR:       #${prNumber} — ${prTitle}`);
  console.log(`  app-url:  ${appUrl}`);
  console.log(`  auth:     ${authMethod}`);

  const diff = readPrDiff(repoRoot, baseSha);
  const changedFiles = changedFilesFromDiff(diff);
  console.log(`  diff:     ${diff.split('\n').length} lines, ${changedFiles.length} files`);

  const storageStatePath = resolveStorageStatePath(authMethod, authState, repoRoot);
  const suspectedPageUrl = targetUrl
    ? appUrl.replace(/\/$/, '') + (targetUrl.startsWith('/') ? targetUrl : `/${targetUrl}`)
    : appUrl;

  const auth = pickAuthMode();
  const planner = serviceHttpPlanner({
    serviceUrl,
    repoIdentity: { githubRepoId, fullName: repoFullName },
    prNumber,
    baseSha,
    headSha,
    auth,
    actionVersion: process.env.GITHUB_ACTION_REF ?? 'mergetake/action@local',
  });

  // Each iteration call returns the runId so we can later post /complete.
  let lastRunId: string | undefined;

  const result = await iterate({
    diff,
    prTitle,
    prBody,
    prLabels,
    changedFiles,
    appUrl,
    suspectedPageUrl,
    storageStatePath,
    repoRoot,
    outputDir: outDir,
    recordingBaseName: `pr-${prNumber}`,
    planner: async (input) => {
      const out = await planner(input);
      if (out.runId) lastRunId = out.runId;
      return out;
    },
    onComplete: async (res, runId) => {
      const id = runId ?? lastRunId;
      if (!id) {
        console.error('iteration.onComplete: no runId captured; skipping /complete');
        return;
      }
      await uploadAndComplete({ serviceUrl, auth, runId: id }, res);
    },
  });

  if (result.shipped && result.bestAttempt?.recordingPath) {
    console.log(`✔ Shipped attempt ${result.bestAttempt.attemptN} (quality ${result.bestAttempt.quality.toFixed(2)})`);
    console.log(`  total cost: $${result.totalLlmCostUsd.toFixed(4)} across ${result.iterationCount} attempts`);
  } else {
    console.log(`⚠ Not shipped: ${result.reason ?? 'unknown'}`);
  }

  if (process.env.GITHUB_OUTPUT && result.bestAttempt?.recordingPath) {
    writeFileSync(
      process.env.GITHUB_OUTPUT,
      `artifact-path=${outDir}\nrecording-path=${result.bestAttempt.recordingPath}\nshipped=${result.shipped}\n`,
      { flag: 'a' },
    );
  }
}

main().catch((err) => {
  console.error('MergeTake action failed:', err);
  // exit 0 so a single broken PR doesn't fail the whole workflow run for
  // the customer. The PR comment + run row will reflect the failure.
  process.exit(0);
});
