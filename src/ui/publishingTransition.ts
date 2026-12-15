export interface AuthorizationContext {
  readonly session: object | undefined;
  readonly selection: object | null;
  readonly profileVisible: boolean;
}

export function publishingBindingChanged(
  previous: AuthorizationContext,
  current: AuthorizationContext
): boolean {
  return previous.session !== current.session ||
    previous.selection !== current.selection;
}

export function isAuthorizationContextCurrent(
  expected: AuthorizationContext,
  current: AuthorizationContext
): boolean {
  return !!expected.session &&
    !!expected.selection &&
    expected.profileVisible &&
    current.profileVisible &&
    !publishingBindingChanged(expected, current);
}

export function isCurrentPublishingOperation(
  pending: {
    readonly controller: AbortController;
  } | null,
  signal: AbortSignal
): boolean {
  return !signal.aborted &&
    pending?.controller.signal === signal;
}
