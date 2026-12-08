import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import "../src/space-batch-core.js";

const Core = globalThis.BiliSpaceBatchCore;
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const BVID = "BV1234567890";
const OTHER_BVID = "BVabcdefghij";
const VIDEO_URL = "https://www.bilibili.com/video/" + BVID + "?p=3";
const SPACE_URL = "https://space.bilibili.com/123/lists/456";
const pages = [
  { cid: 101, page: 1, part: "Introduction" },
  { cid: 102, page: 2, part: "Streams" },
  { cid: 103, page: 3, part: "Containers" },
];

function item(cid, title, attrTitle) {
  return {
    getAttribute(name) { return name === "data-key" ? String(cid) : null; },
    querySelector(selector) {
      if (selector === ".title-txt" && title) return { textContent: title };
      if (selector === ".title[title]" && attrTitle) return { getAttribute: () => attrTitle };
      return null;
    },
  };
}

function control(values = {}) {
  const handlers = {};
  return {
    dataset: {},
    ...values,
    addEventListener(type, fn) { handlers[type] = fn; },
    fire(type = "click") { return handlers[type]?.({ stopPropagation() {} }); },
  };
}

function batchRoot(items, { pod = true, collection = false, ssr = false } = {}) {
  let trigger = null, panel = null;
  const toolbar = { appendChild(node) {
    trigger = node;
    node.remove = () => { trigger = null; };
  } };
  const header = {
    querySelector: () => toolbar,
    insertAdjacentElement(position, node) {
      assert.equal(position, "afterend");
      panel = node;
      node.remove = () => { panel = null; };
    },
  };
  return {
    items, ssr, collection,
    get selector() {
      return !pod ? Core.VIDEO_CARD_SELECTOR : this.collection ? Core.VIDEO_POD_COLLECTION_ITEM_SELECTOR : Core.VIDEO_POD_ITEM_SELECTOR;
    },
    get trigger() { return trigger; },
    get panel() { return panel; },
    querySelectorAll(query) { return query === this.selector ? this.items : []; },
    querySelector(query) {
      if (query === ".blsb-trigger") return trigger;
      if (query === ".blsb-panel") return panel;
      if (query === (pod ? ".video-pod__header" : ".list-header")) return header;
      if (this.collection && query === ".video-pod__header .header-top .left a[href]") return { textContent: "CMake Collection" };
      if (query === this.selector) return this.items[0] || null;
      return null;
    },
    closest(query) { return query === "[data-server-rendered]" && this.ssr ? this : null; },
  };
}

function background(views = { [BVID]: pages }) {
  const downloads = [];
  let listener;
  const context = {
    URL, URLSearchParams, console,
    chrome: {
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      downloads: { download(options, callback) { downloads.push(options); callback(downloads.length); } },
    },
    async fetch(input) {
      const url = new URL(input);
      let payload;
      if (url.pathname === "/x/web-interface/view") {
        const bvid = url.searchParams.get("bvid");
        assert.ok(views[bvid], "Unexpected video: " + bvid);
        payload = { code: 0, data: { aid: 42, title: "Course", pages: views[bvid] } };
      } else if (url.pathname === "/x/player/wbi/v2") {
        const cid = Number(url.searchParams.get("cid"));
        const languages = cid === 101 ? ["en", "zh-CN"] : [103, 201].includes(cid) ? ["en"] : [];
        payload = { code: 0, data: { subtitle: { subtitles: languages.map(lan => ({
          lan, subtitle_url: "https://example.test/subtitle/" + cid + "/" + lan,
        })) } } };
      } else if (url.hostname === "example.test") {
        payload = { body: [{ from: 1, to: 2, content: "Cue" + url.pathname }] };
      } else {
        throw new Error("Unexpected fixture request: " + url);
      }
      return { ok: true, json: async () => payload };
    },
  };
  vm.createContext(context);
  for (const file of ["src/bilibili-api.js", "src/translation-core.js", "src/translation-cache.js", "src/background.js"]) {
    vm.runInContext(read(file).replace(/^import .*;\r?\n/gm, ""), context, { filename: file });
  }
  return {
    downloads,
    send: (message, url = VIDEO_URL) => new Promise(resolve => listener(message, { tab: { url } }, resolve)),
  };
}

