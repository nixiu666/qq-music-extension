/* Service Worker：只转发命令和弹窗请求，不把播放状态留在内存里。 */

chrome.commands.onCommand.addListener((command) => {
  forwardCommand(command).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") return;

  if (message.type === "PLAYBACK") return;

  if (message.type === "OFFSCREEN_EVENT") {
    onOffscreenEvent(message);
    return;
  }

  if (message.type === "POPUP_STATUS") {
    popupStatus()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, reason: "error", tab: null, state: null }));
    return true;
  }

  if (message.type === "POPUP_COMMAND") {
    forwardCommand(message.command, message.seconds)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, reason: "error" }));
    return true;
  }

  if (message.type === "SET_VOLUME") {
    setPlaybackVolume(message.volume)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, volume: playbackVolume }));
    return true;
  }

  if (message.type === "LOGIN_STATUS") {
    readLogin()
      .then((login) => sendResponse({ ok: true, login: publicLogin(login) }))
      .catch(() => sendResponse({ ok: false, login: { loggedIn: false, uin: "" } }));
    return true;
  }

  if (message.type === "LOGIN_OPEN") {
    openLogin(message.kind)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, message: "二维码没有准备好。" }));
    return true;
  }

  if (message.type === "LOGIN_CANCEL") {
    stopQr()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "QR_STATE") {
    sendResponse(qrState());
    return;
  }

  if (message.type === "QR_TICK") {
    tickQr().catch(() => {});
    return;
  }

  if (message.type === "LOGIN_LOGOUT") {
    logout()
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "PLAYLISTS") {
    loadPlaylists()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, lists: [], reason: "error" }));
    return true;
  }

  if (message.type === "PLAY_PLAYLIST") {
    playPlaylist(message.id, message.name)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, reason: "error", message: "没有开始播放。" }));
    return true;
  }

  if (message.type === "PLAYLIST_SONGS") {
    loadPlaylistSongs(message.id, message.begin)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, songs: [], message: "歌单歌曲没有读出来。" }));
    return true;
  }

  if (message.type === "SEARCH") {
    searchSongs(message.query)
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, songs: [], message: "搜索没有完成，请再试一次。" }));
    return true;
  }

  if (message.type === "PLAY_SONG") {
    playSearchSong(message.song, {
      queue: message.queue,
      playlistId: message.playlistId,
      playlistName: message.playlistName
    })
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, message: "这首歌没有播起来。" }));
    return true;
  }

  if (message.type === "FAVORITE_SONG") {
    favoriteSong(message.song, { remove: Boolean(message.remove) })
      .then(sendResponse)
      .catch(() => sendResponse({
        ok: false,
        message: message.remove ? "取消收藏没有完成。" : "收藏没有完成。"
      }));
    return true;
  }
});

async function findQqMusicTab() {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: "https://y.qq.com/*" });
  } catch (err) {
    return null;
  }
  if (!tabs.length) return null;

  const audible = tabs.filter((tab) => tab.audible);
  const pool = audible.length ? audible : tabs;
  pool.sort((a, b) => {
    const recent = (b.lastAccessed || 0) - (a.lastAccessed || 0);
    if (recent) return recent;
    return (b.id || 0) - (a.id || 0);
  });
  return pool[0];
}

async function forwardCommand(command, seconds) {
  await deckReady;
  if (command === "cycle-mode") return cyclePlayMode();
  if (command === "seek" && deck && deck.songs.length) return seekDeck(seconds);
  if (deck && deck.songs.length) return controlDeck(command);
  const tab = await findQqMusicTab();
  if (!tab) return { ok: false, reason: "no-tab" };
  try {
    const response = await chrome.tabs.sendMessage(tab.id, {
      type: "COMMAND",
      command,
      seconds
    });
    return Object.assign({ ok: true, tabId: tab.id }, response || {});
  } catch (err) {
    return {
      ok: false,
      reason: "unreachable",
      tabId: tab.id,
      message: "QQ 音乐页面还不能接收指令，请刷新该标签页。"
    };
  }
}

async function popupStatus() {
  await volumeReady;
  await deckReady;
  const local = deckState();
  if (local) {
    let stored = null;
    try {
      const data = await chrome.storage.local.get("playback");
      stored = data.playback || null;
    } catch (err) {
      stored = null;
    }
    return { ok: true, tab: null, state: local, stored, volume: playbackVolume };
  }
  const tab = await findQqMusicTab();
  let stored = null;
  try {
    const data = await chrome.storage.local.get("playback");
    stored = data.playback || null;
  } catch (err) {
    stored = null;
  }
  if (!tab) return { ok: true, tab: null, state: null, stored, volume: playbackVolume };

  const summary = {
    id: tab.id,
    url: tab.url || "",
    audible: Boolean(tab.audible)
  };
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: "GET_STATE" });
    return {
      ok: true,
      tab: summary,
      state: response && response.state ? response.state : null,
      stored,
      volume: playbackVolume
    };
  } catch (err) {
    return {
      ok: false,
      reason: "unreachable",
      tab: summary,
      state: null,
      stored,
      volume: playbackVolume,
      message: "已打开 QQ 音乐，但页面需要刷新后才能控制。"
    };
  }
}

const PLAYER_URL = "https://y.qq.com/n/ryqq_v2/player";
const LOGIN_COOKIES = [
  "uin", "skey", "p_uin", "p_skey", "luin", "lskey", "p_luin", "p_lskey",
  "qm_keyst", "qqmusic_key", "qqmusic_uin", "wxopenid", "wxrefresh_token", "wxunionid",
  "login_type", "tmeLoginType", "wxuin", "psrf_qqaccess_token", "psrf_qqopenid",
  "psrf_qqrefresh_token", "psrf_qqunionid",
  "qrsig", "pt_login_sig", "pt_user_id", "pt_local_token"
];

let qr = null;
let loginAttempt = 0;

function parseUin(raw) {
  if (!raw) return "";
  let value = String(raw);
  try { value = decodeURIComponent(value); } catch (err) { /* 保持原值 */ }
  if (value.charAt(0) === "o") value = value.slice(1);
  if (!/^\d+$/.test(value) || value === "0") return "";
  return value;
}

async function readLogin() {
  const all = await chrome.cookies.getAll({ domain: "qq.com" });
  const map = {};
  all.forEach((cookie) => {
    if (map[cookie.name] == null) map[cookie.name] = cookie.value;
  });
  const weixin = map.login_type === "2";
  const uin = parseUin(map.qqmusic_uin) || parseUin(map.wxuin) || parseUin(map.uin) || parseUin(map.p_uin);
  const key = map.qm_keyst || map.qqmusic_key || map.p_skey || map.skey || "";
  return { loggedIn: Boolean(uin && key), uin: uin || "", weixin, key };
}

function notifyLogin(login) {
  const pending = chrome.runtime.sendMessage({ type: "LOGIN_CHANGED", login: publicLogin(login) });
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
}

function publicLogin(login) {
  return {
    loggedIn: Boolean(login && login.loggedIn),
    uin: login && login.uin || "",
    weixin: Boolean(login && login.weixin)
  };
}

function gtk5381(text) {
  let hash = 5381;
  const value = String(text || "");
  for (let i = 0; i < value.length; i += 1) hash += (hash << 5) + value.charCodeAt(i);
  return hash & 2147483647;
}

function hash33(text) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash += (hash << 5) + text.charCodeAt(i);
  return hash & 2147483647;
}

