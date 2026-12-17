export class KernelError extends Error {
  public readonly code: string;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    statusCode: number,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.statusCode = statusCode;
    this.details = details;
  }
}

export class RbacError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("RBAC_DENIED", message, 403, details);
  }
}

export class InvalidStateTransitionError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("INVALID_STATE_TRANSITION", message, 409, details);
  }
}

export class GuardViolationError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("GUARD_VIOLATION", message, 422, details);
  }
}

export class PeriodLockedError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("PERIOD_LOCKED", message, 423, details);
  }
}

export class UnbalancedLedgerError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("UNBALANCED_LEDGER", message, 422, details);
  }
}

export class AccountNotFoundError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("ACCOUNT_NOT_FOUND", message, 404, details);
  }
}

export class RecordNotFoundError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("RECORD_NOT_FOUND", message, 404, details);
  }
}

export class ValidationError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, 400, details);
  }
}

export class ConcurrencyError extends KernelError {
  constructor(message: string, details?: Record<string, unknown>) {
    super("CONCURRENCY_CONFLICT", message, 409, details);
  }
}
