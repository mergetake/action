export const ERROR_CODES = {
  INSTALLATION_NOT_FOUND: 'INSTALLATION_NOT_FOUND',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED',
  RATE_LIMITED: 'RATE_LIMITED',
  SKIPPED_BY_PLANNER: 'SKIPPED_BY_PLANNER',
  AUTH_STATE_EXPIRED: 'AUTH_STATE_EXPIRED',
  AUTH_NOT_SUPPORTED: 'AUTH_NOT_SUPPORTED',
  INTERNAL: 'INTERNAL',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ErrorEnvelope {
  code: ErrorCode;
  message: string;
  details?: unknown;
  retryAfterSeconds?: number;
  supportRunId?: string;
}
