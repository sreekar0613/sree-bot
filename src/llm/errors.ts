// Provider-neutral errors thrown by the LLM layer.

/** A failed LLM call, reduced to fields that are safe to log. */
export class LlmError extends Error {
  /** HTTP status code, when the provider answered (e.g. 429). */
  readonly httpStatus?: number;
  /** Provider status string, e.g. RESOURCE_EXHAUSTED, or TIMEOUT for our own timeout. */
  readonly errorStatus?: string;
  /** Delay the provider asked us to wait before retrying, if it said. */
  readonly retryDelayMs?: number;

  constructor(opts: {
    message: string;
    httpStatus?: number;
    errorStatus?: string;
    retryDelayMs?: number;
  }) {
    super(opts.message);
    this.name = "LlmError";
    this.httpStatus = opts.httpStatus;
    this.errorStatus = opts.errorStatus;
    this.retryDelayMs = opts.retryDelayMs;
  }

  get rateLimited(): boolean {
    return this.httpStatus === 429 || this.errorStatus === "RESOURCE_EXHAUSTED";
  }
}

/**
 * A rate-limit error whose retry delay means the provider's DAILY quota is used up.
 * Nothing will succeed until the quota day rolls over.
 */
export class DailyQuotaError extends LlmError {
  constructor(source: LlmError) {
    super({
      message: source.message,
      httpStatus: source.httpStatus,
      errorStatus: source.errorStatus,
      retryDelayMs: source.retryDelayMs,
    });
    this.name = "DailyQuotaError";
  }
}

/** The caller's beforeAttempt hook refused an attempt (daily request cap reached). */
export class AttemptBlockedError extends Error {
  constructor() {
    super("LLM attempt blocked by the daily request cap");
    this.name = "AttemptBlockedError";
  }
}
