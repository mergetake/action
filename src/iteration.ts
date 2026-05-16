import { preflight } from './preflight.ts';
import { attempt } from './attempt.ts';
import type { AttemptRecord, Flow, PreviousAttempt } from '../shared/flow.schema.ts';

// PlannerInput / PlannerOutput / Planner used to live in ./planner.ts (the
// in-process Sonnet caller). That path is removed — production uses
// http-planner.ts which calls /v1/plan on the service. Types stay here so
// http-planner + tests can still talk to the iteration loop's contract.

export interface PlannerInput {
  diff: string;
  prTitle: string;
  prBody: string;
  prLabels?: string[];
  commitMessages?: string[];
  changedFiles: string[];
  appUrl: string;
  suspectedPageUrl: string;
  storageStatePath?: string;
  repoRoot: string;
  previousAttempt?: PreviousAttempt;
  /** Append this plan call as a new attempt under an existing Run row. */
  priorRunId?: string;
}

export interface PlannerOutput {
  flow: Flow;
  llmCostUsd: number;
  inputTokens: number;
  outputTokens: number;
  elapsedMs: number;
  skip?: { reason: string };
  /** The Run this plan call landed in (used to thread replans together). */
  runId?: string;
  attemptN?: number;
}

const MAX_ATTEMPTS = 2;
const TOTAL_CEILING_MS = 4 * 60_000;
const SHIP_THRESHOLD = 0.6;
const SALVAGE_THRESHOLD = 0.3;

/**
 * A planner is anything that turns a PlannerInput into a Flow + cost. The
 * default implementation in ./planner.ts calls Sonnet directly. Tests and
 * the (forthcoming) production wiring inject an HTTP-fetching planner that
 * delegates to the service.
 */
export type Planner = (input: PlannerInput) => Promise<PlannerOutput>;

export interface IterationInput {
  diff: string;
  prTitle: string;
  prBody: string;
  prLabels?: string[];
  commitMessages?: string[];
  changedFiles: string[];
  appUrl: string;
  suspectedPageUrl: string;
  storageStatePath?: string;
  repoRoot: string;
  outputDir: string;
  recordingBaseName: string;
  /** Required planner. Production = http-planner; eval = http-planner with bearer. */
  planner: Planner;
  /**
   * Called once after the iteration loop finishes (regardless of outcome).
   * Service-backed clients use this to POST /v1/runs/:id/complete; in-process
   * use is a no-op.
   */
  onComplete?: (result: IterationResult, runId: string | undefined) => Promise<void>;
}

export interface IterationResult {
  shipped: boolean;
  reason?: string;
  bestAttempt?: AttemptRecord;
  attempts: AttemptRecord[];
  iterationCount: number;
  totalLlmCostUsd: number;
  totalElapsedMs: number;
}