function ui(roots, url = VIDEO_URL, worker = background()) {
  const requests = [];
  let now = 0;
  const location = new URL(url);
  const context = {
    URL, window: { location },
    Date: class extends Date { static now() { return now; } },
    setTimeout(fn, ms) { now += ms; fn(); },
    chrome: { runtime: { sendMessage(message, callback) {
      requests.push(message);
      worker.send(message, location.href).then(callback);
    } } },
    document: {
      readyState: "complete",
      querySelectorAll: selector => selector === (location.hostname === "www.bilibili.com" ? ".video-pod" : ".space-list-details") ? roots : [],
      querySelector: selector => selector === "h1.video-title" ? { textContent: "Course" } : null,
      createElement(tag) {
        if (tag === "button") return control();
        const controls = {
          mode: control({ value: "separate" }), format: control({ value: "txt" }),
          language: control({ value: "auto" }), multipart: control({ checked: true }),
          start: control(), cancel: control(), status: control(), errors: control(),
        };
        return control({
          controls,
          querySelector(selector) {
            const role = selector.match(/data-role="([^"]+)"/)?.[1];
            return this.innerHTML.includes('data-role="' + role + '"') ? controls[role] : null;
          },
        });
      },
    },
  };
  vm.createContext(context);
  for (const file of ["src/space-batch-core.js", "src/space-batch.js"]) {
    vm.runInContext(read(file), context, { filename: file });
  }
  return { mount: () => context.BiliSpaceBatch.mountVideoPods(), requests, worker };
}

test("collects multi-P items by CID, not BV, in list order", () => {
  const root = batchRoot([item(103, " Containers "), item(101, "", "Introduction"),
    item(103, "duplicate"), item("invalid", "bad"), item(0, "bad")]);
  assert.deepEqual(Core.collectVideoParts(root, VIDEO_URL).map(({ bvid, cid, title }) => [bvid, cid, title]), [
    [BVID, 103, "Containers"], [BVID, 101, "Introduction"],
  ]);
  assert.deepEqual(Core.collectVideoParts(root, "https://www.bilibili.com/read/cv1"), []);
});

test("collects playlist BV keys directly, retaining order and rejecting numeric or malformed keys", () => {
  const root = batchRoot([item(OTHER_BVID, " Second video "), item(BVID, "", "First video"),
    item(OTHER_BVID, "duplicate"), item(101, "numeric CID"), item("BV-invalid", "bad")], { collection: true });
  assert.equal(Core.VIDEO_POD_COLLECTION_ITEM_SELECTOR, '.video-pod__list .video-pod__item[data-key^="BV"]');
  assert.deepEqual(Core.collectPodCollection(root), [
    { bvid: OTHER_BVID, title: "Second video", url: "https://www.bilibili.com/video/" + OTHER_BVID },
    { bvid: BVID, title: "First video", url: "https://www.bilibili.com/video/" + BVID },
  ]);
});

test("only hydrated multi-P pods mount, without duplicate controls", () => {
  const root = batchRoot([item(101, "Introduction")], { ssr: true });
  const empty = batchRoot([]);
  const f = ui([root, empty]);
  f.mount();
  assert.equal(root.trigger, null);
  root.ssr = false;
  f.mount();
  const trigger = root.trigger;
  f.mount();
  assert.equal(root.trigger, trigger);
  assert.equal(empty.trigger, null);
  trigger.fire();
  assert.match(root.panel.controls.status.textContent, /1 个分 P/);
  assert.doesNotMatch(root.panel.innerHTML, /data-role="multipart"/);
  root.trigger.remove(); // Native header replaced without removing the panel.
  const oldPanel = root.panel;
  f.mount();
  assert.notEqual(root.panel, oldPanel);
  assert.ok(root.trigger);
});

test("a reused video-pod root switches between the multi-P and collection controls", () => {
  const root = batchRoot([item(101, "Introduction")]);
  const f = ui([root]);
  f.mount();
  const previous = root.trigger;
  root.collection = true;
  root.items = [item(BVID, "First video"), item(OTHER_BVID, "Second video")];
  f.mount();
  assert.notEqual(root.trigger, previous);
  assert.match(root.panel.innerHTML, /当前合集/);
  assert.match(root.panel.innerHTML, /data-role="multipart"/);
  root.trigger.fire();
  assert.match(root.panel.controls.status.textContent, /2 个不同的视频/);
  const collectionTrigger = root.trigger;
  f.mount();
  assert.equal(root.trigger, collectionTrigger);
  root.collection = false;
  root.items = [item(103, "Containers")];
  f.mount();
  assert.notEqual(root.trigger, collectionTrigger);
  assert.doesNotMatch(root.panel.innerHTML, /data-role="multipart"/);
});

test("a collection pod downloads distinct BVs, expands their parts and uses the collection title", async () => {
  const root = batchRoot([item(OTHER_BVID, "Second video"), item(BVID, "First video"),
    item(OTHER_BVID, "duplicate")], { collection: true });
  const f = ui([root], VIDEO_URL, background({
    [BVID]: pages,
    [OTHER_BVID]: [{ cid: 201, page: 1, part: "Single part" }],
  }));
  f.mount();
  const c = root.panel.controls;
  c.mode.value = "merge";
  c.mode.fire("change");
  await c.start.fire();
  assert.deepEqual(f.requests.filter(r => r.type === "GET_VIDEO_SUBTITLES").map(r => [r.bvid, r.page]),
    [[OTHER_BVID, 1], [BVID, 1], [BVID, 2], [BVID, 3]]);
  assert.equal(f.worker.downloads[0].filename, "CMake Collection_合集字幕.txt");
  const merged = decodeURIComponent(f.worker.downloads[0].url.split(",")[1]);
  assert.ok(merged.indexOf("Second video") < merged.indexOf("First video"));
  assert.ok(merged.includes("https://www.bilibili.com/video/" + OTHER_BVID));
  assert.ok(merged.includes("https://www.bilibili.com/video/" + BVID + "?p=3"));
  assert.match(c.status.textContent, /2\/2 个视频，成功 3 条字幕/);

  f.requests.length = 0;
  c.multipart.checked = false;
  await c.start.fire();
  assert.deepEqual(f.requests.filter(r => r.type === "GET_VIDEO_SUBTITLES").map(r => [r.bvid, r.page]),
    [[OTHER_BVID, 1], [BVID, 1]]);
});

