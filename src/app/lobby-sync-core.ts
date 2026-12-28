import { syncIdentityChanged } from "./dossier-client.ts";

export const SYNC_INTERVAL = 5000;
export const SYNC_MAX_INTERVAL = 30000;
export const SYNC_TIMEOUT = 10000;

export type LobbySyncEnvironment = Readonly<{
  fetch(url: string, init: RequestInit): Promise<Response>;
  visible(): boolean;
  online(): boolean;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}>;

export type LobbySyncHandlers = Readonly<{
  onSnapshot(snapshot: unknown): void;
  onUnauthorized(): void;
  onUnavailable(): void;
  /** Hides private views; `reset` also discards last-known state (identity changed). */
  invalidate(reset?: boolean): void;
  reconnecting(value: boolean): void;
}>;

/**
 * One selected-party synchronization at a time. Ordinary triggers (refresh,
 * focus, online) are coalesced into the request already in flight plus at most
 * one follow-up; only lifecycle invalidation (hide, restore, resync, stop)
 * cancels an in-flight request, whose response is then discarded.
 */
export class LobbySyncLoop {
  private stopped = false;
  private timer: unknown;
  private controller: AbortController | undefined;
  private sequence = 0;
  private inFlight = false;
  private queued = false;
  private delay = SYNC_INTERVAL;
  private identity: string | null = null;

  private readonly url: string;
  private readonly env: LobbySyncEnvironment;
  private readonly handlers: () => LobbySyncHandlers;

  constructor(url: string, env: LobbySyncEnvironment, handlers: () => LobbySyncHandlers) {
    this.url = url;
    this.env = env;
    this.handlers = handlers;
  }

  private ready() { return !this.stopped && this.env.visible() && this.env.online(); }

  private invalidate() {
    this.handlers().invalidate();
    this.handlers().onUnavailable();
  }

  private cancel() {
    this.env.clearTimeout(this.timer);
    this.controller?.abort();
    this.sequence++;
    this.inFlight = false;
    this.queued = false;
  }

  private async poll() {
    this.cancel();
    if (!this.ready()) return;
    const current = this.sequence;
    const request = new AbortController();
    this.controller = request;
    this.inFlight = true;
    const timeout = this.env.setTimeout(() => request.abort(), SYNC_TIMEOUT);
    try {
      const response = await this.env.fetch(this.url, { cache: "no-store", signal: request.signal });
      if (this.stopped || current !== this.sequence) return;
      if (response.status === 401 || response.status === 403) {
        this.stopped = true;
        // Terminal denial: discard all last-known state, public included, before any navigation,
        // so nothing remains visible if a later refresh cannot complete.
        this.handlers().invalidate(true);
        this.handlers().onUnavailable();
        this.handlers().onUnauthorized();
        return;
      }
      if (!response.ok) throw new Error("Lobby unavailable");
      const data: unknown = await response.json();
      if (this.stopped || current !== this.sequence) return;
      if (!data || typeof data !== "object" || !("context" in data) ||
          typeof data.context !== "string" || !/^[0-9a-f]{64}$/.test(data.context)) {
        throw new Error("Invalid lobby context");
      }
      if (syncIdentityChanged(this.identity, data.context)) {
        this.handlers().invalidate(true);
        this.handlers().onUnavailable();
      }
      this.identity = data.context;
      this.handlers().onSnapshot(data);
      this.delay = SYNC_INTERVAL;
      this.handlers().reconnecting(false);
    } catch {
      if (this.stopped || current !== this.sequence) return;
      this.invalidate();
      this.handlers().reconnecting(true);
      this.delay = Math.min(this.delay * 2, SYNC_MAX_INTERVAL);
    } finally {
      this.env.clearTimeout(timeout);
      if (current === this.sequence) {
        this.inFlight = false;
        const again = this.queued;
        this.queued = false;
        // A trigger that arrived mid-request gets one fresh request now, not a cancellation.
        if (this.ready()) this.timer = this.env.setTimeout(() => void this.poll(), again ? 0 : this.delay);
      }
    }
  }

  /** Ordinary trigger: coalesced while a request is in flight. */
  reconcile() {
    if (this.stopped) return;
    if (this.ready()) {
      if (this.inFlight) this.queued = true;
      else void this.poll();
    } else {
      this.cancel();
      this.invalidate();
      this.handlers().reconnecting(true);
    }
  }

  /** Lifecycle restore (pageshow, popstate): discard in-flight state and read again. */
  restore() {
    if (this.stopped) return;
    this.cancel();
    this.invalidate();
    this.reconcile();
  }

  /**
   * Discard any in-flight response and start a new request, so the next
   * snapshot was read after this call (used after an uncertain mutation outcome).
   */
  resync() {
    if (this.stopped) return;
    this.cancel();
    this.reconcile();
  }

  hide() {
    if (this.stopped) return;
    this.cancel();
    this.invalidate();
    this.handlers().reconnecting(true);
  }

  stop() {
    this.stopped = true;
    this.cancel();
  }
}
