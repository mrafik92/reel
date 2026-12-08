// Guards the production build against code Chromium 68 (webOS 5) can't run (#304).
// 1. Syntax: every emitted chunk must parse as ES2020 and use no syntax newer than Chromium 68
//    (optional chaining and `??` are Chromium 80). Parsing at ES2020 rejects class fields,
//    logical assignment, numeric separators, top-level await and newer regex flags outright.
// 2. Built-ins: the app boots in current Chromium with newer APIs deleted and walks the TV home,
//    IPTV browsing and Live TV without a page error.
import { strict as assert } from "node:assert";
import { mkdir, readdir, readFile } from "node:fs/promises";
import { parse } from "acorn";
import { chromium } from "playwright";

const dist = new URL("../dist/", import.meta.url);

const syntaxErrors = [];
for (const name of await readdir(new URL("assets/", dist))) {
  if (!name.endsWith(".js")) continue;
  const code = await readFile(new URL("assets/" + name, dist), "utf8");
  let ast;
  try {
    ast = parse(code, { ecmaVersion: 2020, sourceType: "module" });
  } catch (error) {
    syntaxErrors.push(`${name}: ${error.message}`);
    continue;
  }
  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (node.type === "ChainExpression") syntaxErrors.push(`${name}@${node.start}: optional chaining`);
    if (node.type === "LogicalExpression" && node.operator === "??") syntaxErrors.push(`${name}@${node.start}: ??`);
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) for (const child of value) child && typeof child.type === "string" && stack.push(child);
      else if (value && typeof value.type === "string") stack.push(value);
    }
  }
}
assert.deepEqual(syntaxErrors.slice(0, 20), [], "the build emits syntax newer than Chromium 68");
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    const file = Bun.file(new URL("." + pathname, dist));
    if (pathname !== "/" && await file.exists()) return new Response(file);
    if (!pathname.includes(".")) return new Response(Bun.file(new URL("index.html", dist)));
    return new Response(null, { status: 404 });
  },
});

