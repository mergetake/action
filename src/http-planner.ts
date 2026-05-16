import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Planner, PlannerInput, PlannerOutput } from './iteration.ts';
import type { Flow } from '../shared/flow.schema.ts';
import type { PlanRequest, PlanResponse, RunStatusResponse } from '../shared/wire.schema.ts';
import { capturePage } from './capture.ts';

/**
 * The customer-CI side of the planner. Captures the page locally,
 * POSTs /v1/plan with the multimodal payload, polls /v1/runs/:id
 * until the planner is done, returns the Flow back into the iteration
 * loop.
 *
 * Auth is pluggable so the same module covers two callers:
 *   - production GitHub Action → OIDC JWT minted via @actions/core
 *     (audience matches the service's GITHUB_OIDC_AUDIENCE)
 *   - service/test eval harness → static INGRESS_BEARER_TOKEN
 */

export type AuthMode =
  | { mode: 'bearer'; token: string }
  | { mode: 'oidc'; getToken: () => Promise<string> };

export interface ServicePlannerOpts {
  serviceUrl: string;
  repoIdentity: { githubRepoId: string; fullName: string };
  prNumber: number;
  baseSha?: string;
  headSha?: string;
  pollIntervalMs?: number;
  totalTimeoutMs?: number;
  auth: AuthMode;
  /** Stamped into PlanRequest.actionVersion for observability. */
  actionVersion?: string;
}

async function authHeader(auth: AuthMode): Promise<Record<string, string>> {
  if (auth.mode === 'bearer') return { authorization: `Bearer ${auth.token}` };
  const token = await auth.getToken();
  return { authorization: `Bearer ${token}` };
}

export function serviceHttpPlanner(opts: ServicePlannerOpts): Planner {
  const pollIntervalMs = opts.pollIntervalMs ?? 1500;
  const totalTimeoutMs = opts.totalTimeoutMs ?? 90_000;

  return async (input: PlannerInput): Promise<PlannerOutput> => {
    const t0 = Date.now();
    const ssAbs = input.storageStatePath ? resolve(input.repoRoot, input.storageStatePath) : undefined;
    const cap = await capturePage(input.suspectedPageUrl, ssAbs);

    const payload: PlanRequest = {
      repo: opts.repoIdentity,
      prNumber: opts.prNumber,
      baseSha: opts.baseSha ?? 'BASE',
      headSha: opts.headSha ?? 'HEAD',
      priorRunId: input.priorRunId,
      prTitle: input.prTitle,
      prBody: input.prBody,
      prLabels: input.prLabels ?? [],
      commitMessages: input.commitMessages ?? [],
      diff: input.diff,
      changedFiles: input.changedFiles,
      reverseImports: [],
      forwardImports: [],
      repoMap: '',
      appUrl: input.appUrl,
      suspectedPageUrl: input.suspectedPageUrl,
      storageStatePath: input.storageStatePath,
      screenshotBase64: cap.screenshot.toString('base64'),
      interactive: cap.interactive,
      landmarks: cap.landmarks,
      previousAttempt: input.previousAttempt
        ? {
            flow: input.previousAttempt.flow,
            failedStepIndex: input.previousAttempt.failedStepIndex,
            failedAction: input.previousAttempt.failedAction as 'navigate' | 'highlight' | 'click' | 'zoom',
            failureType: input.previousAttempt.failureType,
            failureDetail: input.previousAttempt.failureDetail,
            failureScreenshotBase64: input.previousAttempt.failureScreenshotPath
              ? readFileSync(resolve(input.repoRoot, input.previousAttempt.failureScreenshotPath)).toString('base64')
              : undefined,
            failureDomSnapshot: input.previousAttempt.failureDomSnapshot,
            qualityScore: input.previousAttempt.qualityScore,
          }
        : undefined,
      actionVersion: opts.actionVersion ?? 'http-planner',
    };

    const planRes = await fetch(`${opts.serviceUrl}/v1/plan`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(await authHeader(opts.auth)),
      },
      body: JSON.stringify(payload),
    });
    if (!planRes.ok) {
      const text = await planRes.text();
      throw new Error(`POST /v1/plan failed ${planRes.status}: ${text.slice(0, 300)}`);
    }
    const plan = (await planRes.json()) as PlanResponse;

    const deadline = t0 + totalTimeoutMs;
    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);
      const statusRes = await fetch(`${opts.serviceUrl}/v1/runs/${plan.runId}`, {
        headers: await authHeader(opts.auth),
      });
      const status = (await statusRes.json()) as RunStatusResponse;
      if (status.status === 'planning') continue;
      if (status.status === 'planned') {
        return {
          flow: status.flow as Flow,
          llmCostUsd: status.llmCostUsd,
          inputTokens: 0,
          outputTokens: 0,
          elapsedMs: Date.now() - t0,
          runId: plan.runId,
          attemptN: plan.attemptN,
        };
      }
      if (status.status === 'skipped') {
        return {
          flow: {
            title: 'Internal change',
            description: status.reason,
            appUrl: input.appUrl,
            viewport: { width: 1280, height: 720 },
            steps: [{ action: 'navigate', url: '/' }],
          },
          llmCostUsd: status.llmCostUsd,
          inputTokens: 0,
          outputTokens: 0,
          elapsedMs: Date.now() - t0,
          skip: { reason: status.reason },
          runId: plan.runId,
          attemptN: plan.attemptN,
        };
      }
      if (status.status === 'failed') {
        throw new Error(`/v1/plan failed: ${status.error.code} — ${status.error.message}`);
      }
    }
    throw new Error(`Planner timed out after ${totalTimeoutMs}ms (run ${plan.runId})`);
  };
}

function sleep(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms));
}
