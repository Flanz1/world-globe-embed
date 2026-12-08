import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { editingNote, joinNames, othersOn } from "../src/admin/editor/presence.ts";
import { MAX_EDITING_REGIONS, MAX_SOCKETS_PER_PERSON, PresenceRoom, STALE_MS, SWEEP_MS, type RoomState, type Sock } from "../worker/src/presence.ts";
import { EditingRoom } from "../worker/src/index.ts";

const e = (id: number, login: string, regions: string[]) => ({ id, login, tab: "t", regions, at: "" });

class FakeSock implements Sock {
  got: string[] = [];
  closed: { code: number; reason?: string } | null = null;
  private att: unknown = null;
  constructor(private readonly state: FakeState) {}
  send(m: string) {
    if (this.closed) throw new Error("closed");
    this.got.push(m);
  }
  close(code = 1000, reason?: string) {
    this.closed = { code, reason };
    this.state.socks = this.state.socks.filter((s) => s !== this);
  }
  serializeAttachment(v: unknown) {
    this.att = structuredClone(v);
  }
  deserializeAttachment() {
    return this.att;
  }
  last(): { login: string; regions: string[] }[] {
    const m = [...this.got].reverse().find((g) => g.startsWith("{"));
    return m ? (JSON.parse(m) as { editing: { login: string; regions: string[] }[] }).editing.map(({ login, regions }) => ({ login, regions })) : [];
  }
}

class FakeState implements RoomState {
  socks: FakeSock[] = [];
  alarm: number | null = null;
  pinged = new Map<Sock, number>();
  acceptWebSocket(ws: Sock) {
    this.socks.push(ws as FakeSock);
  }
  getWebSockets() {
    return [...this.socks];
  }
  getWebSocketAutoResponseTimestamp(ws: Sock) {
    const t = this.pinged.get(ws);
    return t === undefined ? null : new Date(t);
  }
  storage = {
    getAlarm: async () => this.alarm,
    setAlarm: async (t: number) => {
      this.alarm = t;
    },
  };
}

describe("presence", () => {
  it("lists other people on the regions, not yourself", () => {
    const o = othersOn([e(1, "me", ["a"]), e(2, "ann", ["a", "b"]), e(3, "bo", ["a"]), e(2, "ann", ["a"])], ["a"], 1);
    expect(o.get("a")).toEqual(["ann", "bo"]);
    expect(o.has("b")).toBe(false);
  });
  it("words the notice", () => {
    expect(joinNames(["a"])).toBe("a");
    expect(joinNames(["a", "b", "c"])).toBe("a, b and c");
    expect(editingNote(new Map(), ["a"])).toBe("");
    expect(editingNote(new Map([["a", ["ann"]]]), ["a"])).toMatch(/^ann has this map open/);
    expect(editingNote(new Map([["a", ["ann"]], ["b", ["ann", "bo"]]]), ["a", "b"])).toMatch(/^ann and bo have one of these maps/);
  });

  it("enforces session exp in list(), message(), sweep(), and join()", async () => {
    let now = 1_000_000; // 1000s
    const state = new FakeState();
    const room = new PresenceRoom(state, () => now);

    const ann = new FakeSock(state);
    await room.join(ann, { id: 1, login: "ann", write: true, exp: 1010 });
    const bo = new FakeSock(state);
    await room.join(bo, { id: 2, login: "bo", write: true, exp: 2000 });
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    room.message(bo, JSON.stringify({ regions: ["south"] }));
    expect(room.list().map((x) => x.login)).toEqual(["ann", "bo"]);

    // Once ann's session expires, list() hides ann immediately and message() closes with 4001 and broadcasts.
    now = 1_010_000;
    expect(room.list().map((x) => x.login)).toEqual(["bo"]);
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    expect(ann.closed).toEqual({ code: 4001, reason: "Session expired." });
    expect(bo.last()).toEqual([{ login: "bo", regions: ["south"] }]);

    // Even a socket that keeps pinging is closed with 4001 during sweep() once its session expires.
    const cy = new FakeSock(state);
    await room.join(cy, { id: 3, login: "cy", write: true, exp: 1020 });
    room.message(cy, JSON.stringify({ regions: ["west"] }));
    expect(bo.last()).toEqual([{ login: "bo", regions: ["south"] }, { login: "cy", regions: ["west"] }]);
    now = 1_020_000;
    state.pinged.set(cy, now);
    state.pinged.set(bo, now);
    await room.sweep();
    expect(cy.closed).toEqual({ code: 4001, reason: "Session expired." });
    expect(bo.closed).toBeNull();
    expect(bo.last()).toEqual([{ login: "bo", regions: ["south"] }]);

    // Joining with an already-expired session closes immediately with 4001.
    const late = new FakeSock(state);
    await room.join(late, { id: 4, login: "late", write: true, exp: 1000 });
    expect(late.closed).toEqual({ code: 4001, reason: "Session expired." });
  });
});

