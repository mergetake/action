import { readFileSync, statSync } from 'node:fs';
import type { AuthMode } from './http-planner.ts';
import type { AttemptRecord } from '../shared/flow.schema.ts';
import type { IterationResult } from './iteration.ts';
import type {
  RunCompleteRequest,
  RunCompleteResponse,
  RecordingSummary,
} from '../shared/run-attempt.ts';
import type { UploadUrlRequest, UploadUrlResponse } from '../shared/wire.schema.ts';

/**
 * Upload the best recording to R2 (signed PUT) and POST /v1/runs/:id/complete.
 *
 * Best-effort: any failure here doesn't tank the action — the iteration
 * loop already produced the local artifact, which the runner keeps via
 * actions/upload-artifact if the customer's workflow adds that step.
 */

export interface UploadOpts {
  serviceUrl: string;
  auth: AuthMode;
  runId: string;
}

async function bearer(auth: AuthMode): Promise<string> {
  if (auth.mode === 'bearer') return auth.token;
  return auth.getToken();
}

async function getUploadUrl(opts: UploadOpts, attemptN: number): Promise<UploadUrlResponse> {
  const body: UploadUrlRequest = { attemptN };
  const res = await fetch(`${opts.serviceUrl}/v1/runs/${opts.runId}/upload-url`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await bearer(opts.auth)}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`POST /upload-url failed ${res.status}: ${text.slice(0, 300)}`);
  }
  return (await res.json()) as UploadUrlResponse;
}

async function putToR2(uploadUrl: string, filePath: string): Promise<void> {
  const buf = readFileSync(filePath);
  const stat = statSync(filePath);
  const res = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      'content-type': 'video/webm',
      'content-length': String(stat.size),
    },
    body: buf,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`PUT to R2 failed ${res.status}: ${text.slice(0, 300)}`);
  }
}

function attemptToRecordingSummary(a: AttemptRecord): RecordingSummary | undefined {
  if (!a.stepLog || a.stepLog.length === 0) return undefined;
  return {
    stepLog: a.stepLog,
    quality: a.quality,
    recordingPath: a.recordingPath ?? undefined,
    failureType: a.failureType,
    failureDetail: a.failureDetail,
  };
}

export async function uploadAndComplete(
  opts: UploadOpts,
  result: IterationResult,
): Promise<RunCompleteResponse | null> {
  // 1. Upload the best recording (if any) to R2. Skip path = no recording.
  if (result.bestAttempt?.recordingPath) {
    try {
      const signed = await getUploadUrl(opts, result.bestAttempt.attemptN);
      console.log(`  uploading ${result.bestAttempt.recordingPath} → ${signed.key} …`);
      await putToR2(signed.uploadUrl, result.bestAttempt.recordingPath);
      console.log(`  ✓ upload complete`);
    } catch (err) {
      console.error(`  ✗ upload failed: ${(err as Error).message}`);
      // Continue to /complete anyway — server still records the run outcome.
    }
  }

  // 2. POST /v1/runs/:id/complete with per-attempt summaries.
  const body: RunCompleteRequest = {
    shipped: result.shipped,
    reason: result.reason,
    bestAttemptIdx: result.bestAttempt
      ? result.attempts.findIndex((a) => a.attemptN === result.bestAttempt!.attemptN)
      : undefined,
    totalElapsedMs: result.totalElapsedMs,
    attempts: result.attempts.map((a) => ({
      attemptN: a.attemptN,
      preflight: a.preflight
        ? {
            passed: a.preflight.passed,
            failedStep: a.preflight.failedStep,
            failureType: a.failureType,
            failureDetail: a.failureDetail,
            failureScreenshotPath: a.failureScreenshotPath,
          }
        : undefined,
      recording: attemptToRecordingSummary(a),
    })),
  };

  const res = await fetch(`${opts.serviceUrl}/v1/runs/${opts.runId}/complete`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${await bearer(opts.auth)}`,
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const text = await res.text();
    console.error(`  ✗ POST /complete failed ${res.status}: ${text.slice(0, 300)}`);
    return null;
  }
  return (await res.json()) as RunCompleteResponse;
}
