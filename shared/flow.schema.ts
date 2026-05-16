import { z } from 'zod';
import type { DomSnapshot } from './dom-types.ts';

export const SelectorSchema = z.union([
  z.object({ role: z.string(), name: z.string().optional() }),
  z.object({ text: z.string(), fallbackSelector: z.string().optional() }),
  z.object({ selector: z.string() }),
]);

export const StepSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('navigate'),
    url: z.string(),
    narration: z.string().optional(),
    waitFor: SelectorSchema.optional(),
    settleMs: z.number().optional(),
  }),
  z.object({
    action: z.literal('highlight'),
    target: SelectorSchema,
    narration: z.string().optional(),
    holdMs: z.number().optional(),
  }),
  z.object({
    action: z.literal('click'),
    target: SelectorSchema,
    narration: z.string().optional(),
    waitFor: SelectorSchema.optional(),
    settleMs: z.number().optional(),
  }),
  z.object({
    action: z.literal('zoom'),
    target: SelectorSchema,
    narration: z.string().optional(),
    scale: z.number().optional(),
    holdMs: z.number().optional(),
  }),
]);

export const FlowSchema = z.object({
  title: z.string(),
  description: z.string(),
  appUrl: z.string(),
  viewport: z.object({ width: z.number(), height: z.number() }),
  auth: z.object({ storageState: z.string() }).optional(),
  // Allow 1 step for the skip path (single navigate with explanatory description).
  // Normal flows are 2-6; the prompt enforces that distinction, the schema doesn't.
  steps: z.array(StepSchema).min(1).max(8),
});

export type Selector = z.infer<typeof SelectorSchema>;
export type Step = z.infer<typeof StepSchema>;
export type Flow = z.infer<typeof FlowSchema>;

export type FailureType =
  | 'selector_miss'
  | 'click_intercepted'
  | 'empty_target'
  | 'timeout'
  | 'invalid_url'
  | 'quality_low';

export interface StepResult {
  index: number;
  action: Step['action'];
  ok: boolean;
  selectorTier?: 'role_name' | 'text' | 'css';
  error?: string;
}

export interface AttemptRecord {
  attemptN: number;
  plan: Flow;
  preflight: { passed: boolean; failedStep?: number; reason?: string };
  recordingPath?: string;
  stepLog: StepResult[];
  quality: number;
  failureType?: FailureType;
  failureDetail?: string;
  failureScreenshotPath?: string;
  failureDomSnapshot?: DomSnapshot;
  llmCostUsd: number;
  startedAt: string;
  completedAt: string;
}

export interface PreviousAttempt {
  flow: Flow;
  failedStepIndex: number;
  failedAction: Step['action'];
  failureType: FailureType;
  failureDetail: string;
  failureScreenshotPath?: string;
  failureDomSnapshot?: DomSnapshot;
  qualityScore: number;
  stepLog: StepResult[];
}
