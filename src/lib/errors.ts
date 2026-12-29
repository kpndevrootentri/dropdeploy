/**
 * Application error hierarchy for consistent API error handling.
 */

// Runtime cycle with git-url (it imports ValidationError) is safe: each side reads the other only inside functions.
import { GIT_SOURCE_LABELS, type GitSource } from '@/lib/git-url';

export class AppError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number = 500,
    public readonly isOperational: boolean = true
  ) {
    super(message);
    this.name = this.constructor.name;
    Error.captureStackTrace(this, this.constructor);
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super('VALIDATION_ERROR', message, 400);
  }
}

/** A dead invite or reset link; the set-password page reads its code to offer a new link. */
export class InvalidLinkError extends AppError {
  static readonly CODE = 'INVALID_LINK';
  constructor(message: string) {
    super(InvalidLinkError.CODE, message, 400);
  }
}

/**
 * GitHub or GitLab no longer accepts the stored token; the repo picker reads the code to offer a reconnect.
 * 409, not 401: a 401 tells the client the Entrify session has ended.
 */
export class GitReconnectRequiredError extends AppError {
  static readonly CODE = 'GIT_RECONNECT_REQUIRED';
  /** `pointToSettings` says where to reconnect, for messages shown where there is no Reconnect button. */
  constructor(provider: GitSource, { pointToSettings = false }: { pointToSettings?: boolean } = {}) {
    const label = GIT_SOURCE_LABELS[provider];
    const where = pointToSettings ? ' in account Settings → Git Connections' : '';
    super(GitReconnectRequiredError.CODE, `Your ${label} connection has expired or was revoked. Reconnect ${label}${where} to continue.`, 409);
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string) {
    super('NOT_FOUND', `${resource} not found`, 404);
  }
}

export class UnauthorizedError extends AppError {
  constructor(message: string = 'Unauthorized') {
    super('UNAUTHORIZED', message, 401);
  }
}

export class ForbiddenError extends AppError {
  constructor(message: string = 'Forbidden') {
    super('FORBIDDEN', message, 403);
  }
}

export class ConflictError extends AppError {
  constructor(message: string) {
    super('CONFLICT', message, 409);
  }
}

export class QuotaExceededError extends AppError {
  constructor(message: string = 'Project quota exceeded') {
    super('QUOTA_EXCEEDED', message, 403);
  }
}

export class ServiceUnavailableError extends AppError {
  constructor(message: string = 'The server is busy. Try again in a moment.') {
    super('SERVICE_UNAVAILABLE', message, 503);
  }
}
