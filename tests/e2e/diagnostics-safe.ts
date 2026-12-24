// Allowlist normalization for local failure diagnostics (#90). Every value written to
// diagnostics.json passes through one of these functions, so arbitrary page text, URL values,
// query strings, fragments, tokens and identifiers never reach the report.

const ERROR_NAMES = new Set([
  "Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "EvalError", "URIError",
  "AggregateError", "AbortError", "TimeoutError", "ChunkLoadError", "NetworkError",
]);
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

export function safeErrorName(name: unknown) {
  return typeof name === "string" && ERROR_NAMES.has(name) ? name : "(other error)";
}

export function safeMethod(method: unknown) {
  return typeof method === "string" && METHODS.has(method) ? method : "(other method)";
}

// Chromium network error codes only, for example net::ERR_NETWORK_CHANGED.
export function safeFailure(text: unknown) {
  return typeof text === "string" && /^net::ERR_[A-Z0-9_]{1,64}$/.test(text) ? text : "(other failure)";
}

// Route template: only segments from this explicit list of static app, Next.js and local
// Supabase path words are kept; every other segment (identifiers, codes, names, file names,
// tokens) becomes ":value". No query or fragment.
const STATIC_SEGMENTS = new Set([
  // App routes (src/app, excluding dynamic [segments]).
  "api", "auth", "callback", "dossier", "host", "join", "lobby", "own-content", "public-content",
  "publisher-verification", "sync",
  // Next.js assets.
  "_next", "static", "chunks", "media", "css", "image", "data",
  // Local Supabase services.
  "v1", "health", "token", "verify", "user", "otp", "logout", "settings", "rest", "rpc", "realtime",
  "websocket",
]);

export function safeRoute(url: unknown) {
  let pathname: string;
  try { pathname = new URL(String(url)).pathname; } catch { return "(invalid url)"; }
  const segments = pathname.split("/").filter(Boolean).map((segment) =>
    STATIC_SEGMENTS.has(segment) ? segment : ":value");
  return `/${segments.join("/")}`;
}
