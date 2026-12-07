/**
 * The terminal's output side, written without waiting for the terminal to take it.
 *
 * Node writes to a terminal synchronously: a write returns once the terminal has taken it. When Tern stops
 * reading a pane (a client asleep with the tab open, a daemon held up), such a write waits in the kernel, and
 * this whole program with it. Claude Code's output is then not read either, its pipe fills, and Claude Code
 * stops in the middle of a turn until Tern reads again: a session stood still for six hours that way.
 *
 * So the pane is written like a socket: what the terminal does not take at once waits in Node's buffer and
 * the program goes on. `behind` says the pane is not keeping up; the app then draws nothing more until it has
 * caught up, so the wait costs one frame of memory and not a queue of them.
 */
import type { WriteStream } from "node:tty";

/** What Node keeps under a terminal stream: the switch between writes that wait and writes that queue. */
type Handle = { setBlocking?: (blocking: boolean) => unknown };

export class Terminal {
  readonly #out: WriteStream;

  constructor(out: WriteStream = process.stdout) {
    this.#out = out;
  }

  #blocking(blocking: boolean): void {
    if (!this.#out.isTTY) return;
    (this.#out as unknown as { _handle?: Handle })._handle?.setBlocking?.(blocking);
  }

  /** From here on a write never waits on the terminal. */
  free(): void {
    this.#blocking(false);
  }

  /**
   * Writes wait for the terminal again: before another program is given the pane (it inherits the stream as
   * it stands), and at the end.
   */
  hold(): void {
    this.#blocking(true);
  }

  /** The terminal has not taken what was written, by more than Node cares to hold. */
  get behind(): boolean {
    return this.#out.writableNeedDrain;
  }

  /** Bytes written that the terminal has not taken yet. */
  get waiting(): number {
    return this.#out.writableLength;
  }

  /** Calls `then` once the terminal has taken everything; only meaningful while `behind`. */
  caughtUp(then: () => void): void {
    this.#out.once("drain", then);
  }

  /** Resolves when the terminal has taken everything, or after `ms`, whichever is first. */
  flushed(ms: number): Promise<void> {
    if (!this.waiting) return Promise.resolve();
    return new Promise(done => {
      const timer = setTimeout(finish, ms);
      const poll = setInterval(() => !this.waiting && finish(), 10);
      function finish(): void {
        clearTimeout(timer);
        clearInterval(poll);
        done();
      }
    });
  }
}

/** The terminal this program runs in. */
export const terminal = new Terminal();
