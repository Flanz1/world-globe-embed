/**
 * Keeps the signed-in session fresh: asks the admin API for a new token when the current one has used up part of its
 * time (session-token.ts says when). Same behaviour as fantasy-timeline's src/page/renew.ts.
 */

import { needsRenewal, renewCheckMs } from "./session-token.ts";

/** The timer functions, injectable so tests need no clock. */
export interface Timers {
  set(fn: () => void, ms: number): number;
  clear(id: number): void;
}

const browserTimers: Timers = {
  set: (fn, ms) => window.setTimeout(fn, ms),
  clear: (id) => window.clearTimeout(id),
};

export class Renewer {
  #timer = 0;
  #generation = 0;

  constructor(private readonly timers: Timers = browserTimers) {}

  /** Stops renewing. Also invalidates a renewal still waiting for the API: its token is dropped, never stored. */
  stop(): void {
    this.#generation++;
    this.timers.clear(this.#timer);
    this.#timer = 0;
  }

  /**
   * Renews now if it is time, then looks again on a timer while the page stays open. Each new token goes to `store`,
   * which keeps it where its own "Keep me signed in" mark says. Replaces any earlier start. Resolves after the first
   * look (for tests).
   */
  start(client: { refreshSession(): Promise<string> }, token: string, store: (token: string) => void): Promise<void> {
    this.stop();
    const generation = this.#generation;
    let current = token;
    const renew = async (): Promise<void> => {
      if (needsRenewal(current)) {
        let fresh: string | null = null;
        try {
          fresh = await client.refreshSession();
        } catch {
          // Offline or the API is down: try again later; the old token still works until it expires. (A 401 signs out.)
        }
        // Signed out, or a newer start took over, while the API was answering: drop the result.
        if (this.#generation !== generation) return;
        if (fresh) {
          current = fresh;
          store(current);
        }
      }
      this.#timer = this.timers.set(() => void renew(), renewCheckMs(current));
    };
    return renew();
  }
}
