/** A problem the user can fix (bad path, unwritable folder, file in the way); printed as-is, without a stack trace */
export class UserFacingError extends Error {
  override readonly name = 'UserFacingError';
}

/** Wraps a filesystem failure with what was being done and where, e.g. "Could not write report to /x (EACCES)" */
export function fileSystemError(action: string, target: string, cause: unknown): UserFacingError {
  const code = (cause as NodeJS.ErrnoException)?.code ?? 'unknown error';
  return new UserFacingError(`Could not ${action} ${target} (${code})`, { cause });
}
