/**
 * Options for the client that asks Google for an access token. The library has
 * no timeout of its own, and by default sends a request that got no answer two
 * more times, so without `noResponseRetries` a stalled request would take 30
 * seconds instead of 10.
 */
export const GOOGLE_TOKEN_REQUEST = {
  timeout: 10_000,
  retryConfig: { noResponseRetries: 0 },
}