function bytesToDataUrl(buffer, mime) {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  const type = String(mime || "image/png").split(";")[0] || "image/png";
  return "data:" + type + ";base64," + btoa(text);
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function cookieValue(name) {
  const all = await chrome.cookies.getAll({ name });
  const preferred = all.find((cookie) => String(cookie.domain || "").indexOf("ptlogin2.qq.com") !== -1) || all[0];
  return preferred ? preferred.value : "";
}

function qrState() {
  if (!qr) return { ok: true, active: false };
  return {
    ok: true,
    active: true,
    image: qr.image || "",
    message: qr.message || "",
    status: qr.status || "wait"
  };
}

function notifyQr() {
  const pending = chrome.runtime.sendMessage(Object.assign({ type: "QR_STATUS" }, qrState()));
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
}

async function ensureOffscreen() {
  try {
    if (chrome.offscreen.hasDocument && await chrome.offscreen.hasDocument()) return;
    await chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["AUDIO_PLAYBACK", "WORKERS"],
      justification: "在助手内播放歌曲，并在弹窗关闭后继续查询扫码结果"
    });
    await volumeReady;
    try {
      await chrome.runtime.sendMessage({
        type: "OFFSCREEN_CMD",
        command: "volume",
        value: playbackVolume
      });
    } catch (err) {
      /* 新建后台页后推送音量失败时，下次 play/volume 命令会再带上。 */
    }
  } catch (err) {
    /* 弹窗打开时自己也会轮询。 */
  }
}

async function closeOffscreen() {
  try {
    if (!chrome.offscreen.hasDocument || !(await chrome.offscreen.hasDocument())) return;
    await chrome.offscreen.closeDocument();
  } catch (err) {
    /* 没有后台页时直接忽略。 */
  }
}

async function stopQr() {
  qr = null;
  await closeOffscreen();
}

function cookieDomain(cookie) {
  return String(cookie.domain || "").replace(/^\./, "").toLowerCase();
}

function isLoginHost(cookie) {
  const domain = cookieDomain(cookie);
  return domain === "qq.com" || domain.endsWith(".qq.com");
}

async function collectLoginCookies() {
  const queries = [
    {},
    { domain: "qq.com" },
    { url: "https://y.qq.com/" },
    { url: "https://u.y.qq.com/" },
    { url: "https://open.weixin.qq.com/" },
    { url: "https://long.open.weixin.qq.com/" },
    { url: "https://xui.ptlogin2.qq.com/" }
  ];
  ["https://y.qq.com", "https://open.weixin.qq.com", "https://qq.com"].forEach((site) => {
    queries.push({ domain: "qq.com", partitionKey: { topLevelSite: site } });
    queries.push({ domain: "qq.com", partitionKey: { topLevelSite: site, hasCrossSiteAncestor: false } });
    queries.push({ domain: "qq.com", partitionKey: { topLevelSite: site, hasCrossSiteAncestor: true } });
  });
  const lists = await Promise.all(queries.map(async (query) => {
    try {
      return await chrome.cookies.getAll(query);
    } catch (err) {
      return [];
    }
  }));
  const seen = new Set();
  const all = [];
  lists.forEach((list) => {
    list.forEach((cookie) => {
      if (!isLoginHost(cookie)) return;
      const id = [cookie.domain, cookie.path, cookie.name, cookie.storeId || "", JSON.stringify(cookie.partitionKey || null)].join("|");
      if (seen.has(id)) return;
      seen.add(id);
      all.push(cookie);
    });
  });
  return all;
}

async function removeCookie(cookie) {
  const host = cookieDomain(cookie);
  const path = cookie.path && cookie.path.charAt(0) === "/" ? cookie.path : "/";
  const hosts = [host, "y.qq.com", "u.y.qq.com", "open.weixin.qq.com", "long.open.weixin.qq.com", "xui.ptlogin2.qq.com", "qq.com"];
  const keys = [null];
  if (cookie.partitionKey) keys.push(cookie.partitionKey);
  for (let i = 0; i < hosts.length; i += 1) {
    const url = "https://" + hosts[i] + path;
    for (let k = 0; k < keys.length; k += 1) {
      const details = { url, name: cookie.name };
      if (cookie.storeId) details.storeId = cookie.storeId;
      if (keys[k]) details.partitionKey = keys[k];
      try {
        const removed = await chrome.cookies.remove(details);
        if (removed) return;
      } catch (err) {
        /* 换一个地址再删。 */
      }
    }
  }
}

async function clearSessionCookies() {
  const all = await collectLoginCookies();
  await Promise.all(all.map((cookie) => removeCookie(cookie)));
}

async function clearAbandonedQr(attempt) {
  if (loginAttempt !== attempt + 1) return;
  qr = null;
  await clearSessionCookies();
}

async function openLogin(kind) {
  const attempt = ++loginAttempt;
  qr = null;
  closeOffscreen().catch(() => {});
  await clearSessionCookies();
  if (attempt !== loginAttempt) {
    return { ok: false, message: "二维码获取超时，请再点一次。" };
  }
  let started;
  try {
    started = await withTimeout(kind === "weixin" ? startWeixinQr(attempt) : startQqQr(attempt), 12000);
  } catch (err) {
    if (attempt === loginAttempt) {
      loginAttempt += 1;
      qr = null;
      closeOffscreen().catch(() => {});
      await clearSessionCookies();
    }
    return { ok: false, message: "二维码获取超时，请再点一次。" };
  }
  if (attempt !== loginAttempt) {
    return { ok: false, message: "二维码获取超时，请再点一次。" };
  }
  if (!started.ok) return started;
  ensureOffscreen().catch(() => {});
  return Object.assign({ ok: true }, qrState());
}

async function startQqQr(attempt) {
  const ticket = attempt == null ? loginAttempt : attempt;
  try {
  const back = "https://y.qq.com/portal/wx_redirect.html?login_type=1&surl=" + encodeURIComponent(PLAYER_URL);
  const xlogin = "https://xui.ptlogin2.qq.com/cgi-bin/xlogin?appid=716027609&daid=383&style=33&pt_3rd_aid=100497308&hide_title_bar=1&hide_border=1&s_url="
    + encodeURIComponent(back);
  await fetch(xlogin, { credentials: "include" });
  const show = "https://xui.ptlogin2.qq.com/ssl/ptqrshow?appid=716027609&e=2&l=M&s=3&d=72&v=4&t="
    + Math.random() + "&daid=383&pt_3rd_aid=100497308";
  let pic = null;
  try {
    pic = await fetch(show, { credentials: "include", headers: { referer: xlogin } });
  } catch (err) {
    pic = null;
  }
  if (!pic || !pic.ok) {
    try {
      pic = await fetch(show, { credentials: "include" });
    } catch (err) {
      pic = null;
    }
  }
  const buffer = pic ? await pic.arrayBuffer() : new ArrayBuffer(0);
  const bytes = new Uint8Array(buffer);
  const png = bytes.length > 8 && bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71;
  if (ticket !== loginAttempt) return { ok: false };
  if (!pic || !pic.ok || !png) return { ok: false, message: "QQ 二维码没有准备好，请再点一次。" };
  qr = {
    kind: "qq",
    back,
    status: "wait",
    message: "请用手机 QQ 扫描二维码",
    image: bytesToDataUrl(buffer, "image/png"),
    busy: false
  };
  return { ok: true };
  } finally {
    if (ticket !== loginAttempt) await clearAbandonedQr(ticket);
  }
}

function isJpeg(buffer) {
  const bytes = new Uint8Array(buffer);
  return bytes.length > 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
}