export async function run(input: IterationInput): Promise<IterationResult> {
  const t0 = Date.now();
  const attempts: AttemptRecord[] = [];
  let prevAttemptForReplan: PreviousAttempt | undefined;
  const planner = input.planner;
  let runId: string | undefined;

  const basePlannerInput: Omit<PlannerInput, 'previousAttempt'> = {
    diff: input.diff,
    prTitle: input.prTitle,
    prBody: input.prBody,
    prLabels: input.prLabels,
    commitMessages: input.commitMessages,
    changedFiles: input.changedFiles,
    appUrl: input.appUrl,
    suspectedPageUrl: input.suspectedPageUrl,
    storageStatePath: input.storageStatePath,
    repoRoot: input.repoRoot,
  };

  for (let attemptN = 1; attemptN <= MAX_ATTEMPTS; attemptN++) {
    if (Date.now() - t0 > TOTAL_CEILING_MS) break;

    console.log(`▶ Attempt ${attemptN} — planning…`);
    const planned = await planner({
      ...basePlannerInput,
      previousAttempt: prevAttemptForReplan,
      priorRunId: runId,
    });
    if (planned.runId) runId = planned.runId;
    console.log(
      `  ✓ plan in ${planned.elapsedMs}ms (${planned.inputTokens}in / ${planned.outputTokens}out, $${planned.llmCostUsd.toFixed(4)})`,
    );

    if (planned.skip) {
      console.log(`  ⤷ planner returned SKIP — ${planned.skip.reason}`);
      const totalLlmCostUsd = attempts.reduce((s, a) => s + a.llmCostUsd, 0) + planned.llmCostUsd;
      return {
        shipped: false,
        reason: planned.skip.reason,
        attempts,
        iterationCount: attemptN,
        totalLlmCostUsd,
        totalElapsedMs: Date.now() - t0,
      };
    }

    console.log(`  flow: ${planned.flow.title} (${planned.flow.steps.length} steps)`);

    const preflightResult = await preflight({
      flow: planned.flow,
      storageStatePath: input.storageStatePath,
      repoRoot: input.repoRoot,
      failureScreenshotDir: input.outputDir,
    });

    if (!preflightResult.ok) {
      console.log(
        `  ✗ preflight failed at step ${preflightResult.failedStep} (${preflightResult.failureType}): ${preflightResult.failureDetail}`,
      );
      const rec: AttemptRecord = {
        attemptN,
        plan: planned.flow,
        preflight: {
          passed: false,
          failedStep: preflightResult.failedStep,
          reason: preflightResult.failureDetail,
        },
        stepLog: [],
        quality: 0,
        failureType: preflightResult.failureType,
        failureDetail: preflightResult.failureDetail,
        failureScreenshotPath: preflightResult.failureScreenshotPath,
        failureDomSnapshot: preflightResult.failureDomSnapshot,
        llmCostUsd: planned.llmCostUsd,
        startedAt: new Date().toISOString(),
        completedAt: new Date().toISOString(),
      };
      attempts.push(rec);
      prevAttemptForReplan = {
        flow: planned.flow,
        failedStepIndex: preflightResult.failedStep ?? 0,
        failedAction: planned.flow.steps[preflightResult.failedStep ?? 0]?.action ?? 'navigate',
        failureType: preflightResult.failureType ?? 'selector_miss',
        failureDetail: preflightResult.failureDetail ?? 'unknown',
        failureScreenshotPath: preflightResult.failureScreenshotPath,
        failureDomSnapshot: preflightResult.failureDomSnapshot,
        qualityScore: 0,
        stepLog: [],
      };
      continue;
    }

    console.log(`  ✓ preflight passed — recording attempt ${attemptN}…`);
    const rec = await attempt({
      attemptN,
      flow: planned.flow,
      storageStatePath: input.storageStatePath,
      repoRoot: input.repoRoot,
      outputDir: input.outputDir,
      recordingBaseName: input.recordingBaseName,
      llmCostUsd: planned.llmCostUsd,
    });
    console.log(
      `  ✓ recorded — quality ${rec.quality.toFixed(2)} (${rec.stepLog.filter((s) => s.ok).length}/${rec.stepLog.length} steps)${rec.recordingPath ? ` → ${rec.recordingPath}` : ''}`,
    );
    attempts.push(rec);

    if (rec.quality >= SHIP_THRESHOLD) break;
    if (attemptN === MAX_ATTEMPTS) break;

    const failedIdx = rec.stepLog.findIndex((s) => !s.ok);
    prevAttemptForReplan = {
      flow: rec.plan,
      failedStepIndex: failedIdx >= 0 ? failedIdx : rec.stepLog.length - 1,
      failedAction:
        failedIdx >= 0 ? rec.stepLog[failedIdx].action : rec.plan.steps[rec.plan.steps.length - 1].action,
      failureType: rec.failureType ?? 'quality_low',
      failureDetail: rec.failureDetail ?? `Recording finished but quality ${rec.quality.toFixed(2)} below ship threshold ${SHIP_THRESHOLD}`,
      failureScreenshotPath: rec.failureScreenshotPath,
      failureDomSnapshot: rec.failureDomSnapshot,
      qualityScore: rec.quality,
      stepLog: rec.stepLog,
    };
  }

  const best = pickBest(attempts);
  const totalLlmCostUsd = attempts.reduce((s, a) => s + a.llmCostUsd, 0);
  const totalElapsedMs = Date.now() - t0;

  const result: IterationResult =
    !best || best.quality < SALVAGE_THRESHOLD
      ? {
          shipped: false,
          reason: best
            ? `Best attempt quality ${best.quality.toFixed(2)} below salvage threshold ${SALVAGE_THRESHOLD}`
            : 'No attempts produced',
          bestAttempt: best,
          attempts,
          iterationCount: attempts.length,
          totalLlmCostUsd,
          totalElapsedMs,
        }
      : {
          shipped: true,
          bestAttempt: best,
          attempts,
          iterationCount: attempts.length,
          totalLlmCostUsd,
          totalElapsedMs,
        };

  if (input.onComplete) {
    try {
      await input.onComplete(result, runId);
    } catch (err) {
      console.error('iteration.onComplete failed:', (err as Error).message);
    }
  }

  return result;
}

function pickBest(attempts: AttemptRecord[]): AttemptRecord | undefined {
  if (!attempts.length) return undefined;
  return attempts.reduce((best, a) => (a.quality > best.quality ? a : best));
}