try {
  const browser = await chromium.launch({ executablePath: process.env.REEL_CHROME });
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    // A missing built-in usually leaves the page blank: report the page errors, not the timeout.
    const waitFor = (locator) =>
      locator.waitFor({ timeout: 15_000 }).catch((error) => {
        throw new Error(`${error.message}\npage errors:\n${errors.join("\n") || "(none)"}`);
      });
    // No requests outside the local build (art, Cast SDK, and other optional services).
    await page.route("**/*", (route) =>
      route.request().url().startsWith(server.url.origin + "/") ? route.continue() : route.abort(),
    );
    // Remove APIs introduced after Chromium 68. This exercises the stable built-ins used in
    // Reel today, newer media APIs, and common sources of new regressions.
    await page.addInitScript(() => {
      for (const [object, keys] of [
        [window, ["queueMicrotask", "globalThis", "structuredClone"]],
        [Array.prototype, ["at", "flat", "flatMap", "findLast", "findLastIndex", "toSorted"]],
        [Object, ["fromEntries", "hasOwn", "groupBy"]],
        [String.prototype, ["at", "matchAll", "replaceAll"]],
        [Promise, ["allSettled", "any", "withResolvers"]],
        [AbortSignal, ["abort", "any", "timeout"]],
        [HTMLVideoElement.prototype, ["requestVideoFrameCallback", "cancelVideoFrameCallback"]],
      ]) {
        for (const key of keys) delete object[key];
      }
    });
    const screenshots = process.env.REEL_SCREENSHOTS;
    if (screenshots) await mkdir(screenshots, { recursive: true });

    // Home in TV mode (the streaming-style Home, the default since #415): the row engine owns the keys.
    // Focus starts on the billboard, Down goes to the tiles and then the first row, Right moves along it.
    await page.goto(new URL("/?mock=1&tv=1", server.url).href);
    await waitFor(page.locator("main .bb"));
    const focusedInMain = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        const main = document.querySelector("main");
        return el && main && main.contains(el) ? el.getAttribute("aria-label") || el.textContent || el.className : null;
      });
    const focusAfter = async (key, before) => {
      if (key) await page.keyboard.press(key);
      for (let i = 0; i < 50; i++) {
        const now = await focusedInMain();
        if (now && now !== before) return now;
        await page.waitForTimeout(100);
      }
      throw new Error(`focus did not move after ${key || "load"} (still ${before})\npage errors:\n${errors.join("\n") || "(none)"}`);
    };
    let seen = await focusAfter(null, null);
    for (const key of ["ArrowDown", "ArrowDown", "ArrowRight"]) seen = await focusAfter(key, seen);
    if (screenshots) await page.screenshot({ path: `${screenshots}/304-tv.png` });

    // The title page on TV (#481): it opens on Play in the wheel; Down turns the wheel and, past its
    // last option, enters the rows; Up from the first row returns to the wheel, and up to Play.
    await page.goto(new URL("/item/100?mock=1&tv=1", server.url).href);
    await waitFor(page.locator(".tpage"));
    const focusIn = () =>
      page.evaluate(() => {
        const el = document.activeElement;
        const col = el && el.closest ? el.closest("[data-tc-col]") : null;
        return col ? `${col.getAttribute("data-tc-col")}: ${(el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40)}` : null;
      });
    const columnAfter = async (key, want) => {
      if (key) await page.keyboard.press(key);
      let now = null;
      for (let i = 0; i < 50; i++) {
        now = await focusIn();
        if (now && now.startsWith(want)) return now;
        await page.waitForTimeout(100);
      }
      throw new Error(`title page: focus not in the ${want} after ${key || "load"} (${now})\npage errors:\n${errors.join("\n") || "(none)"}`);
    };
    const play = await columnAfter(null, "wheel");
    // The rows peek under the header, also when the page got its size after it was built (#492:
    // on the TV the rows covered the header until a key press).
    const rowsUnderHead = () =>
      page.evaluate(() => {
        const head = document.querySelector(".tpage__head").getBoundingClientRect();
        const rows = document.querySelector(".tpage__rows").getBoundingClientRect();
        return rows.top >= head.bottom;
      });
    assert.equal(await rowsUnderHead(), true, "the rows start under the header");
    await page.evaluate(() => {
      const l = document.querySelector(".tpage");
      l.style.setProperty("--tp-rows-top", "0px");
      l.style.setProperty("--tp-peek", "0px");
      const parent = l.parentNode;
      const next = l.nextSibling;
      parent.removeChild(l);
      parent.insertBefore(l, next);
    });
    // They slide back (a 360 ms transition).
    let placed = false;
    for (let i = 0; i < 30 && !placed; i++) {
      await page.waitForTimeout(100);
      placed = await rowsUnderHead();
    }
    assert.equal(placed, true, "the rows are placed again once the page has its size");
    await page.evaluate((label) => {
      const el = [...document.querySelectorAll(".tpage__track a, .tpage__track button")].find((b) => b.getAttribute("aria-label") === label || b.textContent.trim().startsWith(label));
      if (el) el.focus();
    }, play.replace(/^wheel: /, ""));
    for (let i = 0; i < 15 && ((await focusIn()) || "").startsWith("wheel"); i++) {
      await page.keyboard.press("ArrowDown");
      await page.waitForTimeout(150);
    }
    await columnAfter(null, "rows");
    assert.equal(await page.locator(".tpage.is-rows").count(), 1, "the rows slide up once entered");
    await columnAfter("ArrowUp", "wheel");
    for (let i = 0; i < 15 && (await focusIn()) !== play; i++) {
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(150);
    }
    assert.equal(await focusIn(), play, "Up through the wheel returns to Play");
    if (screenshots) await page.screenshot({ path: `${screenshots}/481-tv-title.png` });

    // The previous Home stays reachable with `?next=0` until the device pass (#360): spatial navigation.
    await page.goto(new URL("/?next=0", server.url).href);
    const tile = page.locator("main [data-fid]").first();
    await waitFor(tile);
    await tile.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("main [data-fid]:focus").count(), 1);
    assert.equal(await tile.evaluate((el) => el === document.activeElement), false);
    await page.goto(new URL("/?next=1", server.url).href);
    await waitFor(page.locator("main .bb"));

    // TV Search (#483): the on-screen keys type (no text box takes focus), Right enters the results,
    // Up from their top row reaches the top bar, never the keyboard, and Back returns to the keys.
    await page.goto(new URL("/search?tv=1", server.url).href);
    await waitFor(page.locator(".tvkb__key:focus"));
    for (const k of ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowRight", "Enter"]) {
      await page.keyboard.press(k);
      await page.waitForTimeout(80);
    }
    assert.equal(await page.locator(".tvkb__text").textContent(), "t", "the on-screen keys type");
    assert.equal(await page.locator("input:focus").count(), 0, "TV Search never focuses a text box");
    await waitFor(page.locator(".tvs__scroll .tvs__cell").first());
    // Results arrive after a debounce: keep pressing Right (at the keyboard's edge it waits for them).
    for (let i = 0; i < 20 && !(await page.locator(".tvs__scroll :focus").count()); i++) {
      await page.keyboard.press("ArrowRight");
      await page.waitForTimeout(150);
    }
    assert.equal(await page.locator(".tvs__scroll :focus").count(), 1, "Right enters the results");
    await page.keyboard.press("ArrowUp");
    await page.waitForTimeout(80);
    assert.equal(await page.locator(".topbar :focus").count(), 1, "Up from the top row reaches the top bar");
    await page.keyboard.press("ArrowDown");
    await page.waitForTimeout(80);
    if (!(await page.locator(".tvs__scroll :focus").count())) await page.locator(".tvs__scroll .card").first().focus();
    await page.keyboard.press("Escape");
    await page.waitForTimeout(80);
    assert.equal(await page.locator(".tvkb__key:focus").count(), 1, "Back from the results returns to the keyboard");

    // IPTV exercises the lazy mock catalogue (flatMap). Live TV exercises a lazy page.
    await page.goto(new URL("/movies?source=iptv", server.url).href);
    await waitFor(page.getByRole("button", { name: "Genre", exact: false }).first());
    await page.goto(new URL("/live", server.url).href);
    await waitFor(page.locator(".live__watch"));
    assert.deepEqual(errors, [], "the built app threw with newer APIs removed");

    if (screenshots) {
      for (const [name, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]]) {
        await page.setViewportSize({ width, height });
        await page.goto(new URL("/?tv=0", server.url).href);
        await waitFor(page.locator("main [data-fid]").first());
        await page.screenshot({ path: `${screenshots}/304-${name}.png` });
      }
    }
    console.log("Chromium 68 API smoke test passed on the production build");
  } finally {
    await browser.close();
  }
} finally {
  server.stop(true);
}
