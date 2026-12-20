// Stremio rejected the auth key (expired, logged out, or mistyped).
export class AuthError extends Error {}

// An error that should reach the settings page with a specific status and message.
export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
