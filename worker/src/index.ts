/** Cloudflare Worker entry for the admin API (see handler.ts), and the Durable Object behind "X is editing" (presence.ts). */
import { CommentBook, INDEX as COMMENTS_KEY, type CommentOp, type CommentStorage } from "./comments.ts";
import { commentsKV, handle, type Env } from "./handler.ts";
import { PresenceRoom, type RoomState, type Sock, type Who } from "./presence.ts";

// Cloudflare runtime globals (this project doesn't pull in @cloudflare/workers-types).
declare const WebSocketPair: { new (): { 0: Sock; 1: Sock } };
declare const WebSocketRequestResponsePair: { new (request: string, response: string): unknown };

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return handle(req, env, (url, init) => fetch(url, init));
  },
};

/**
 * Two instances for the whole site: the one named "editing" holds the presence sockets, the one named "comments" holds
 * the reviewer comments (comments.ts), so their changes are applied one at a time against consistent storage. The
 * second reuses this class so no new Durable Object class (or migration) is needed.
 */
export class EditingRoom {
  private readonly room: PresenceRoom;
  private readonly comments: CommentBook;

  constructor(state: RoomState & { setWebSocketAutoResponse(pair: unknown): void; storage: CommentStorage }, env: Env) {
    // Pings are answered without waking the room, so idle tabs cost no compute time.
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.room = new PresenceRoom(state);
    // The first use copies the list over from where it was kept before (KV).
    this.comments = new CommentBook(state.storage, async () => (await commentsKV(env)?.get(COMMENTS_KEY)) ?? null);
  }

  async fetch(req: Request): Promise<Response> {
    // Only the Worker can reach this object (there is no public route to it), and it sends only ops it built itself.
    if (req.method === "POST" && new URL(req.url).pathname === "/comments") {
      let op: CommentOp;
      try {
        op = (await req.json()) as CommentOp;
      } catch {
        return new Response("Bad op.", { status: 400 });
      }
      if (!op || typeof op !== "object" || !["list", "owners", "post", "status", "remove"].includes(op.op)) return new Response("Bad op.", { status: 400 });
      return Response.json(await this.comments.reply(op));
    }
    if (req.headers.get("Upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket.", { status: 426 });
    let who: Who | null;
    try {
      who = JSON.parse(req.headers.get("X-Editing-Actor") ?? "null") as Who | null;
    } catch {
      return new Response("Who is this?", { status: 400 });
    }
    if (!who || !Number.isSafeInteger(who.id) || typeof who.login !== "string") return new Response("Who is this?", { status: 400 });
    if (who.exp !== undefined && (typeof who.exp !== "number" || !Number.isFinite(who.exp))) return new Response("Who is this?", { status: 400 });
    const pair = new WebSocketPair();
    await this.room.join(pair[1], who);
    return new Response(null, { status: 101, webSocket: pair[0], headers: { "Sec-WebSocket-Protocol": "presence" } } as ResponseInit);
  }

  webSocketMessage(ws: Sock, message: string | ArrayBuffer): void {
    if (typeof message === "string") this.room.message(ws, message);
  }

  webSocketClose(ws: Sock): void {
    this.room.closed(ws);
  }

  webSocketError(ws: Sock): void {
    this.room.closed(ws);
  }

  alarm(): Promise<void> {
    return this.room.sweep();
  }
}