/* ── Cloudflare hibernation semantics ──
 * With the hibernation API, ws.close() starts the closing handshake but the socket stays in
 * state.getWebSockets() until the close completes (and webSocketClose runs). These fakes model that, so
 * the room's own "gone" filtering is what keeps closed sockets out of lists and sends.
 */
class CfSock implements Sock {
  got: string[] = [];
  /** Set when the server or the client starts closing; the socket is still listed until `state.finishClose`. */
  closed: { code: number; reason?: string } | null = null;
  /** Sends the room attempted after the socket started closing (Cloudflare throws on these). */
  sendsAfterClose = 0;
  private att: unknown = null;
  send(m: string) {
    if (this.closed) {
      this.sendsAfterClose++;
      throw new Error("closed");
    }
    this.got.push(m);
  }
  close(code = 1000, reason?: string) {
    this.closed ??= { code, reason };
  }
  serializeAttachment(v: unknown) {
    this.att = structuredClone(v);
  }
  deserializeAttachment() {
    return structuredClone(this.att); // a fresh copy, as after hibernation: in-place edits are lost unless serialized again
  }
  lists(): { login: string; regions: string[] }[][] {
    return this.got.filter((g) => g.startsWith("{")).map((g) => (JSON.parse(g) as { editing: { login: string; regions: string[] }[] }).editing.map(({ login, regions }) => ({ login, regions })));
  }
  last(): { login: string; regions: string[] }[] | undefined {
    return this.lists().at(-1);
  }
}

class CfState implements RoomState {
  socks: CfSock[] = [];
  alarm: number | null = null;
  pinged = new Map<Sock, number>();
  autoResponse: unknown = null;
  acceptWebSocket(ws: Sock) {
    this.socks.push(ws as CfSock);
  }
  getWebSockets() {
    return [...this.socks];
  }
  getWebSocketAutoResponseTimestamp(ws: Sock) {
    const t = this.pinged.get(ws);
    return t === undefined ? null : new Date(t);
  }
  setWebSocketAutoResponse(pair: unknown) {
    this.autoResponse = pair;
  }
  /** The close handshake completed: Cloudflare stops listing the socket. */
  finishClose(ws: CfSock) {
    this.socks = this.socks.filter((s) => s !== ws);
  }
  kv = new Map<string, unknown>();
  storage = {
    getAlarm: async () => this.alarm,
    setAlarm: async (t: number) => {
      this.alarm = t;
    },
    // The comment book's storage (EditingRoom keeps comments in the same Durable Object).
    get: async (key: string) => this.kv.get(key),
    put: async (key: string, value: string) => {
      this.kv.set(key, value);
    },
  };
}

function cfRoom() {
  let now = 1_000_000;
  const state = new CfState();
  const room = new PresenceRoom(state, () => now);
  const join = async (who: { id: number; login: string; write: boolean; exp?: number }) => {
    const s = new CfSock();
    await room.join(s, who);
    return s;
  };
  return { state, room, join, tick: (ms: number) => (now += ms), now: () => now };
}

