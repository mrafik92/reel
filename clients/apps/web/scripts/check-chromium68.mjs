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

    await page.goto(new URL("/?mock=1&tv=1", server.url).href);
    const tile = page.locator("main [data-fid]").first();
    await waitFor(tile);
    await tile.focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator("main [data-fid]:focus").count(), 1);
    assert.equal(await tile.evaluate((el) => el === document.activeElement), false);
    if (screenshots) await page.screenshot({ path: `${screenshots}/304-tv.png` });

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
        await waitFor(tile);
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
