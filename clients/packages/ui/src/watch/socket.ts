/**
 * The room socket as `RoomSync` sees it: something that sends text and reports text and a close.
 * The real one is a WebSocket (`connectWebSocket`); tests and mock mode pass their own.
 */

export interface RoomConnection {
  send(text: string): void;
  close(): void;
}

export interface RoomConnectionHandlers {
  message(text: string): void;
  /** The connection is gone (closed by either side, or failed after opening). */
  closed(): void;
}

/**
 * Opens a connected socket. Called for the first connection and for each reconnect, so it fetches
 * a fresh single-use ticket each time. Rejecting with `RoomGoneError` ends the room (404, 403);
 * any other rejection is retried with backoff.
 */
export type RoomConnect = (handlers: RoomConnectionHandlers) => Promise<RoomConnection>;

/** The room can't be joined any more: `RoomSync` stops reconnecting and reports `ended`. */
export class RoomGoneError extends Error {
  constructor(public reason: "closed" | "access" | "kicked" | "restart" = "closed") {
    super(`room gone: ${reason}`);
    this.name = "RoomGoneError";
  }
}

type WsLike = {
  readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(): void;
};

/**
 * A `RoomConnect` over a browser WebSocket. `url` returns the socket URL with a fresh ticket
 * (`…/watch/rooms/{id}/socket?ticket=…`); it may reject with `RoomGoneError`.
 */
export function connectWebSocket(
  url: () => Promise<string>,
  make: (url: string) => WsLike = (u) => new WebSocket(u) as unknown as WsLike,
  openTimeoutMs = 10_000,
): RoomConnect {
  return async (h) => {
    const u = await url();
    return new Promise<RoomConnection>((resolve, reject) => {
      const ws = make(u);
      let open = false;
      let done = false;
      const timer = setTimeout(() => fail(new Error("room socket: no answer")), openTimeoutMs);
      const fail = (e: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        try {
          ws.close();
        } catch {
          /* already closed */
        }
        reject(e);
      };
      ws.onopen = () => {
        if (done) return;
        open = true;
        done = true;
        clearTimeout(timer);
        resolve({ send: (t) => ws.readyState === 1 && ws.send(t), close: () => ws.close() });
      };
      ws.onmessage = (ev) => {
        if (open && typeof ev.data === "string") h.message(ev.data);
      };
      ws.onerror = () => {
        if (!open) fail(new Error("room socket: failed to open"));
      };
      ws.onclose = () => {
        if (!open) fail(new Error("room socket: closed before opening"));
        else {
          open = false;
          h.closed();
        }
      };
    });
  };
}