async function startWeixinQr(attempt) {
  const ticket = attempt == null ? loginAttempt : attempt;
  try {
    if (ticket !== loginAttempt) return { ok: false };
    const back = "https://y.qq.com/portal/wx_redirect.html?login_type=2&surl=" + encodeURIComponent(PLAYER_URL);
    let lastMessage = "微信没有返回二维码，请再点一次。";
    for (let round = 0; round < 2; round += 1) {
      if (ticket !== loginAttempt) return { ok: false };
      const pageUrl = "https://open.weixin.qq.com/connect/qrconnect?appid=wx48db31d50e334801&redirect_uri="
        + encodeURIComponent(back) + "&response_type=code&scope=snsapi_login&state=" + Date.now() + round;
      const page = await fetch(pageUrl, { credentials: "omit", cache: "no-store" });
      const html = await page.text();
      const matched = /\/connect\/qrcode\/([A-Za-z0-9_-]+)/.exec(html);
      if (!matched) {
        lastMessage = "微信没有返回二维码，请再点一次。";
        continue;
      }
      const pic = await fetch("https://open.weixin.qq.com/connect/qrcode/" + matched[1], {
        credentials: "omit",
        cache: "no-store"
      });
      const buffer = pic && pic.ok ? await pic.arrayBuffer() : new ArrayBuffer(0);
      if (ticket !== loginAttempt) return { ok: false };
      if (!isJpeg(buffer)) {
        lastMessage = "微信二维码图片没有下载到，请再点一次。";
        continue;
      }
      qr = {
        kind: "weixin",
        uuid: matched[1],
        status: "wait",
        message: "请用微信扫描二维码",
        image: bytesToDataUrl(buffer, "image/jpeg"),
        busy: false
      };
      return { ok: true };
    }
    return { ok: false, message: lastMessage };
  } finally {
    if (ticket !== loginAttempt) await clearAbandonedQr(ticket);
  }
}

async function tickQr() {
  if (!qr || qr.busy) return;
  qr.busy = true;
  const current = qr;
  try {
    if (current.kind === "weixin") await tickWeixin(current);
    else await tickQq(current);
  } catch (err) {
    if (qr === current) {
      current.status = "error";
      current.message = "登录状态没有读到，请取消后重试。";
      notifyQr();
    }
  } finally {
    if (qr === current) current.busy = false;
  }
}

async function tickQq(current) {
  const qrsig = await cookieValue("qrsig");
  const sig = await cookieValue("pt_login_sig");
  if (!qrsig) {
    current.message = "二维码已失效，请取消后重试。";
    notifyQr();
    return;
  }
  const query = [
    "appid=716027609", "e=2", "l=M", "s=3", "d=72", "v=4", "daid=383", "pt_3rd_aid=100497308",
    "u1=" + encodeURIComponent(current.back),
    "ptqrtoken=" + hash33(qrsig),
    "ptredirect=0", "h=1", "t=1", "g=1", "from_ui=1", "ptlang=2052",
    "action=0-0-" + Date.now(),
    "js_ver=25040111", "js_type=1",
    "login_sig=" + encodeURIComponent(sig),
    "pt_uistyle=40", "aid=716027609"
  ].join("&");
  const response = await fetch("https://xui.ptlogin2.qq.com/ssl/ptqrlogin?" + query, {
    credentials: "include",
    headers: { referer: "https://xui.ptlogin2.qq.com/cgi-bin/xlogin" }
  });
  const text = await response.text();
  const parsed = parsePtui(text);
  if (!parsed) return;
  if (parsed.code === "67" && current.status !== "scan") {
    current.status = "scan";
    current.message = "已扫码，请在手机上确认登录";
    notifyQr();
    return;
  }
  if (parsed.code === "65") {
    await startQqQr();
    if (qr) {
      qr.status = "expired";
      qr.message = "二维码已刷新，请重新扫描";
      notifyQr();
    }
    return;
  }
  if (parsed.code !== "0" || !parsed.url) return;
  const landed = await followToCode(parsed.url);
  if (!landed) {
    current.status = "error";
    current.message = "登录没有完成，请取消后重试。";
    notifyQr();
    return;
  }
  await finishQr("1", landed);
}

async function tickWeixin(current) {
  const response = await fetch(
    "https://long.open.weixin.qq.com/connect/l/qrconnect?uuid=" + encodeURIComponent(current.uuid),
    { credentials: "omit", cache: "no-store" }
  );
  const text = await response.text();
  const err = /wx_errcode\s*=\s*(\d+)/.exec(text);
  const auth = /wx_code\s*=\s*'([^']*)'/.exec(text);
  const code = err ? err[1] : "";
  if (code === "404" && current.status !== "scan") {
    current.status = "scan";
    current.message = "已扫码，请在微信上确认登录";
    notifyQr();
    return;
  }
  if (code === "402" || code === "403") {
    await startWeixinQr();
    if (qr) {
      qr.message = code === "403" ? "已取消，请重新扫描" : "二维码已刷新，请重新扫描";
      notifyQr();
    }
    return;
  }
  if (code === "405" && auth && auth[1]) await finishQr("2", auth[1]);
}

function parsePtui(text) {
  const matched = /ptuiCB\((.*)\)/.exec(text || "");
  if (!matched) return null;
  const parts = [];
  const re = /'([^']*)'/g;
  let item;
  while ((item = re.exec(matched[1]))) parts.push(item[1]);
  if (!parts.length) return null;
  return { code: parts[0], url: (parts[2] || "").replace(/\\\//g, "/") };
}

async function followToCode(url) {
  const response = await fetch(url, { credentials: "include", redirect: "follow" });
  try {
    return new URL(response.url || url).searchParams.get("code") || "";
  } catch (err) {
    return "";
  }
}

async function finishQr(loginType, code) {
  const body = loginType === "2"
    ? {
      comm: { g_tk: 5381, platform: "yqq", ct: 24, cv: 0, tmeAppID: "qqmusic", tmeLoginType: "1" },
      req: {
        module: "music.login.LoginServer",
        method: "Login",
        param: { strAppid: "wx48db31d50e334801", code }
      }
    }
    : {
      comm: { g_tk: 5381, platform: "yqq", ct: 24, cv: 0 },
      req: { module: "QQConnectLogin.LoginServer", method: "QQLogin", param: { code } }
    };
  const response = await fetch("https://u.y.qq.com/cgi-bin/musicu.fcg", {
    method: "POST",
    credentials: "include",
    headers: {
      accept: "*/*",
      "content-type": "application/x-www-form-urlencoded",
      origin: "https://y.qq.com",
      referer: "https://y.qq.com/portal/wx_redirect.html"
    },
    body: JSON.stringify(body)
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch (err) { data = null; }
  const block = data && (data.req || data.req_0);
  if (!data || data.code !== 0 || !block || block.code !== 0) {
    if (qr) {
      qr.status = "error";
      qr.message = "登录没有完成，请取消后重试。";
      notifyQr();
    }
    return;
  }
  await storeSession(sessionFrom(text, block.data), loginType);
  qr = null;
  await closeOffscreen();
  const login = await readLogin();
  notifyLogin(login);
  const pending = chrome.runtime.sendMessage({ type: "QR_STATUS", ok: true, active: false, done: true });
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
}

function sessionFrom(text, data) {
  const source = String(text || "");
  const musicid = /"musicid"\s*:\s*"?(\d+)"?/.exec(source);
  const musickey = /"musickey"\s*:\s*"([^"]+)"/.exec(source)
    || /"qm_keyst"\s*:\s*"([^"]+)"/.exec(source)
    || /"qqmusic_key"\s*:\s*"([^"]+)"/.exec(source);
  const nested = data && typeof data === "object" ? data : {};
  return {
    musicid: (musicid && musicid[1]) || String(nested.musicid || nested.str_musicid || ""),
    musickey: (musickey && musickey[1]) || String(nested.musickey || nested.qm_keyst || "")
  };
}

