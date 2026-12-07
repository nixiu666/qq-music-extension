import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const source = readFileSync(new URL("../background.js", import.meta.url), "utf8");

const catalogs = {
  30: { total: 30, cap: 50 },
  50: { total: 50, cap: 50 },
  90: { total: 90, cap: 30 },
  120: { total: 120, cap: 50 },
  550: { total: 550, cap: 50 }
};

function mockFetch(url) {
  const parsed = new URL(url);
  const payload = JSON.parse(parsed.searchParams.get("data"));
  const param = payload.req_1.param;
  const spec = catalogs[param.disstid] || { total: 0, cap: 50 };
  const begin = Number(param.song_begin) || 0;
  const ask = Number(param.song_num) || 0;
  const count = Math.max(0, Math.min(spec.cap, ask, spec.total - begin));
  const songlist = [];
  for (let i = 0; i < count; i += 1) {
    const n = begin + i;
    songlist.push({
      mid: "m" + n,
      id: n + 1,
      name: "歌曲" + (n + 1),
      singer: [{ name: "歌手" }],
      interval: 180
    });
  }
  return Promise.resolve({
    ok: true,
    json: async () => ({
      req_1: { data: { total_song_num: spec.total, songlist } }
    })
  });
}

const chrome = {
  commands: { onCommand: { addListener() {} } },
  cookies: {
    onChanged: { addListener() {} },
    getAll: async () => [
      { name: "uin", value: "12345", domain: ".qq.com" },
      { name: "qm_keyst", value: "key", domain: ".qq.com" }
    ]
  },
  runtime: {
    onMessage: { addListener() {} },
    sendMessage: () => Promise.resolve()
  },
  storage: {
    local: {
      get: () => Promise.resolve({}),
      set: () => Promise.resolve()
    },
    session: {
      get: () => Promise.resolve({}),
      set: () => Promise.resolve()
    }
  },
  offscreen: { hasDocument: async () => false },
  tabs: { query: async () => [] }
};

const sandbox = {
  console,
  setTimeout,
  clearTimeout,
  URL,
  URLSearchParams,
  fetch: mockFetch,
  chrome,
  TextEncoder,
  TextDecoder,
  crypto,
  atob,
  btoa
};
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(source + "\nglobalThis.__api = { loadPlaylistSongs, fillPlaylist, pageContinues, pageSpan, playlistTotal, getDeck: () => deck, setDeck: (value) => { deck = value; } };", sandbox, {
  filename: fileURLToPath(new URL("../background.js", import.meta.url))
});

const api = sandbox.__api;

assert.equal(api.playlistTotal({ total_song_num: 12 }), 12);
assert.equal(api.playlistTotal({ dirinfo: { songnum: 80 } }), 80);
assert.equal(api.playlistTotal({ total_song_num: "120" }), 120);
assert.equal(api.playlistTotal(null), 0);

assert.equal(api.pageContinues({ songs: [], rawCount: 0, total: 120 }, 0), false);
assert.equal(api.pageContinues({ songs: new Array(50), rawCount: 50, total: 120 }, 0), true);
assert.equal(api.pageContinues({ songs: new Array(50), rawCount: 50, total: 50 }, 0), false);
assert.equal(api.pageContinues({ songs: new Array(30), rawCount: 30, total: 90 }, 0), true);
assert.equal(api.pageContinues({ songs: new Array(30), rawCount: 30, total: 90 }, 60), false);
assert.equal(api.pageContinues({ songs: new Array(20), rawCount: 20, total: 0 }, 0), false);
assert.equal(api.pageContinues({ songs: new Array(50), rawCount: 50, total: 0 }, 100), true);
assert.equal(api.pageSpan({ songs: new Array(48), rawCount: 50 }), 50);

async function collect(id) {
  const songs = [];
  const seen = new Set();
  let begin = 0;
  let guard = 0;
  let total = 0;
  while (guard < 40) {
    guard += 1;
    const page = await api.loadPlaylistSongs(id, begin);
    assert.equal(page.ok, true);
    if (page.total) total = page.total;
    page.songs.forEach((song) => {
      assert.equal(seen.has(song.mid), false);
      seen.add(song.mid);
      songs.push(song);
    });
    if (!page.hasMore) break;
    assert.ok(page.next > begin);
    begin = page.next;
  }
  return { songs, total };
}

const short = await collect(30);
assert.equal(short.songs.length, 30);
assert.equal(short.total, 30);

const exact = await api.loadPlaylistSongs(50, 0);
assert.equal(exact.songs.length, 50);
assert.equal(exact.hasMore, false);

const capped = await collect(90);
assert.equal(capped.songs.length, 90);
assert.equal(capped.songs[0].name, "歌曲1");
assert.equal(capped.songs[89].name, "歌曲90");

const long = await collect(120);
assert.equal(long.songs.length, 120);
assert.equal(long.songs[50].name, "歌曲51");
assert.equal(long.songs[119].name, "歌曲120");

const first = await api.loadPlaylistSongs(550, 0);
api.setDeck({
  playlistId: "550:1",
  songs: first.songs.slice(),
  index: 0
});
await api.fillPlaylist(550, "550:1");
const filled = api.getDeck().songs;
assert.equal(filled.length, 550);
assert.equal(new Set(filled.map((song) => song.mid)).size, 550);
assert.equal(filled[0].mid, "m0");
assert.equal(filled[549].mid, "m549");

api.setDeck({
  playlistId: "120:1",
  songs: long.songs.slice(),
  index: 3
});
await api.fillPlaylist(120, "120:1");
const same = api.getDeck().songs;
assert.equal(same.length, 120);
assert.equal(new Set(same.map((song) => song.mid)).size, 120);

console.log("歌单分页测试通过");