test("downloads all selected tracks once per CID, preserves part order and skips missing/stale parts", async () => {
  const root = batchRoot([item(103, "Containers"), item(101, "Introduction"),
    item(102, "Streams"), item(999, "Stale"), item(101, "Duplicate")]);
  const f = ui([root]);
  f.mount();
  const c = root.panel.controls;
  c.mode.value = "merge";
  c.mode.fire("change");
  c.language.value = "all";
  await c.start.fire();
  assert.deepEqual(f.requests.filter(r => r.type === "GET_VIDEO_SUBTITLES").map(r => r.cid), [103, 101, 102, 999]);
  assert.deepEqual(f.requests.filter(r => r.type === "DOWNLOAD_SUBTITLE").map(r => [r.page, r.lan]), [[3, "en"], [1, "en"], [1, "zh-CN"]]);
  assert.equal(f.worker.downloads.length, 1);
  const output = f.worker.downloads[0];
  assert.equal(output.filename, "Course_合集字幕.txt");
  const merged = decodeURIComponent(output.url.split(",")[1]);
  assert.ok(merged.indexOf("Containers / P3") < merged.indexOf("Introduction / P1"));
  assert.match(merged, /\?p=3/);
  assert.match(merged, /\?p=1/);
  assert.match(merged, /Streams[^\n]*无可用字幕/);
  assert.match(merged, /Stale[^\n]*无法匹配分 P/);
  assert.match(c.status.textContent, /4\/4 个分 P，成功 3 条字幕/);
});

test("individual SRT files include the actual part number and honor preferred language", async () => {
  const root = batchRoot(pages.map(part => item(part.cid, part.part)));
  const f = ui([root]);
  f.mount();
  root.panel.controls.format.value = "srt";
  await root.panel.controls.start.fire();
  assert.deepEqual(f.worker.downloads.map(d => d.filename), [
    "001_" + BVID + "_P1_Introduction_zh-CN.srt",
    "003_" + BVID + "_P3_Containers_en.srt",
  ]);
  for (const download of f.worker.downloads) assert.match(decodeURIComponent(download.url), /00:00:01,000 --> 00:00:02,000/);
});

test("cancelling a multi-P job prevents subsequent downloads", async () => {
  const root = batchRoot(pages.map(part => item(part.cid, part.part)));
  const f = ui([root]);
  f.mount();
  const run = root.panel.controls.start.fire();
  root.panel.controls.cancel.fire();
  await run;
  assert.equal(f.worker.downloads.length, 0);
  assert.match(root.panel.controls.status.textContent, /已取消/);
});

test("space collections still mount all roots and expand a video's pages", async () => {
  const card = { getAttribute: () => "https://www.bilibili.com/video/" + BVID,
    closest: () => ({ querySelector: () => ({ textContent: "Course" }) }) };
  const roots = [batchRoot([card], { pod: false }), batchRoot([card], { pod: false })];
  const f = ui(roots, SPACE_URL);
  for (const root of roots) {
    assert.ok(root.trigger);
    assert.match(root.panel.innerHTML, /data-role="multipart"/);
  }
  await roots[0].panel.controls.start.fire();
  assert.deepEqual(f.requests.filter(r => r.type === "GET_VIDEO_SUBTITLES").map(r => r.page), [1, 2, 3]);
  assert.deepEqual(f.worker.downloads.map(d => d.filename), [
    "001_" + BVID + "_Course_zh-CN.txt",
    "001_" + BVID + "_P3_Course_en.txt",
  ]);
});

test("merged text export is restricted to the existing space and video origins", async () => {
  const b = background();
  const msg = { type: "SAVE_BATCH_TEXT", text: "Synthetic cue", filename: "test.txt" };
  for (const url of [SPACE_URL, VIDEO_URL]) assert.equal((await b.send(msg, url)).ok, true);
  for (const url of ["https://www.bilibili.com/", "https://www.bilibili.com.evil.test/video/" + BVID, "https://example.test/"]) {
    assert.equal((await b.send(msg, url)).error.code, "INVALID_BATCH_ORIGIN");
  }
  assert.equal(b.downloads.length, 2);
});