async function setLoginCookie(name, value) {
  if (!name || value == null || value === "") return;
  await chrome.cookies.set({
    url: "https://y.qq.com/",
    name,
    value: String(value),
    domain: ".qq.com",
    path: "/",
    secure: true,
    expirationDate: Math.floor(Date.now() / 1000) + 86400 * 30
  });
}

async function storeSession(session, loginType) {
  const musicid = session && session.musicid ? String(session.musicid) : "";
  const musickey = session && session.musickey ? String(session.musickey) : "";
  await setLoginCookie("login_type", loginType);
  await setLoginCookie("tmeLoginType", loginType === "2" ? "1" : "2");
  if (musicid) {
    await setLoginCookie("uin", musicid);
    await setLoginCookie("qqmusic_uin", musicid);
    if (loginType === "2") await setLoginCookie("wxuin", musicid);
  }
  if (musickey) {
    await setLoginCookie("qqmusic_key", musickey);
    await setLoginCookie("qm_keyst", musickey);
  }
}

async function logout() {
  await stopQr();
  await stopDeck();
  await clearSessionCookies();
  notifyLogin({ loggedIn: false, uin: "", weixin: false });
  return { ok: true };
}

function playlistFrom(item) {
  if (!item || typeof item !== "object") return null;
  const id = item.tid || item.dissid || item.dirId || item.dirid || "";
  const name = item.dirName || item.dissname || item.diss_name || item.title || item.name || "";
  if (!id || !name) return null;
  let cover = item.picUrl || item.picurl || item.imgurl || item.logo || item.diss_cover || item.albumPic || "";
  if (cover.indexOf("//") === 0) cover = "https:" + cover;
  const count = Number(item.songNum || item.songnum || item.song_cnt || item.total_song_num || 0);
  return {
    id: String(id),
    name: String(name),
    cover: cover || "",
    count: Number.isFinite(count) ? count : 0
  };
}

function addPlaylists(lists, seen, raw) {
  if (!Array.isArray(raw)) return;
  raw.forEach((item) => {
    const next = playlistFrom(item);
    if (!next || seen.has(next.id)) return;
    seen.add(next.id);
    lists.push(next);
  });
}

async function createdPlaylists(login) {
  const query = new URLSearchParams({
    hostuin: login.uin,
    sin: "0",
    size: "200",
    g_tk: String(gtk5381(login.key)),
    format: "json",
    inCharset: "utf8",
    outCharset: "utf-8",
    notice: "0",
    platform: "yqq.json",
    needNewCode: "0"
  });
  const response = await fetch("https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss?" + query.toString(), {
    credentials: "include",
    headers: { referer: "https://y.qq.com/" }
  });
  const data = await response.json();
  const body = data && data.data;
  return (body && (body.disslist || body.list)) || [];
}

async function favoredPlaylists(login) {
  const query = new URLSearchParams({
    ct: "20",
    cid: "205360956",
    userid: login.uin,
    reqtype: "3",
    sin: "0",
    ein: "200",
    g_tk: String(gtk5381(login.key)),
    format: "json"
  });
  const response = await fetch("https://c.y.qq.com/fav/fcgi-bin/fcg_get_profile_order_asset.fcg?" + query.toString(), {
    credentials: "include",
    headers: { referer: "https://y.qq.com/" }
  });
  const data = await response.json();
  const body = data && data.data;
  return (body && (body.cdlist || body.list)) || [];
}

async function loadPlaylists() {
  const login = await readLogin();
  if (!login.loggedIn) return { ok: false, reason: "guest", lists: [], login: publicLogin(login) };
  const lists = [];
  const seen = new Set();
  let reached = false;
  try {
    const data = await musicu({
      "music.musicasset.PlaylistBaseRead": {
        module: "music.musicasset.PlaylistBaseRead",
        method: "GetPlaylistByUin",
        param: { uin: String(login.uin), bWithoutStatus: false }
      }
    });
    const block = data && data["music.musicasset.PlaylistBaseRead"];
    if (block && block.code === 0) {
      reached = true;
      addPlaylists(lists, seen, block.data && block.data.v_playlist);
    }
  } catch (err) {
    reached = false;
  }
  if (!lists.length) {
    try {
      const created = await createdPlaylists(login);
      if (created.length) reached = true;
      addPlaylists(lists, seen, created);
    } catch (err) { /* 自建歌单接口失败时继续看收藏。 */ }
    try {
      const favored = await favoredPlaylists(login);
      if (favored.length) reached = true;
      addPlaylists(lists, seen, favored);
    } catch (err) { /* 收藏歌单接口失败时使用前面已经拿到的列表。 */ }
  }
  if (!lists.length && !reached) {
    return { ok: false, reason: "denied", lists: [], login: publicLogin(login) };
  }
  return { ok: true, lists, login: publicLogin(login) };
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let deck = null;
let playToken = 0;
const PLAY_MODES = ["order", "shuffle", "single"];
let playMode = "order";
let playbackVolume = 1;

function normalizeMode(mode) {
  return PLAY_MODES.indexOf(mode) === -1 ? "order" : mode;
}

function clampVolume(value) {
  const next = Number(value);
  if (!Number.isFinite(next)) return 1;
  return Math.max(0, Math.min(1, next));
}

const modeReady = chrome.storage.local.get("playMode").then((data) => {
  if (data && PLAY_MODES.indexOf(data.playMode) !== -1) playMode = data.playMode;
}).catch(() => {});

const volumeReady = chrome.storage.local.get("volume").then((data) => {
  if (data && typeof data.volume === "number") playbackVolume = clampVolume(data.volume);
}).catch(() => {});

async function applyVolumeToTabs(volume) {
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ url: "https://y.qq.com/*" });
  } catch (err) {
    return;
  }
  await Promise.all(tabs.map(async (tab) => {
    if (!tab || tab.id == null) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: "SET_VOLUME", volume });
    } catch (err) {
      /* 标签页还没注入脚本时忽略。 */
    }
  }));
}

let volumePersistTimer = 0;

function persistVolume() {
  if (volumePersistTimer) clearTimeout(volumePersistTimer);
  volumePersistTimer = setTimeout(() => {
    volumePersistTimer = 0;
    chrome.storage.local.set({ volume: playbackVolume }).catch(() => {});
  }, 120);
}

async function setPlaybackVolume(value) {
  await volumeReady;
  playbackVolume = clampVolume(value);
  persistVolume();
  try {
    if (chrome.offscreen.hasDocument && await chrome.offscreen.hasDocument()) {
      await chrome.runtime.sendMessage({
        type: "OFFSCREEN_CMD",
        command: "volume",
        value: playbackVolume
      });
    }
  } catch (err) {
    /* 后台播放页不在时只改偏好，下次播放会带上音量。 */
  }
  await applyVolumeToTabs(playbackVolume);
  return { ok: true, volume: playbackVolume };
}

