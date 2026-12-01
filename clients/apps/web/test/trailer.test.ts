import { expect, test } from "bun:test";
import { TRAILER_REFERRER_POLICY, trailerEmbedUrl } from "../src/lib/trailer";

test("the trailer iframe sends the site's origin as referrer (#302: YouTube error 153 without one)", () => {
  // Pages are served with Referrer-Policy: no-referrer; the iframe must override it, but only
  // with a policy that reveals the origin, never the page path.
  expect(TRAILER_REFERRER_POLICY).toBe("strict-origin-when-cross-origin");
});

test("the embed URL escapes the id and keeps the privacy-enhanced host", () => {
  expect(trailerEmbedUrl("8_rTIAOohas")).toBe(
    "https://www.youtube-nocookie.com/embed/8_rTIAOohas?autoplay=1&rel=0&modestbranding=1",
  );
  expect(trailerEmbedUrl("a/b?c")).toContain("/embed/a%2Fb%3Fc?");
});