describe("presence room under Cloudflare hibernation semantics", () => {
  it("a socket dropped by the sweep but still listed is left out of the list and isn't sent to", async () => {
    const { room, join, state, tick, now } = cfRoom();
    const ann = await join({ id: 1, login: "ann", write: true });
    const bo = await join({ id: 2, login: "bo", write: true });
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    room.message(bo, JSON.stringify({ regions: ["south"] }));
    tick(STALE_MS + 1);
    state.pinged.set(bo, now());
    await room.sweep();
    expect(ann.closed?.code).toBe(4000);
    // Ann is still returned by getWebSockets (closing), with regions in her attachment…
    expect(state.getWebSockets()).toContain(ann);
    // …but the list the others get leaves her out, and the room doesn't try to send to her.
    expect(bo.last()).toEqual([{ login: "bo", regions: ["south"] }]);
    expect(ann.sendsAfterClose).toBe(0);
    // Only bo is left, so the sweep keeps going.
    expect(state.alarm).toBe(now() + SWEEP_MS);
  });

  it("a client that disconnects is left out of the broadcast from webSocketClose, while still listed", async () => {
    const { room, join, state } = cfRoom();
    const ann = await join({ id: 1, login: "ann", write: true });
    const bo = await join({ id: 2, login: "bo", write: true });
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    expect(bo.last()).toEqual([{ login: "ann", regions: ["nordland"] }]);
    ann.close(1001); // the tab went away; Cloudflare still lists the socket while webSocketClose runs
    room.closed(ann);
    expect(bo.last()).toEqual([]);
    expect(ann.sendsAfterClose).toBe(0);
    state.finishClose(ann);
    expect(room.list()).toEqual([]);
  });

  it("a sweep with only stale sockets left stops the alarm, even before the closes complete", async () => {
    const { room, join, state, tick } = cfRoom();
    const ann = await join({ id: 1, login: "ann", write: true });
    state.alarm = null;
    tick(STALE_MS + 1);
    await room.sweep();
    expect(ann.closed?.code).toBe(4000);
    expect(state.getWebSockets()).toEqual([ann]);
    expect(state.alarm).toBeNull();
  });

  it("joining with an expired session gets no list, sets no alarm and never shows up", async () => {
    const { room, join, state } = cfRoom();
    const late = await join({ id: 4, login: "late", write: true, exp: 1000 });
    expect(late.closed).toEqual({ code: 4001, reason: "Session expired." });
    expect(late.got).toEqual([]);
    expect(state.alarm).toBeNull();
    // Messages after the expiry close it again and never add it to the list.
    room.message(late, JSON.stringify({ regions: ["nordland"] }));
    expect(room.list()).toEqual([]);
    expect(late.sendsAfterClose).toBe(0);
  });

  it("answers a ping that reached the room with pong, counts it as seen, and doesn't broadcast", async () => {
    const { room, join, tick } = cfRoom();
    const ann = await join({ id: 1, login: "ann", write: true });
    const bo = await join({ id: 2, login: "bo", write: true });
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    const boBefore = bo.got.length;
    tick(STALE_MS - 1_000);
    room.message(ann, "ping");
    expect(ann.got.at(-1)).toBe("pong");
    expect(bo.got.length).toBe(boBefore);
    // Past STALE_MS since joining, but not since the ping: ann stays; bo (silent) is dropped.
    tick(2_000);
    await room.sweep();
    expect(ann.closed).toBeNull();
    expect(bo.closed?.code).toBe(4000);
    // The ping didn't lose ann's regions.
    expect(room.list().map((e) => [e.login, e.regions])).toEqual([["ann", ["nordland"]]]);
  });

  it("accepts up to MAX_EDITING_REGIONS regions and ignores a longer list", async () => {
    const { room, join } = cfRoom();
    const ann = await join({ id: 1, login: "ann", write: true });
    const ids = (n: number) => Array.from({ length: n }, (_, i) => `r${i}`);
    room.message(ann, JSON.stringify({ regions: ids(MAX_EDITING_REGIONS) }));
    expect(room.list()[0].regions).toHaveLength(MAX_EDITING_REGIONS);
    const n = ann.got.length;
    room.message(ann, JSON.stringify({ regions: ids(MAX_EDITING_REGIONS + 1) }));
    expect(room.list()[0].regions).toEqual(ids(MAX_EDITING_REGIONS));
    expect(ann.got.length).toBe(n);
    // Duplicates collapse; a list mixing a bad id is ignored as a whole.
    room.message(ann, JSON.stringify({ regions: ["a", "a", "b"] }));
    expect(room.list()[0].regions).toEqual(["a", "b"]);
    room.message(ann, JSON.stringify({ regions: ["c", "Bad Id"] }));
    expect(room.list()[0].regions).toEqual(["a", "b"]);
    room.message(ann, JSON.stringify({ regions: [] }));
    expect(room.list()).toEqual([]);
  });
});