const deckReady = Promise.all([modeReady, volumeReady]).then(() => chrome.storage.session.get("deck")).then(async (data) => {
  const saved = data && data.deck;
  if (!saved || !Array.isArray(saved.songs) || !saved.songs.length) return;
  deck = saved;
  playToken = saved.token || 0;
  if (PLAY_MODES.indexOf(saved.mode) !== -1) playMode = saved.mode;
  deck.mode = playMode;
  try {
    await chrome.runtime.sendMessage({ type: "OFFSCREEN_CMD", command: "volume", value: playbackVolume });
  } catch (err) {
    /* 后台播放页不在时稍后播放再应用音量。 */
  }
  try {
    const live = await chrome.runtime.sendMessage({ type: "OFFSCREEN_CMD", command: "state" });
    if (live && live.ok && live.token && live.token === deck.token && live.src) {
      deck.currentTime = live.currentTime || 0;
      if (live.duration > 0) deck.duration = live.duration;
      deck.playing = live.paused === false;
      return;
    }
  } catch (err) {
    /* 后台播放页不在时，只保留上次的歌曲。 */
  }
  deck.playing = false;
}).catch(() => {});

function sourcePlaylistIdOf(target) {
  if (!target || typeof target !== "object") return "";
  if (target.sourcePlaylistId) return String(target.sourcePlaylistId);
  const id = String(target.playlistId || "");
  const colon = id.indexOf(":");
  if (colon <= 0) return "";
  const prefix = id.slice(0, colon);
  if (/^\d+$/.test(prefix)) return prefix;
  return "";
}

function isLikedDeck(target) {
  if (!target) return false;
  if (sourcePlaylistIdOf(target) === "201") return true;
  const name = String(target.playlistName || "");
  return name === "我喜欢" || name.indexOf("我喜欢") !== -1;
}

function persistDeck() {
  const slim = deck ? {
    playlistId: deck.playlistId,
    sourcePlaylistId: sourcePlaylistIdOf(deck),
    playlistName: deck.playlistName || "",
    songs: deck.songs,
    index: deck.index,
    token: deck.token || 0,
    mode: normalizeMode(deck.mode || playMode),
    played: Array.isArray(deck.played) ? deck.played.slice(-50) : [],
    playing: Boolean(deck.playing),
    currentTime: deck.currentTime || 0,
    duration: deck.duration || 0,
    url: deck.url || ""
  } : null;
  chrome.storage.session.set({ deck: slim }).catch(() => {});
}

function deckState() {
  if (!deck || !Array.isArray(deck.songs) || !deck.songs.length) return null;
  const song = deck.songs[deck.index];
  if (!song) return null;
  const duration = deck.duration || song.duration || 0;
  const currentTime = deck.currentTime || 0;
  const sourcePlaylistId = sourcePlaylistIdOf(deck);
  return {
    local: true,
    hasPlayer: true,
    title: song.name || "未知歌曲",
    artist: song.artist || "",
    album: song.album || "",
    cover: song.cover || "",
    mid: song.mid || "",
    id: song.id || 0,
    playlistId: sourcePlaylistId,
    playlistName: deck.playlistName || "",
    liked: isLikedDeck(deck),
    playing: Boolean(deck.playing),
    currentTime,
    duration,
    progress: duration ? currentTime / duration : 0,
    mode: normalizeMode(deck.mode || playMode),
    volume: playbackVolume
  };
}

function notifyPlayback() {
  const state = deckState();
  if (!state) return;
  const pending = chrome.runtime.sendMessage({ type: "PLAYBACK", state, local: true });
  if (pending && typeof pending.catch === "function") pending.catch(() => {});
}

function asId(id) {
  const text = String(id || "");
  if (!/^\d+$/.test(text)) return text;
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : text;
}

async function musicu(payload) {
  const login = await readLogin();
  const key = login.key || "";
  const token = key ? gtk5381(key) : 5381;
  const comm = Object.assign({
    format: "json",
    ct: 24,
    cv: 4747474,
    platform: "yqq.json",
    needNewCode: 1,
    uin: login.uin || "0",
    authst: key,
    g_tk: token,
    g_tk_new_20200303: token
  }, payload && payload.comm);
  const body = Object.assign({}, payload, { comm });
  const query = new URLSearchParams({
    format: "json",
    g_tk: String(token),
    loginUin: login.uin || "0",
    data: JSON.stringify(body)
  });
  const response = await fetch("https://u.y.qq.com/cgi-bin/musicu.fcg?" + query.toString(), {
    credentials: "include",
    headers: {
      referer: "https://y.qq.com/",
      origin: "https://y.qq.com"
    }
  });
  return response.json();
}

const ZZC_PART_1 = [23, 14, 6, 36, 16, 40, 7, 19];
const ZZC_PART_2 = [16, 1, 32, 12, 19, 27, 8, 5];
const ZZC_SCRAMBLE = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
const AG1_REQUEST_KEY = new Uint8Array([189, 48, 95, 16, 208, 255, 116, 182, 239, 84, 218, 184, 53, 181, 225, 207]);
const AG1_RESPONSE_KEY = new Uint8Array([122, 63, 140, 29, 94, 155, 47, 10, 108, 77, 126, 139, 31, 58, 92, 157, 14, 43, 111, 74, 129]);

function bytesToBase64(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return btoa(text);
}

async function sha1HexUpper(text) {
  const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  const bytes = new Uint8Array(digest);
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += bytes[i].toString(16).padStart(2, "0");
  return out.toUpperCase();
}

async function zzcSign(text) {
  const hash = await sha1HexUpper(text);
  const part1 = ZZC_PART_1.map((idx) => hash[idx]).join("");
  const part2 = ZZC_PART_2.map((idx) => hash[idx]).join("");
  const scrambled = ZZC_SCRAMBLE.map((value, i) => value ^ parseInt(hash.slice(i * 2, i * 2 + 2), 16));
  const b64 = bytesToBase64(new Uint8Array(scrambled)).replace(/[\\/+=]/g, "");
  return ("zzc" + part1 + b64 + part2).toLowerCase();
}

async function encodeAg1Request(text) {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const key = await crypto.subtle.importKey("raw", AG1_REQUEST_KEY, "AES-GCM", false, ["encrypt"]);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  const packed = new Uint8Array(iv.length + encrypted.byteLength);
  packed.set(iv);
  packed.set(new Uint8Array(encrypted), iv.length);
  return bytesToBase64(packed);
}

function decodeAg1Response(buffer) {
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] ^= AG1_RESPONSE_KEY[i % AG1_RESPONSE_KEY.length];
  return new TextDecoder().decode(bytes);
}

async function musicuSigned(payload) {
  const login = await readLogin();
  const key = login.key || "";
  const token = key ? gtk5381(key) : 5381;
  const comm = Object.assign({
    format: "json",
    ct: 24,
    cv: 4747474,
    platform: "yqq.json",
    needNewCode: 1,
    uin: login.uin || "0",
    authst: key,
    g_tk: token,
    g_tk_new_20200303: token
  }, payload && payload.comm);
  const body = Object.assign({}, payload, { comm });
  const payloadText = JSON.stringify(body);
  const sign = await zzcSign(payloadText);
  const encrypted = await encodeAg1Request(payloadText);
  const url = "https://u6.y.qq.com/cgi-bin/musics.fcg?_=" + Date.now() + "&encoding=ag-1&sign=" + encodeURIComponent(sign);
  const response = await fetch(url, {
    method: "POST",
    credentials: "include",
    redirect: "error",
    headers: {
      "content-type": "text/plain",
      referer: "https://y.qq.com/",
      origin: "https://y.qq.com"
    },
    body: encrypted
  });
  const text = decodeAg1Response(await response.arrayBuffer());
  return JSON.parse(text);
}

