/**
 * Admin API collaboration routes (worker/src/collab.ts, proposals.ts, comments.ts and the EditingRoom Durable Object in
 * index.ts): the live editing socket, suggested changes and reviewer comments, including what follows a region when
 * its owner changes. Setup: tests/worker-harness.ts.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { GitHub, NotListed } from "../src/admin/github.ts";
import { EditingRoom } from "../worker/src/index.ts";
import { cleanText } from "../worker/src/comments.ts";
import { headCodePoints } from "../worker/src/proposals.ts";
import { validateCategories } from "../worker/src/generated/validators.js";
import { ACCESS, ADMIN, ANN, API, BO, MANAGER, MemoryKV, OWNER, REPO, SIMON, STRANGER, bearer, call, client, env, head, kv, mock, put, region, session, tryCommit, useAdminApi } from "./worker-harness.ts";

useAdminApi();

describe("admin API sign-in", () => {
  it("lets signed-in people from the admin page into the live editing room, and nobody else", async () => {
    const seen: Request[] = [];
    env.EDITING_ROOM = {
      idFromName: (n: string) => n,
      get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response("room", { status: 200 })) }),
    };
    const ws = async (a: { id: number; login: string } | null, headers: Record<string, string> = {}) =>
      call(`${API}/editing/live`, {
        headers: { Upgrade: "websocket", Origin: new URL(ADMIN).origin, ...(a ? { "Sec-WebSocket-Protocol": `presence, ${await session(a)}` } : {}), ...headers },
      });
    expect((await ws(ANN)).status).toBe(200);
    expect(JSON.parse(seen[0].headers.get("X-Editing-Actor")!)).toEqual({ id: ANN.id, login: ANN.login, write: true, exp: expect.any(Number) });
    expect(seen[0].headers.get("Upgrade")).toBe("websocket");
    // No token, a forged one, someone not on the list, another site, or no upgrade: never reaches the room.
    expect((await ws(null)).status).toBe(401);
    expect((await ws(null, { "Sec-WebSocket-Protocol": "presence, x.y" })).status).toBe(401);
    expect((await ws(STRANGER)).status).toBe(403);
    expect((await ws(ANN, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await call(`${API}/editing/live`, { headers: { Origin: new URL(ADMIN).origin } })).status).toBe(426);
    expect(seen).toHaveLength(1);
    // The old KV-backed endpoints are gone, and nothing here touches KV.
    expect((await call(`${API}/editing`, { headers: await bearer(ANN) })).status).toBe(404);
    expect(kv.puts).toBe(0);
    expect(kv.lists).toBe(0);
  });
});

describe("suggested changes", () => {
  const suggestion = (id: string, by: { id: number; login: string }, extra: Record<string, unknown> = {}) => JSON.parse(region(id, id === "ann-land" ? ANN : SIMON, by, extra));
  const send = (gh: GitHub, id: string, by: { id: number; login: string }, note = "moved the border", extra: Record<string, unknown> = {}) => gh.suggest(id, suggestion(id, by, extra), note);

  it("lets someone who can't edit a region suggest a change, and nothing reaches the repository", async () => {
    const before = head();
    const s = await send(await client(ANN), "simon-land", ANN, "moved the border", { color: "#112233" });
    expect(s).toMatchObject({ id: `simon-land~${ANN.id}`, region: "simon-land", status: "pending", owner: SIMON.id, note: "moved the border" });
    expect(head()).toBe(before);
    expect(mock.read("main", "content/regions/simon-land.json")).toBe(region("simon-land", SIMON));
  });

  it("is seen by the sender and the people who may edit that region, not by others", async () => {
    await send(await client(ANN), "simon-land", ANN);
    expect((await (await client(ANN)).suggestions()).map((x) => x.id)).toEqual([`simon-land~${ANN.id}`]);
    expect((await (await client(SIMON)).suggestions()).length).toBe(1); // the region's creator
    expect((await (await client(BO)).suggestions()).length).toBe(1); // may edit others' regions
    expect((await (await client(OWNER)).suggestions()).length).toBe(1);
    expect((await (await client(MANAGER)).suggestions()).length).toBe(0);
    expect((await (await client(MANAGER)).suggestion(`simon-land~${ANN.id}`).catch((e: Error) => e.message))).toMatch(/can't see/);
    expect((await (await client(BO)).suggestion(`simon-land~${ANN.id}`)).feature.id).toBe("simon-land");
  });

  it("refuses suggestions for missing regions, other ids, bad shapes and people without Create regions", async () => {
    const ann = await client(ANN);
    await expect(send(ann, "nowhere", ANN)).rejects.toThrow(/no map "nowhere"/);
    await expect(ann.suggest("simon-land", suggestion("ann-land", ANN), "")).rejects.toThrow(/must have the id/);
    await expect(ann.suggest("simon-land", { ...suggestion("simon-land", ANN), geometry: 5 }, "")).rejects.toThrow(/schema/);
    // Too big to check (worker/src/http.ts sizeProblem): refused as a schema failure before the schema looks at it.
    const legend = Array.from({ length: 1000 }, () => ({ label: 1, color: 2 }));
    await expect(ann.suggest("simon-land", suggestion("simon-land", ANN, { legend }), "")).rejects.toThrow(/doesn't match its schema: properties\.legend has more than 192 entries/);
    await expect(ann.suggest("../x", suggestion("simon-land", ANN), "")).rejects.toThrow(/Bad map id/);
    await expect(client(STRANGER)).rejects.toBeInstanceOf(NotListed);
    const viewer = { id: 5009, login: "viewer" };
    expect(await tryCommit(await client(OWNER), [put("content/access.json", JSON.stringify({ users: [...ACCESS.users, { ...viewer, permissions: ["maps"] }] }) + "\n")])).toBeNull();
    await expect(send(await client(viewer), "simon-land", viewer)).rejects.toThrow(/permission to suggest/);
  });

  it("keeps one pending suggestion per person per region (sending again replaces it) and at most 15 waiting", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN, "first");
    await send(ann, "simon-land", ANN, "second");
    const list = await ann.suggestions();
    expect(list.length).toBe(1);
    expect(list[0].note).toBe("second");
    const owner = await client(OWNER);
    expect(await tryCommit(owner, [...Array.from({ length: 15 }, (_, i) => put(`content/regions/r${i}.json`, region(`r${i}`, SIMON, OWNER))), put("content/regions/one-more.json", region("one-more", SIMON, OWNER))])).toBeNull();
    for (let i = 0; i < 14; i++) await send(ann, `r${i}`, ANN);
    await expect(send(ann, "r14", ANN)).rejects.toThrow(/already have 15/);
  });

  it("lets only people who may edit the region accept or decline, once", async () => {
    await send(await client(ANN), "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await expect((await client(ANN)).decideSuggestion(id, "accepted")).rejects.toThrow(/your own suggestion/);
    await expect((await client(MANAGER)).decideSuggestion(id, "declined")).rejects.toThrow(/can't decide|can't see/);
    await (await client(SIMON)).decideSuggestion(id, "declined", "keep the old border");
    const after = (await (await client(ANN)).suggestions())[0];
    expect(after).toMatchObject({ status: "declined", decidedBy: "LoopSimon", reason: "keep the old border" });
    await expect((await client(OWNER)).decideSuggestion(id, "accepted")).rejects.toThrow(/already declined/);
  });

  it("is accepted by saving the region as the reviewer, which the normal permission checks allow", async () => {
    await send(await client(ANN), "simon-land", ANN, "", { color: "#112233" });
    const id = `simon-land~${ANN.id}`;
    const simon = await client(SIMON);
    const sug = await simon.suggestion(id);
    // Same creator as the region, saved by the reviewer.
    const feature = { ...sug.feature, properties: { ...sug.feature.properties, created: "2026-11-12T10:00:00Z", createdBy: SIMON, updatedBy: SIMON } };
    expect(await tryCommit(simon, [put("content/regions/simon-land.json", JSON.stringify(feature) + "\n")])).toBeNull();
    await simon.decideSuggestion(id, "accepted");
    expect((await (await client(ANN)).suggestions())[0].status).toBe("accepted");
    expect(JSON.parse(mock.read("main", "content/regions/simon-land.json")!).properties.color).toBe("#112233");
  });

  it("lets the sender withdraw, and the reviewer clear a decided one, but not a pending one", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await expect((await client(SIMON)).removeSuggestion(id)).rejects.toThrow(/Only the person who sent/);
    await ann.removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
    await send(ann, "simon-land", ANN);
    await (await client(SIMON)).decideSuggestion(id, "declined");
    await (await client(SIMON)).removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
  });

  it("lets a region's new owner clear old decided proposals after an ownership transfer", async () => {
    const ann = await client(ANN);
    await send(ann, "simon-land", ANN);
    const id = `simon-land~${ANN.id}`;
    await (await client(SIMON)).decideSuggestion(id, "declined");
    // Transfer simon-land from SIMON to MANAGER (neither has editOthers).
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    await expect((await client(SIMON)).removeSuggestion(id)).rejects.toThrow(/Only the person who sent/);
    await (await client(MANAGER)).removeSuggestion(id);
    expect((await ann.suggestions()).length).toBe(0);
  });

  it("checks the live region owner on getProposal and keeps KV metadata under 1024 bytes", async () => {
    const longId = "r".repeat(64);
    expect(await tryCommit(await client(OWNER), [put(`content/regions/${longId}.json`, region(longId, SIMON, OWNER))])).toBeNull();
    const ann = await client(ANN);
    // 160 4-byte emojis + escaped control chars would easily blow past KV's 1024-byte metadata limit without byte clipping.
    const heavyNote = "🎉\u0000\"".repeat(80);
    const heavyReason = "🗺️\u0007\\".repeat(60);
    await ann.suggest(longId, JSON.parse(region(longId, SIMON, ANN)), heavyNote);
    const id = `${longId}~${ANN.id}`;
    await (await client(SIMON)).decideSuggestion(id, "declined", heavyReason);
    const meta = kv.data.get(`p:${id}`);
    expect(new TextEncoder().encode(JSON.stringify(meta)).length).toBeLessThanOrEqual(1024);

    // After ownership transfer from SIMON to MANAGER, getProposal enforces the live owner.
    expect(await tryCommit(await client(OWNER), [put(`content/regions/${longId}.json`, region(longId, MANAGER, OWNER))])).toBeNull();
    await expect((await client(SIMON)).suggestion(id)).rejects.toThrow(/can't see/);
    const seenByMgr = await (await client(MANAGER)).suggestion(id);
    expect(seenByMgr.owner).toBe(MANAGER.id);
  });

  it("lets people who can edit a region propose too, but never decide their own", async () => {
    const bo = await client(BO);
    await send(bo, "simon-land", BO, "for Simon to check");
    const id = `simon-land~${BO.id}`;
    await expect(bo.decideSuggestion(id, "accepted")).rejects.toThrow(/your own suggestion/);
    await expect(bo.decideSuggestion(id, "declined")).rejects.toThrow(/your own suggestion/);
    // Others who may edit it can: the region's creator, and the owner.
    expect((await (await client(SIMON)).suggestions()).map((x) => x.id)).toContain(id);
    await (await client(SIMON)).decideSuggestion(id, "accepted");
    // The owner proposes on their own region; an editor decides.
    await send(await client(OWNER), "old-land", OWNER);
    const oid = `old-land~${OWNER.id}`;
    await expect((await client(OWNER)).decideSuggestion(oid, "accepted")).rejects.toThrow(/your own suggestion/);
    await (await client(BO)).decideSuggestion(oid, "declined");
    expect((await (await client(OWNER)).suggestions()).find((x) => x.id === oid)?.status).toBe("declined");
  });

  it("answers 501 where there's no key-value store", async () => {
    env.WAITING = undefined;
    await expect((await client(ANN)).suggestions()).rejects.toThrow(/aren't set up/);
  });
});

describe("reviewer comments", () => {
  it("lets anyone listed comment; the author and people who may edit the region see it, nothing reaches the repository", async () => {
    const before = head();
    const kv = env.WAITING as unknown as MemoryKV;
    const c = await (await client(ANN)).addComment("simon-land", "  border looks   off here ", 5.123456, -3);
    expect(c).toMatchObject({ region: "simon-land", text: "border looks off here", lon: 5.1235, lat: -3, owner: SIMON.id, status: "open", by: { login: ANN.login } });
    expect(head()).toBe(before);
    expect((await (await client(ANN)).comments("simon-land")).length).toBe(1);
    expect((await (await client(SIMON)).comments()).length).toBe(1);
    expect((await (await client(BO)).comments("simon-land")).length).toBe(1);
    expect((await (await client(MANAGER)).comments()).length).toBe(0);
    expect((await (await client(SIMON)).comments("ann-land")).length).toBe(0);
    // Reads never list: one get each.
    expect(kv.lists).toBe(0);
  });

  it("lets only editors of the region resolve, reopen; the author or an editor delete", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "hi", 1, 1);
    await expect((await client(ANN)).setCommentStatus(c.id, "resolved")).rejects.toThrow(/can't resolve/);
    const done = await (await client(SIMON)).setCommentStatus(c.id, "resolved");
    expect(done).toMatchObject({ status: "resolved", resolvedBy: SIMON.login });
    expect((await (await client(SIMON)).setCommentStatus(c.id, "open")).resolvedBy).toBeUndefined();
    await expect((await client(MANAGER)).removeComment(c.id)).rejects.toThrow(/Only the person/);
    await (await client(ANN)).removeComment(c.id);
    expect((await (await client(SIMON)).comments()).find((x) => x.id === c.id)).toBeUndefined();
    const d = await (await client(ANN)).addComment("simon-land", "again", 1, 1);
    await (await client(BO)).removeComment(d.id);
  });

  it("refuses empty text, missing regions, bad spots, strangers and more than 20 open", async () => {
    const ann = await client(ANN);
    await expect(ann.addComment("simon-land", "   ", 1, 1)).rejects.toThrow(/Write something/);
    await expect(ann.addComment("nope", "x", 1, 1)).rejects.toThrow(/no map/);
    await expect(ann.addComment("simon-land", "x", 999, 1)).rejects.toThrow(/spot/);
    await expect(ann.addComment("../x", "x", 1, 1)).rejects.toThrow(/Bad map/);
    expect((await ann.addComment("simon-land", "x".repeat(500), 1, 1)).text.length).toBe(240);
    for (let i = 0; i < 19; i++) await ann.addComment("simon-land", `c${i}`, 1, 1);
    await expect(ann.addComment("simon-land", "one too many", 1, 1)).rejects.toThrow(/20 open/);
    await expect(new GitHub(await session(STRANGER), REPO, API).comments()).rejects.toThrow();
  });

  it("prunes expired comments on read and blocks mutating them", async () => {
    const oldOpen = new Date(Date.now() - 181 * 86400_000).toISOString();
    const oldResolved = new Date(Date.now() - 15 * 86400_000).toISOString();
    const freshAt = new Date().toISOString();
    await kv.put(
      "comments",
      JSON.stringify([
        { id: "simon-land~00000001", region: "simon-land", by: ANN, at: oldOpen, text: "expired open", lon: 1, lat: 1, owner: SIMON.id, status: "open" },
        { id: "simon-land~00000002", region: "simon-land", by: ANN, at: freshAt, text: "expired resolved", lon: 1, lat: 1, owner: SIMON.id, status: "resolved", resolvedBy: SIMON.login, resolvedAt: oldResolved },
        { id: "simon-land~00000003", region: "simon-land", by: ANN, at: freshAt, text: "live", lon: 1, lat: 1, owner: SIMON.id, status: "open" },
      ]),
    );
    const list = await (await client(SIMON)).comments("simon-land");
    expect(list.map((c) => c.id)).toEqual(["simon-land~00000003"]);
    await expect((await client(SIMON)).setCommentStatus("simon-land~00000001", "resolved")).rejects.toThrow(/gone|expired/);
    await expect((await client(SIMON)).setCommentStatus("simon-land~00000002", "open")).rejects.toThrow(/gone|expired/);
    await expect((await client(ANN)).removeComment("simon-land~00000001")).rejects.toThrow(/gone|expired/);
  });

  it("prunes expired comments before checking total and per-person caps", async () => {
    const oldOpen = new Date(Date.now() - 181 * 86400_000).toISOString();
    const oldResolved = new Date(Date.now() - 15 * 86400_000).toISOString();
    const expired = Array.from({ length: 800 }, (_, i) => ({
      id: `simon-land~${i.toString(16).padStart(8, "0")}`,
      region: "simon-land",
      by: i < 20 ? ANN : BO,
      at: oldOpen,
      text: `old ${i}`,
      lon: 1,
      lat: 1,
      owner: SIMON.id,
      status: i < 20 ? "open" : "resolved",
      ...(i >= 20 ? { resolvedBy: SIMON.login, resolvedAt: oldResolved } : {}),
    }));
    await kv.put("comments", JSON.stringify(expired));
    const posted = await (await client(ANN)).addComment("simon-land", "fresh comment", 2, 3);
    expect(posted.text).toBe("fresh comment");
    const stored = JSON.parse((await kv.get("comments"))!) as { id: string }[];
    expect(stored.map((x) => x.id)).toEqual([posted.id]);
  });

  it("answers 501 where there's no key-value store", async () => {
    env.WAITING = undefined;
    await expect((await client(ANN)).comments()).rejects.toThrow(/aren't set up/);
  });
});

describe("review hardening: comments in the Durable Object, request sizes", () => {
  /** Durable Object storage that yields on every call, so ops that weren't applied one at a time would interleave. */
  class SlowStorage {
    data = new Map<string, unknown>();
    async get(key: string) {
      await new Promise((r) => setTimeout(r, 1));
      return this.data.get(key);
    }
    async put(key: string, value: string) {
      await new Promise((r) => setTimeout(r, 1));
      this.data.set(key, value);
    }
    async getAlarm() {
      return null;
    }
    async setAlarm() {}
  }
  let rooms: Map<string, { room: EditingRoom; storage: SlowStorage }>;
  const roomOf = (name: string) => {
    let r = rooms.get(name);
    if (!r) {
      const storage = new SlowStorage();
      const state = { storage, setWebSocketAutoResponse() {}, acceptWebSocket() {}, getWebSockets: () => [], getWebSocketAutoResponseTimestamp: () => null };
      r = { room: new EditingRoom(state, env), storage };
      rooms.set(name, r);
    }
    return r;
  };
  beforeEach(() => {
    (globalThis as { WebSocketRequestResponsePair?: unknown }).WebSocketRequestResponsePair ??= class {};
    rooms = new Map();
    env.EDITING_ROOM = { idFromName: (n: string) => n, get: (id: unknown) => ({ fetch: (req: Request) => roomOf(id as string).room.fetch(req) }) };
  });

  it("keeps every comment when people post at once, and the per-person cap holds", async () => {
    const ann = await client(ANN);
    const simon = await client(SIMON);
    const results = await Promise.allSettled([
      ...Array.from({ length: 25 }, (_, i) => ann.addComment("simon-land", `a${i}`, 1, 1)),
      ...Array.from({ length: 5 }, (_, i) => simon.addComment("simon-land", `s${i}`, 2, 2)),
    ]);
    const ok = results.filter((r) => r.status === "fulfilled");
    expect(ok.length).toBe(25);
    expect(results.filter((r) => r.status === "rejected").every((r) => /20 open/.test(String((r as PromiseRejectedResult).reason)))).toBe(true);
    const all = await simon.comments("simon-land");
    expect(all.length).toBe(25);
    expect(all.filter((c) => c.by.login === ANN.login).length).toBe(20);
    // Nothing went to KV.
    expect(await kv.get("comments")).toBeNull();
  });

  it("never brings back a comment deleted while someone resolves it", async () => {
    const ann = await client(ANN);
    const simon = await client(SIMON);
    for (let i = 0; i < 5; i++) {
      const c = await ann.addComment("simon-land", `c${i}`, 1, 1);
      await Promise.allSettled([simon.setCommentStatus(c.id, "resolved"), ann.removeComment(c.id)]);
      expect((await simon.comments()).find((x) => x.id === c.id)).toBeUndefined();
    }
  });

  it("moves the old KV list over on first use and leaves the KV key alone", async () => {
    const legacy = [{ id: "simon-land~0000000a", region: "simon-land", by: ANN, at: new Date().toISOString(), text: "from KV", lon: 1, lat: 1, owner: SIMON.id, status: "open" }];
    await kv.put("comments", JSON.stringify(legacy));
    const simon = await client(SIMON);
    expect((await simon.comments()).map((c) => c.text)).toEqual(["from KV"]);
    const posted = await (await client(ANN)).addComment("simon-land", "new", 1, 1);
    expect((await simon.comments()).map((c) => c.id).sort()).toEqual([posted.id, "simon-land~0000000a"].sort());
    await simon.setCommentStatus("simon-land~0000000a", "resolved");
    expect(JSON.parse((await kv.get("comments"))!)).toEqual(legacy);
    // A later change to KV is never read again.
    await kv.put("comments", "[]");
    expect((await simon.comments()).length).toBe(2);
    expect(rooms.has("comments")).toBe(true);
    expect(rooms.get("editing")).toBeUndefined();
  });

  it("passes refusals from the Durable Object on with their status", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "hi", 1, 1);
    await expect((await client(ANN)).setCommentStatus(c.id, "resolved")).rejects.toThrow(/can't resolve/);
    await expect((await client(SIMON)).setCommentStatus("simon-land~ffffffff", "resolved")).rejects.toThrow(/gone/);
    await expect((await client(MANAGER)).removeComment(c.id)).rejects.toThrow(/Only the person/);
  });

  it("refuses JSON bodies over the cap, by Content-Length and while streaming, before parsing them", async () => {
    const hdr = { ...(await bearer(ANN)), "Content-Type": "application/json" };
    const huge = JSON.stringify({ region: "simon-land", text: "x".repeat(70 * 1024), lon: 1, lat: 1 });
    expect((await call(`${API}/comments`, { method: "POST", headers: hdr, body: huge })).status).toBe(413);
    expect((await call(`${API}/comments`, { method: "POST", headers: { ...hdr, "Content-Length": String(10 * 1024 * 1024) }, body: "{}" })).status).toBe(413);
    // No Content-Length: a stream that keeps going is cut off once it passes the cap.
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(ctl) {
        sent += 16 * 1024;
        if (sent > 4 * 1024 * 1024) ctl.close();
        else ctl.enqueue(new Uint8Array(16 * 1024).fill(32));
      },
    });
    const r = await call(`${API}/comments`, { method: "POST", headers: hdr, body: stream, duplex: "half" } as RequestInit);
    expect(r.status).toBe(413);
    expect(sent).toBeLessThan(256 * 1024);
    expect((await call(`${API}/prefs`, { method: "PUT", headers: hdr, body: JSON.stringify({ seed: "#123456", mode: "dark", pad: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/proposals/simon-land~${ANN.id}/declined`, { method: "POST", headers: hdr, body: JSON.stringify({ reason: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/gh/repos/${REPO}/git/refs/heads/main`, { method: "PATCH", headers: hdr, body: JSON.stringify({ sha: "x".repeat(70 * 1024) }) })).status).toBe(413);
    expect((await call(`${API}/gh/repos/${REPO}/git/trees`, { method: "POST", headers: hdr, body: JSON.stringify({ base_tree: "x", tree: [], pad: "x".repeat(1100 * 1024) }) })).status).toBe(413);
    // Ordinary bodies still go through.
    expect((await call(`${API}/comments`, { method: "POST", headers: hdr, body: JSON.stringify({ region: "simon-land", text: "fine", lon: 1, lat: 1 }) })).status).toBe(201);
  });

  it("clips comment text the same way as before, without copying the whole string", () => {
    const old = (s: unknown) => {
      let t = typeof s === "string" ? [...s.trim().replace(/\s+/g, " ")].slice(0, 240).join("") : "";
      while (new TextEncoder().encode(t).length > 480) t = [...t].slice(0, -1).join("");
      return t;
    };
    const parts = ["a", "b", " ", "  ", "\n\t", "é", "あ", "😀", "\u00a0", "x".repeat(50)];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    for (let i = 0; i < 500; i++) {
      const s = Array.from({ length: Math.floor(rnd() * 120) }, () => parts[Math.floor(rnd() * parts.length)]).join("");
      expect(cleanText(s)).toBe(old(s));
    }
    expect(cleanText(42)).toBe("");
    expect(cleanText(" ".repeat(2_000_000) + "end")).toBe("end");
    expect(cleanText("y".repeat(5_000_000)).length).toBe(240);
    expect(headCodePoints("😀😀😀", 2)).toBe("😀😀");
    expect(headCodePoints("ab", 5)).toBe("ab");
  });

  it("counts string lengths in code points in the generated validators", () => {
    const cats = (name: string) => ({ categories: [{ id: "f", name, regions: [] }] });
    expect(validateCategories(cats("😀".repeat(60)))).toBe(true);
    expect(validateCategories(cats("😀".repeat(61)))).toBe(false);
    expect(validateCategories(cats("x".repeat(2_000_000)))).toBe(false);
  });
});

