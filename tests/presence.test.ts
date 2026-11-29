import { describe, expect, it } from "vitest";
import { editingNote, joinNames, othersOn } from "../src/admin/editor/presence.ts";
import { PresenceRoom, type RoomState, type Sock } from "../worker/src/presence.ts";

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
    expect(editingNote(new Map([["a", ["ann"]]]), ["a"])).toMatch(/^ann has this region open/);
    expect(editingNote(new Map([["a", ["ann"]], ["b", ["ann", "bo"]]]), ["a", "b"])).toMatch(/^ann and bo have one of these regions/);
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