function writeBlock(data, key) {
  if (!data || typeof data !== "object") return null;
  if (key && data[key]) return data[key];
  const names = Object.keys(data).filter((name) => name !== "comm" && data[name] && typeof data[name] === "object");
  return names.length ? data[names[0]] : null;
}

function favoriteWriteOk(block) {
  if (!block || typeof block !== "object") return false;
  if (Number(block.code) === 80092) return true;
  if (Number(block.code) !== 0) return false;
  const ret = block.data && block.data.retCode;
  return ret == null || Number(ret) === 0 || Number(ret) === 80092;
}

async function resolveSongIdentity(raw) {
  let song = incomingSong(raw);
  if (!song) {
    const name = String(raw && (raw.name || raw.title) || "").trim();
    const artist = String(raw && raw.artist || "").trim();
    if (!name) return null;
    const query = artist ? name + " " + artist : name;
    try {
      const found = await searchSongs(query);
      const match = found.songs && found.songs[0];
      if (!match) return null;
      song = match;
    } catch (err) {
      return null;
    }
  }
  if (song.id) {
    return { mid: song.mid, songId: song.id, songType: Number(song.songType) || 0, name: song.name };
  }
  try {
    const data = await musicu({
      req_0: {
        module: "music.trackInfo.UniformRuleCtrl",
        method: "CgiGetTrackInfo",
        param: {
          types: [0],
          modify_stamp: [0],
          mids: [song.mid],
          ctx: 0,
          client: 1
        }
      }
    });
    const block = writeBlock(data, "req_0");
    const tracks = block && block.data && block.data.tracks;
    const track = Array.isArray(tracks) ? tracks[0] : null;
    const songId = Number(track && (track.id || track.songid)) || 0;
    if (!songId) return null;
    return {
      mid: song.mid,
      songId,
      songType: Number(track.type != null ? track.type : 0) || 0,
      name: song.name
    };
  } catch (err) {
    return null;
  }
}

async function writeLiked(songId, songType, method) {
  const param = {
    dirId: 201,
    v_songInfo: [{ songId: Number(songId), songType: Number(songType) || 0 }]
  };
  const payload = {
    req_0: {
      module: "music.musicasset.PlaylistDetailWrite",
      method: method,
      param
    }
  };
  let data = null;
  try {
    data = await musicu(payload);
  } catch (err) {
    data = null;
  }
  let block = writeBlock(data, "req_0");
  if (favoriteWriteOk(block)) return { ok: true, via: "plain" };
  try {
    data = await musicuSigned(payload);
  } catch (err) {
    return { ok: false, block };
  }
  block = writeBlock(data, "req_0");
  if (favoriteWriteOk(block)) return { ok: true, via: "signed" };
  return { ok: false, block };
}

function addToLiked(songId, songType) {
  return writeLiked(songId, songType, "AddSonglist");
}

function removeFromLiked(songId, songType) {
  return writeLiked(songId, songType, "DelSonglist");
}

async function favoriteSong(raw, options) {
  const remove = Boolean(options && options.remove);
  const login = await readLogin();
  if (!login.loggedIn) {
    return {
      ok: false,
      reason: "guest",
      liked: !remove,
      message: remove ? "请先扫码登录后再取消收藏。" : "请先扫码登录后再收藏。"
    };
  }
  let source = raw;
  if ((!raw || !raw.mid) && deck && deck.songs && deck.songs[deck.index]) {
    source = Object.assign({}, deck.songs[deck.index], raw || {});
  }
  const identity = await resolveSongIdentity(source);
  if (!identity) {
    return {
      ok: false,
      liked: !remove,
      message: remove ? "找不到这首歌，无法取消收藏。" : "找不到这首歌，无法收藏。"
    };
  }
  let result;
  try {
    result = remove
      ? await removeFromLiked(identity.songId, identity.songType)
      : await addToLiked(identity.songId, identity.songType);
  } catch (err) {
    return {
      ok: false,
      liked: !remove,
      message: remove ? "取消收藏没有完成。" : "收藏没有完成。"
    };
  }
  if (!result.ok) {
    const code = result.block && Number(result.block.code);
    if (code === 1000 || code === 301) {
      return {
        ok: false,
        reason: "guest",
        liked: !remove,
        message: remove ? "登录态失效，请重新扫码后再取消收藏。" : "登录态失效，请重新扫码后再收藏。"
      };
    }
    return {
      ok: false,
      liked: !remove,
      message: remove ? "取消收藏没有完成。" : "收藏没有完成。"
    };
  }
  const label = identity.name || "这首歌";
  return {
    ok: true,
    liked: !remove,
    mid: identity.mid || "",
    id: identity.songId || 0,
    message: remove ? "已取消收藏「" + label + "」。" : "已收藏「" + label + "」。"
  };
}

function songFrom(item) {
  if (!item || typeof item !== "object") return null;
  const mid = item.mid || item.songmid || "";
  if (!mid) return null;
  const media = (item.file && item.file.media_mid) || item.media_mid || item.strMediaMid || mid;
  const singers = Array.isArray(item.singer) ? item.singer : [];
  const artist = singers.map((singer) => singer && singer.name).filter(Boolean).join(" / ");
  const album = (item.album && (item.album.name || item.album.title)) || item.albumname || "";
  const albumMid = (item.album && (item.album.mid || item.album.pmid)) || item.albummid || "";
  const id = Number(item.id || item.songid || item.songId) || 0;
  const songType = Number(item.type != null ? item.type : item.songtype != null ? item.songtype : 0) || 0;
  return {
    mid: String(mid),
    media: String(media),
    id,
    songType,
    name: String(item.name || item.title || item.songname || "未知歌曲"),
    artist,
    album: String(album || ""),
    cover: albumMid ? "https://y.qq.com/music/photo_new/T002R300x300M000" + albumMid + ".jpg" : "",
    duration: Number(item.interval) || 0
  };
}

const SONG_PAGE_SIZE = 50;

function pageSpan(page) {
  if (!page || typeof page !== "object") return 0;
  const raw = Number(page.rawCount) || 0;
  if (raw > 0) return raw;
  return Array.isArray(page.songs) ? page.songs.length : 0;
}

function pageContinues(page, begin) {
  const span = pageSpan(page);
  if (!span) return false;
  const total = Number(page.total) || 0;
  if (total > 0) return begin + span < total;
  return span >= SONG_PAGE_SIZE;
}

function playlistTotal(body) {
  if (!body || typeof body !== "object") return 0;
  const dir = body.dirinfo || body.dirInfo || {};
  return Number(
    body.total_song_num ||
    body.totalNum ||
    body.songnum ||
    dir.total_song_num ||
    dir.songnum ||
    0
  ) || 0;
}

async function fetchSongPage(id, begin, size) {
  const login = await readLogin();
  const data = await musicu({
    comm: { ct: 24, cv: 0, uin: login.uin || "0" },
    req_1: {
      module: "music.srfDissInfo.aiDissInfo",
      method: "uniform_get_Dissinfo",
      param: {
        disstid: asId(id),
        song_begin: begin,
        song_num: size,
        tag: 1,
        userinfo: 0,
        orderlist: 1
      }
    }
  });
  const body = data && data.req_1 && data.req_1.data;
  const list = body && (body.songlist || body.songInfoList || body.songList);
  const songs = [];
  const rawCount = Array.isArray(list) ? list.length : 0;
  if (rawCount) {
    list.forEach((item) => {
      const song = songFrom(item);
      if (song) songs.push(song);
    });
  }
  return { songs, total: playlistTotal(body), rawCount };
}

