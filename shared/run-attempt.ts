import { z } from 'zod';
import { FlowSchema } from './flow.schema.ts';

// What we persist per attempt inside Run.attempts jsonb. Captures everything
// useful for tuning: prompt context, what the LLM produced, what the recorder
// observed, and timings. Screenshots aren't stored (too large for jsonb) — we
// keep the suspected page URL so it can be re-captured for replay.

export const StepLogEntrySchema = z.object({
  index: z.number().int().nonnegative(),
  action: z.enum(['navigate', 'highlight', 'click', 'zoom']),
  ok: z.boolean(),
  selectorTier: z.enum(['role_name', 'text', 'css']).optional(),
  error: z.string().optional(),
});
export type StepLogEntry = z.infer<typeof StepLogEntrySchema>;

export const PlanContextSummarySchema = z.object({
  // Captured at plan time; not the bytes.
  suspectedPageUrl: z.string(),
  storageStatePath: z.string().optional(),
  screenshotBytes: z.number().int().nonnegative().optional(),
  interactiveNodeCount: z.number().int().nonnegative(),
  landmarkCount: z.number().int().nonnegative(),
  reverseImportFileCount: z.number().int().nonnegative(),
  forwardImportFileCount: z.number().int().nonnegative(),
  diffByteCount: z.number().int().nonnegative(),
});
export type PlanContextSummary = z.infer<typeof PlanContextSummarySchema>;

export const PlanLlmResultSchema = z.object({
  flow: FlowSchema.optional(), // absent if skip
  skip: z.object({ reason: z.string() }).optional(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  llmCostUsd: z.number(),
  elapsedMs: z.number().int().nonnegative(),
  modelId: z.string(),
  factsInjectedCount: z.number().int().nonnegative().default(0),
});
export type PlanLlmResult = z.infer<typeof PlanLlmResultSchema>;

export const PreflightSummarySchema = z.object({
  passed: z.boolean(),
  failedStep: z.number().int().nonnegative().optional(),
  failureType: z.enum(['selector_miss', 'click_intercepted', 'empty_target', 'timeout', 'invalid_url', 'quality_low']).optional(),
  failureDetail: z.string().optional(),
  failureScreenshotPath: z.string().optional(),
});
export type PreflightSummary = z.infer<typeof PreflightSummarySchema>;

export const RecordingSummarySchema = z.object({
  stepLog: z.array(StepLogEntrySchema),
  quality: z.number().min(0).max(1),
  recordingPath: z.string().optional(),
  recordingDurationMs: z.number().int().nonnegative().optional(),
  failureType: z.enum(['selector_miss', 'click_intercepted', 'empty_target', 'timeout', 'invalid_url', 'quality_low']).optional(),
  failureDetail: z.string().optional(),
});
export type RecordingSummary = z.infer<typeof RecordingSummarySchema>;

export const PreviousAttemptContextSchema = z.object({
  failedStepIndex: z.number().int().nonnegative(),
  failedAction: z.enum(['navigate', 'highlight', 'click', 'zoom']),
  failureType: z.string(),
  failureDetail: z.string(),
  qualityScore: z.number(),
});
export type PreviousAttemptContext = z.infer<typeof PreviousAttemptContextSchema>;

export const RunAttemptSchema = z.object({
  attemptN: z.number().int().positive(),
  startedAt: z.string(),
  completedAt: z.string().optional(),
  context: PlanContextSummarySchema,
  // If this attempt was a replan, what triggered it
  previousAttemptContext: PreviousAttemptContextSchema.optional(),
  llmResult: PlanLlmResultSchema.optional(),
  preflight: PreflightSummarySchema.optional(),
  recording: RecordingSummarySchema.optional(),
  // Final outcome of this attempt
  outcome: z.enum(['planning', 'planned', 'skipped', 'preflight_failed', 'recorded', 'failed']),
});
export type RunAttempt = z.infer<typeof RunAttemptSchema>;

// Shape sent to POST /v1/runs/:id/complete by the iteration loop after the
// attempts cycle finishes. Includes per-attempt detail captured client-side
// (preflight + recording — server only sees plan-call data otherwise).
export const RunCompleteRequestSchema = z.object({
  shipped: z.boolean(),
  reason: z.string().optional(),
  bestAttemptIdx: z.number().int().nonnegative().optional(),
  totalElapsedMs: z.number().int().nonnegative(),
  attempts: z.array(
    z.object({
      attemptN: z.number().int().positive(),
      preflight: PreflightSummarySchema.optional(),
      recording: RecordingSummarySchema.optional(),
    }),
  ),
});
export type RunCompleteRequest = z.infer<typeof RunCompleteRequestSchema>;

export const RunCompleteResponseSchema = z.object({
  runId: z.string(),
  status: z.enum(['done', 'skipped', 'failed']),
  factsWritten: z.number().int().nonnegative(),
});
export type RunCompleteResponse = z.infer<typeof RunCompleteResponseSchema>;