describe("review fixes: commit checks, owner snapshots, live sockets, limits", () => {
  it("moves comments to a region's new owner when it is transferred", async () => {
    const c = await (await client(ANN)).addComment("simon-land", "check this", 1, 1);
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    expect((await (await client(MANAGER)).comments()).map((x) => x.id)).toEqual([c.id]);
    expect(await (await client(SIMON)).comments()).toEqual([]);
  });

  it("lists suggestions by who owns their region now", async () => {
    await (await client(ANN)).suggest("simon-land", JSON.parse(region("simon-land", SIMON, ANN)), "");
    expect(await tryCommit(await client(OWNER), [put("content/regions/simon-land.json", region("simon-land", MANAGER, OWNER))])).toBeNull();
    expect((await (await client(MANAGER)).suggestions()).map((x) => x.id)).toEqual([`simon-land~${ANN.id}`]);
    expect(await (await client(SIMON)).suggestions()).toEqual([]);
  });

  it("reads every page of the suggestions list", async () => {
    class PagedKV extends MemoryKV {
      async list(opts?: { prefix?: string; cursor?: string }) {
        this.lists++;
        const all = [...this.data].filter(([k]) => k.startsWith(opts?.prefix ?? "")).map(([name, metadata]) => ({ name, metadata }));
        const at = Number(opts?.cursor ?? 0);
        const done = at + 1 >= all.length;
        return { keys: all.slice(at, at + 1), list_complete: done, ...(done ? {} : { cursor: String(at + 1) }) };
      }
    }
    env.PROPOSALS = new PagedKV();
    const owner = await client(OWNER);
    expect(await tryCommit(owner, [put("content/regions/r1.json", region("r1", SIMON, OWNER)), put("content/regions/r2.json", region("r2", SIMON, OWNER))])).toBeNull();
    const ann = await client(ANN);
    for (const id of ["r1", "r2", "simon-land"]) await ann.suggest(id, JSON.parse(region(id, SIMON, ANN)), "");
    expect((await ann.suggestions()).length).toBe(3);
  });

  it("ends a live socket's authorization long before a 30-day session does", async () => {
    const seen: Request[] = [];
    env.EDITING_ROOM = { idFromName: (n: string) => n, get: () => ({ fetch: async (r: Request) => (seen.push(r), new Response("room")) }) };
    const token = await session(ANN, 30 * 24);
    await call(`${API}/editing/live`, { headers: { Upgrade: "websocket", Origin: new URL(ADMIN).origin, "Sec-WebSocket-Protocol": `presence, ${token}` } });
    const { exp } = JSON.parse(seen[0].headers.get("X-Editing-Actor")!) as { exp: number };
    expect(exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 15 * 60);
    expect(exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });
});
