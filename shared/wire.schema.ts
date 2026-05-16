import { z } from 'zod';
import { FlowSchema } from './flow.schema.ts';

const RectSchema = z.object({ x: z.number(), y: z.number(), w: z.number(), h: z.number() });
const InteractiveNodeSchema = z.object({
  tag: z.string(),
  role: z.string().nullable(),
  ariaLabel: z.string().nullable(),
  text: z.string(),
  visible: z.boolean(),
  type: z.string().nullable(),
  ariaHaspopup: z.string().nullable(),
  rect: RectSchema,
});
const LandmarkSchema = z.object({
  tag: z.string(),
  text: z.string(),
  rect: z.object({ x: z.number(), y: z.number() }),
});
const DomSnapshotSchema = z.object({
  interactive: z.array(InteractiveNodeSchema),
  landmarks: z.array(LandmarkSchema),
});

const PreviousAttemptWireSchema = z.object({
  flow: FlowSchema,
  failedStepIndex: z.number().int().nonnegative(),
  failedAction: z.enum(['navigate', 'highlight', 'click', 'zoom']),
  failureType: z.enum(['selector_miss', 'click_intercepted', 'empty_target', 'timeout', 'invalid_url', 'quality_low']),
  failureDetail: z.string(),
  failureScreenshotBase64: z.string().optional(),
  failureDomSnapshot: DomSnapshotSchema.optional(),
  qualityScore: z.number(),
});

export const PlanRequestSchema = z.object({
  // Identity (used by the service to resolve org/repo/thread; for v1 unauth flow we accept stubs)
  installationId: z.string().optional(),
  repo: z.object({
    githubRepoId: z.string(), // bigint as string in JSON
    fullName: z.string(),
  }),
  prNumber: z.number().int().positive(),
  baseSha: z.string(),
  headSha: z.string(),

  // If present, append this plan call as a new attempt under an existing
  // Run row (created by the first /v1/plan call for this PR). If absent,
  // a fresh Run is created. This is the "one PR = one Run, multiple
  // attempts" model.
  priorRunId: z.string().optional(),

  // PR context
  prTitle: z.string(),
  prBody: z.string(),
  prLabels: z.array(z.string()).default([]),
  commitMessages: z.array(z.string()).default([]),
  diff: z.string(),
  changedFiles: z.array(z.string()),

  // Codebase context (computed inside customer CI)
  reverseImports: z.array(z.object({ path: z.string(), snippet: z.string() })).default([]),
  forwardImports: z.array(z.object({ path: z.string(), snippet: z.string() })).default([]),
  repoMap: z.string().default(''),

  // App context
  appUrl: z.string(),
  suspectedPageUrl: z.string(),
  storageStatePath: z.string().optional(),

  // Multimodal page snapshot
  screenshotBase64: z.string(),
  interactive: z.array(InteractiveNodeSchema),
  landmarks: z.array(LandmarkSchema),

  // Optional iteration context for replan
  previousAttempt: PreviousAttemptWireSchema.optional(),

  // Action metadata
  actionVersion: z.string().optional(),
});

export type PlanRequest = z.infer<typeof PlanRequestSchema>;

export const PlanResponseSchema = z.object({
  runId: z.string(),
  attemptN: z.number().int().positive(),
  status: z.enum(['planning', 'planned', 'skipped', 'failed']),
});

export type PlanResponse = z.infer<typeof PlanResponseSchema>;

export const RunStatusResponseSchema = z.union([
  z.object({ runId: z.string(), status: z.literal('planning') }),
  z.object({
    runId: z.string(),
    status: z.literal('planned'),
    flow: FlowSchema,
    llmCostUsd: z.number(),
  }),
  z.object({ runId: z.string(), status: z.literal('skipped'), reason: z.string(), llmCostUsd: z.number() }),
  z.object({
    runId: z.string(),
    status: z.literal('failed'),
    error: z.object({ code: z.string(), message: z.string() }),
  }),
]);

export type RunStatusResponse = z.infer<typeof RunStatusResponseSchema>;

// POST /v1/runs/:id/upload-url
export const UploadUrlRequestSchema = z.object({
  attemptN: z.number().int().positive(),
});
export type UploadUrlRequest = z.infer<typeof UploadUrlRequestSchema>;

export const UploadUrlResponseSchema = z.object({
  uploadUrl: z.string(),
  key: z.string(),
  expiresAt: z.string(),
});
export type UploadUrlResponse = z.infer<typeof UploadUrlResponseSchema>;