async function fillPlaylist(id, playlistId) {
  let begin = deck && Array.isArray(deck.songs) ? deck.songs.length : 0;
  const seen = new Set();
  if (deck && Array.isArray(deck.songs)) {
    deck.songs.forEach((song) => {
      if (song && song.mid) seen.add(song.mid);
    });
  }
  let guard = 0;
  while (guard < 400 && deck && deck.playlistId === playlistId) {
    guard += 1;
    let page;
    try {
      page = await fetchSongPage(id, begin, SONG_PAGE_SIZE);
    } catch (err) {
      return;
    }
    if (!deck || deck.playlistId !== playlistId) return;
    const batch = [];
    page.songs.forEach((song) => {
      if (!song || !song.mid || seen.has(song.mid)) return;
      seen.add(song.mid);
      batch.push(song);
    });
    if (batch.length) {
      deck.songs = deck.songs.concat(batch);
      persistDeck();
    }
    const span = pageSpan(page);
    const next = begin + span;
    if (!batch.length || !pageContinues(page, begin) || next <= begin) return;
    begin = next;
  }
}

function httpsUrl(sip, purl) {
  let base = String(sip || "").replace(/^http:\/\//i, "https://");
  if (!base) return "";
  if (!base.endsWith("/")) base += "/";
  return base + String(purl || "").replace(/^\//, "");
}

async function searchSongs(query) {
  const word = String(query || "").trim().slice(0, 80);
  if (!word) return { ok: true, songs: [] };
  const url = "https://c.y.qq.com/soso/fcgi-bin/client_search_cp?" + new URLSearchParams({
    w: word,
    format: "json",
    p: "1",
    n: "20",
    cr: "1",
    new_json: "1",
    t: "0",
    platform: "yqq.json"
  }).toString();
  const response = await fetch(url, {
    headers: {
      referer: "https://y.qq.com/",
      origin: "https://y.qq.com"
    }
  });
  const data = await response.json();
  const list = data && data.data && data.data.song && data.data.song.list;
  const songs = [];
  if (Array.isArray(list)) {
    list.forEach((item) => {
      const song = songFrom(item);
      if (song) songs.push(song);
    });
  }
  return { ok: true, songs };
}

function incomingSong(raw) {
  if (!raw || typeof raw !== "object") return null;
  const mid = String(raw.mid || "").trim();
  if (!/^[A-Za-z0-9]+$/.test(mid) || mid.length > 32) return null;
  const cover = String(raw.cover || "");
  return {
    mid,
    media: String(raw.media || mid).replace(/[^A-Za-z0-9]/g, "").slice(0, 32) || mid,
    id: Number(raw.id) || 0,
    songType: Number(raw.songType) || 0,
    name: String(raw.name || "未知歌曲").slice(0, 200),
    artist: String(raw.artist || "").slice(0, 200),
    album: String(raw.album || "").slice(0, 200),
    cover: cover.indexOf("https://y.qq.com/") === 0 ? cover.slice(0, 300) : "",
    duration: Number(raw.duration) || 0
  };
}

async function playSearchSong(raw, options) {
  await modeReady;
  const song = incomingSong(raw);
  if (!song) return { ok: false, message: "这首歌没有播起来。" };

  const queueRaw = options && Array.isArray(options.queue) ? options.queue : null;
  const queue = [];
  if (queueRaw && queueRaw.length) {
    const seen = new Set();
    queueRaw.forEach((item) => {
      const next = incomingSong(item);
      if (!next || seen.has(next.mid)) return;
      seen.add(next.mid);
      queue.push(next);
    });
  }

  let songs = queue.length ? queue : [song];
  let index = songs.findIndex((item) => item.mid === song.mid);
  if (index === -1) {
    songs = [song].concat(songs.filter((item) => item.mid !== song.mid));
    index = 0;
  }

  const sourceId = options && options.playlistId ? String(options.playlistId) : "";
  const playlistName = options && options.playlistName
    ? String(options.playlistName).slice(0, 200)
    : (songs.length > 1 ? "歌单" : "搜索");
  const playlistId = sourceId
    ? sourceId + ":" + Date.now()
    : (songs.length > 1 ? "queue:" : "search:") + Date.now();

  deck = {
    playlistId,
    sourcePlaylistId: sourceId,
    playlistName,
    songs,
    index,
    token: 0,
    playing: false,
    currentTime: 0,
    duration: songs[index].duration || 0,
    url: "",
    mode: playMode,
    played: []
  };
  const only = songs.length <= 1;
  const started = await playAt(index, { only });
  if (!started || !started.ok) {
    return {
      ok: false,
      message: "这首歌没有播起来。",
      state: (started && started.state) || deckState()
    };
  }
  if (sourceId) fillPlaylist(sourceId, playlistId).catch(() => {});
  return started;
}

async function songUrl(song) {
  const login = await readLogin();
  const medias = [song.media];
  if (song.mid && song.mid !== song.media) medias.push(song.mid);
  const qualities = [
    ["M500", ".mp3"],
    ["C400", ".m4a"],
    ["M800", ".mp3"]
  ];
  for (let i = 0; i < medias.length; i += 1) {
    for (let j = 0; j < qualities.length; j += 1) {
      const filename = qualities[j][0] + medias[i] + qualities[j][1];
      let data;
      try {
        data = await musicu({
          req_0: {
            module: "vkey.GetVkeyServer",
            method: "CgiGetVkey",
            param: {
              filename: [filename],
              guid: "10000",
              songmid: [song.mid],
              songtype: [0],
              uin: login.uin || "0",
              loginflag: 1,
              platform: "20"
            }
          },
          comm: { uin: Number(login.uin) || 0, format: "json", ct: 24, cv: 0 }
        });
      } catch (err) {
        continue;
      }
      const block = data && data.req_0 && data.req_0.data;
      const info = block && block.midurlinfo && block.midurlinfo[0];
      if (!info || !info.purl) continue;
      const sips = Array.isArray(block.sip) ? block.sip : [];
      const sip = sips.find((item) => String(item).indexOf("https://") === 0) || sips[0];
      const url = httpsUrl(sip, info.purl);
      if (url) return url;
    }
  }
  return "";
}

async function tellOffscreen(message) {
  await ensureOffscreen();
  try {
    return await chrome.runtime.sendMessage(Object.assign({ type: "OFFSCREEN_CMD" }, message));
  } catch (err) {
    await delay(250);
    return chrome.runtime.sendMessage(Object.assign({ type: "OFFSCREEN_CMD" }, message));
  }
}

async function playAt(index, options) {
  if (!deck || !deck.songs.length) return { ok: false, reason: "empty", message: "这个歌单里没有可以播放的歌曲。" };
  const count = deck.songs.length;
  let next = index;
  if (next < 0) next = count - 1;
  if (next >= count) next = 0;
  const start = next;
  const token = ++playToken;
  const only = Boolean(options && options.only);
  let tries = 0;
  do {
    if (token !== playToken) return { ok: false, reason: "replaced" };
    const song = deck.songs[next];
    deck.index = next;
    deck.token = token;
    deck.url = "";
    deck.currentTime = 0;
    deck.duration = song.duration || 0;
    deck.playing = false;
    notifyPlayback();
    const url = await songUrl(song);
    if (token !== playToken) return { ok: false, reason: "replaced" };
    if (url) {
      deck.url = url;
      let response = null;
      try {
        response = await tellOffscreen({
          command: "play",
          url,
          token,
          loop: normalizeMode(deck.mode || playMode) === "single",
          volume: playbackVolume
        });
      } catch (err) {
        response = null;
      }
      if (token !== playToken) return { ok: false, reason: "replaced" };
      if (response && response.ok) {
        deck.playing = true;
        persistDeck();
        notifyPlayback();
        return { ok: true, state: deckState() };
      }
    }
    if (only) break;
    tries += 1;
    if (tries >= 8) break;
    next = (next + 1) % count;
  } while (next !== start);
  deck.playing = false;
  persistDeck();
  notifyPlayback();
  return { ok: false, reason: "no-url", message: "这些歌曲暂时不能直接播放。", state: deckState() };
}

function pickIndex(step) {
  const count = deck.songs.length;
  const from = deck.index || 0;
  const mode = normalizeMode(deck.mode || playMode);
  if (step === "prev") {
    if (mode === "shuffle" && Array.isArray(deck.played) && deck.played.length) return deck.played.pop();
    return (from - 1 + count) % count;
  }
  if (step === "ended" && mode === "single") return from;
  if (mode === "shuffle" && count > 1) {
    let pick = Math.floor(Math.random() * (count - 1));
    if (pick >= from) pick += 1;
    return pick;
  }
  return (from + 1) % count;
}

function advance(step) {
  const mode = normalizeMode(deck.mode || playMode);
  if (step === "next" || (step === "ended" && mode !== "single")) {
    if (!Array.isArray(deck.played)) deck.played = [];
    deck.played.push(deck.index || 0);
    if (deck.played.length > 50) deck.played.shift();
  }
  return pickIndex(step);
}

async function cyclePlayMode() {
  await modeReady;
  playMode = PLAY_MODES[(PLAY_MODES.indexOf(normalizeMode(playMode)) + 1) % PLAY_MODES.length];
  chrome.storage.local.set({ playMode }).catch(() => {});
  if (deck) {
    deck.mode = playMode;
    persistDeck();
    tellOffscreen({ command: "loop", on: playMode === "single" }).catch(() => {});
    notifyPlayback();
  }
  const labels = { order: "顺序播放", shuffle: "随机播放", single: "单曲循环" };
  return { ok: true, mode: playMode, message: labels[playMode], state: deckState() };
}

function onOffscreenEvent(message) {
  if (!deck || !message || message.token !== deck.token) return;
  if (message.error) {
    if (!deck.playing) return;
    deck.playing = false;
    playAt(deck.index + 1).catch(() => {});
    return;
  }
  if (typeof message.currentTime === "number") deck.currentTime = message.currentTime;
  if (typeof message.duration === "number" && message.duration > 0) deck.duration = message.duration;
  if (message.ended) {
    if (!deck.playing) return;
    deck.playing = false;
    playAt(advance("ended")).catch(() => {});
    return;
  }
  deck.playing = message.paused === false;
  notifyPlayback();
}

async function seekDeck(seconds) {
  if (!deck || !deck.songs.length) return { ok: false, reason: "empty" };
  const song = deck.songs[deck.index];
  const known = deck.duration || (song && song.duration) || 0;
  const requested = Number(seconds);
  if (!Number.isFinite(requested) || known <= 0) {
    return { ok: false, reason: "no-control", message: "还没有可跳转的进度。", state: deckState() };
  }
  const target = Math.max(0, Math.min(known, requested));
  let response = null;
  try {
    response = await tellOffscreen({ command: "seek", seconds: target });
  } catch (err) {
    response = null;
  }
  if (!response || !response.ok) {
    return { ok: false, message: "进度没有跳过去。", state: deckState() };
  }
  deck.currentTime = typeof response.currentTime === "number" ? response.currentTime : target;
  if (response.duration > 0) deck.duration = response.duration;
  deck.playing = response.paused === false;
  persistDeck();
  notifyPlayback();
  return { ok: true, state: deckState() };
}

async function controlDeck(command) {
  if (!deck || !deck.songs.length) return { ok: false, reason: "empty" };
  if (command === "next-track") return playAt(advance("next"));
  if (command === "prev-track") {
    if ((deck.currentTime || 0) > 3) return playAt(deck.index);
    return playAt(advance("prev"));
  }
  if (command !== "play-pause") return { ok: false, reason: "no-control" };
  if (deck.playing) {
    try {
      await tellOffscreen({ command: "pause" });
    } catch (err) {
      return { ok: false, message: "暂停没有完成。" };
    }
    deck.playing = false;
    persistDeck();
    notifyPlayback();
    return { ok: true, state: deckState() };
  }
  try {
    const response = await tellOffscreen({ command: "resume" });
    if (response && response.ok) {
      deck.playing = true;
      persistDeck();
      notifyPlayback();
      return { ok: true, state: deckState() };
    }
  } catch (err) {
    /* 播放页已经不在，下面会重新取地址。 */
  }
  return playAt(deck.index);
}

async function stopDeck() {
  playToken += 1;
  deck = null;
  persistDeck();
  try {
    await chrome.runtime.sendMessage({ type: "OFFSCREEN_CMD", command: "stop" });
  } catch (err) {
    /* 没有正在播放的后台页。 */
  }
}

async function loadPlaylistSongs(id, begin) {
  if (!id) return { ok: false, songs: [], message: "没有选中歌单。" };
  const login = await readLogin();
  if (!login.loggedIn) return { ok: false, reason: "guest", songs: [], message: "请先扫码登录。" };
  const start = Math.max(0, Number(begin) || 0);
  let page;
  try {
    page = await fetchSongPage(id, start, SONG_PAGE_SIZE);
  } catch (err) {
    return { ok: false, songs: [], message: "歌单歌曲没有读出来。" };
  }
  const span = pageSpan(page);
  return {
    ok: true,
    songs: page.songs,
    total: page.total || 0,
    begin: start,
    next: start + span,
    hasMore: pageContinues(page, start)
  };
}

async function playPlaylist(id, name) {
  await modeReady;
  if (!id) return { ok: false, reason: "no-id", message: "没有选中歌单。" };
  const login = await readLogin();
  if (!login.loggedIn) return { ok: false, reason: "guest", message: "请先扫码登录。" };
  let page;
  try {
    page = await fetchSongPage(id, 0, 50);
  } catch (err) {
    return { ok: false, reason: "error", message: "歌单没有读到，请再点一次。" };
  }
  if (!page.songs.length) return { ok: false, reason: "empty", message: "这个歌单里没有可以播放的歌曲。" };
  const sourceId = String(id);
  const playlistId = sourceId + ":" + Date.now();
  deck = {
    playlistId,
    sourcePlaylistId: sourceId,
    playlistName: name || "",
    songs: page.songs,
    index: 0,
    token: 0,
    playing: false,
    currentTime: 0,
    duration: page.songs[0].duration || 0,
    url: "",
    mode: playMode,
    played: []
  };
  const started = await playAt(0);
  if (pageContinues(page, 0)) fillPlaylist(id, playlistId).catch(() => {});
  return started;
}

let loginNoticeTimer = 0;

chrome.cookies.onChanged.addListener((change) => {
  if (!change || !change.cookie || LOGIN_COOKIES.indexOf(change.cookie.name) === -1) return;
  if (loginNoticeTimer) clearTimeout(loginNoticeTimer);
  loginNoticeTimer = setTimeout(() => {
    loginNoticeTimer = 0;
    if (qr) return;
    readLogin().then(notifyLogin).catch(() => {});
  }, 400);
});