describe("EditingRoom.fetch", () => {
  const upgrade = (actor?: string) => new Request("https://room/editing", { headers: { Upgrade: "websocket", ...(actor === undefined ? {} : { "X-Editing-Actor": actor }) } });
  let pairs: CfSock[][];
  beforeEach(() => {
    pairs = [];
    vi.stubGlobal(
      "WebSocketRequestResponsePair",
      class {
        constructor(
          readonly request: string,
          readonly response: string,
        ) {}
      },
    );
    vi.stubGlobal(
      "WebSocketPair",
      class {
        0 = new CfSock();
        1 = new CfSock();
        constructor() {
          pairs.push([this[0], this[1]]);
        }
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sets up the ping auto-response", () => {
    const state = new CfState();
    new EditingRoom(state, {} as never);
    expect(state.autoResponse).toEqual({ request: "ping", response: "pong" });
  });

  it("refuses requests that aren't a WebSocket upgrade", async () => {
    const res = await new EditingRoom(new CfState(), {} as never).fetch(new Request("https://room/editing", { headers: { "X-Editing-Actor": JSON.stringify({ id: 1, login: "ann", write: true }) } }));
    expect(res.status).toBe(426);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(pairs).toEqual([]);
  });

  it.each([
    ["no actor", undefined],
    ["bad JSON", "{"],
    ["null", "null"],
    ["a non-integer id", JSON.stringify({ id: 1.5, login: "ann", write: true })],
    ["an unsafe id", JSON.stringify({ id: 2 ** 60, login: "ann", write: true })],
    ["a missing login", JSON.stringify({ id: 1, write: true })],
    ["a string exp", JSON.stringify({ id: 1, login: "ann", write: true, exp: "soon" })],
  ])("refuses an upgrade with %s", async (_label, actor) => {
    const state = new CfState();
    const res = await new EditingRoom(state, {} as never).fetch(upgrade(actor));
    expect(res.status).toBe(400);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(pairs).toEqual([]);
    expect(state.socks).toEqual([]);
  });

  it("accepts a valid upgrade: the server end joins the room and the client end is returned", async () => {
    // Node's Response rejects status 101, so stand in a minimal one for the upgrade response.
    vi.stubGlobal(
      "Response",
      class {
        readonly status: number;
        readonly webSocket: unknown;
        readonly headers: Headers;
        constructor(_body: unknown, init: ResponseInit & { webSocket?: unknown }) {
          this.status = init.status ?? 200;
          this.webSocket = init.webSocket;
          this.headers = new Headers(init.headers);
        }
      },
    );
    const state = new CfState();
    const res = (await new EditingRoom(state, {} as never).fetch(upgrade(JSON.stringify({ id: 1, login: "ann", write: true, exp: 9_999_999_999 })))) as unknown as { status: number; webSocket: unknown; headers: Headers };
    expect(res.status).toBe(101);
    expect(pairs).toHaveLength(1);
    const [client, server] = pairs[0];
    expect(res.webSocket).toBe(client);
    expect(res.headers.get("Sec-WebSocket-Protocol")).toBe("presence");
    expect(state.socks).toEqual([server]);
    expect(server.last()).toEqual([]);
    expect(server.deserializeAttachment()).toMatchObject({ id: 1, login: "ann", write: true, exp: 9_999_999_999, regions: [] });
  });
});

describe("presence broadcast and expired sessions (review hardening)", () => {
  it("doesn't send the list to a socket whose session expired before the sweep, and closes it", async () => {
    let now = 1_000_000;
    const state = new FakeState();
    const room = new PresenceRoom(state, () => now);
    const ann = new FakeSock(state);
    await room.join(ann, { id: 1, login: "ann", write: true, exp: 1010 });
    const viewer = new FakeSock(state);
    await room.join(viewer, { id: 5, login: "vi", write: false, exp: 1010 });
    const bo = new FakeSock(state);
    await room.join(bo, { id: 2, login: "bo", write: true, exp: 2000 });
    room.message(ann, JSON.stringify({ regions: ["nordland"] }));
    const annGot = ann.got.length;
    const viewerGot = viewer.got.length;

    // Both sessions expire; no sweep has run. Bo's change makes the room broadcast.
    now = 1_011_000;
    room.message(bo, JSON.stringify({ regions: ["south"] }));
    expect(ann.got.length).toBe(annGot);
    expect(viewer.got.length).toBe(viewerGot);
    expect(ann.closed).toEqual({ code: 4001, reason: "Session expired." });
    expect(viewer.closed).toEqual({ code: 4001, reason: "Session expired." });
    expect(bo.last()).toEqual([{ login: "bo", regions: ["south"] }]);
    // Ann's regions were cleared before the close, so the close handler doesn't broadcast again.
    const boGot = bo.got.length;
    room.closed(ann);
    expect(bo.got.length).toBe(boGot);
  });

  it("closes a person's sockets past the per-person cap, and counts only live ones", async () => {
    let now = 1_000_000;
    const state = new FakeState();
    const room = new PresenceRoom(state, () => now);
    const mine: FakeSock[] = [];
    for (let i = 0; i < MAX_SOCKETS_PER_PERSON; i++) {
      const s = new FakeSock(state);
      await room.join(s, { id: 1, login: "ann", write: true, exp: i === 0 ? 1001 : 9999 });
      mine.push(s);
    }
    const extra = new FakeSock(state);
    await room.join(extra, { id: 1, login: "ann", write: true, exp: 9999 });
    expect(extra.closed?.code).toBe(4008);
    expect(mine.every((s) => !s.closed)).toBe(true);
    const other = new FakeSock(state);
    await room.join(other, { id: 2, login: "bo", write: true, exp: 9999 });
    expect(other.closed).toBeNull();
    // Once one of them has expired, there is room again.
    now = 1_002_000;
    const again = new FakeSock(state);
    await room.join(again, { id: 1, login: "ann", write: true, exp: 9999 });
    expect(again.closed).toBeNull();
  });
});
