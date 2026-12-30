import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Every PWA page asks search engines to leave it out, so a public shelf link posted somewhere is not
 * listed in search results. Nothing imports these files, so no other test would notice an edit.
 *
 * Two copies of the same words, because each covers a case the other cannot: the `X-Robots-Tag`
 * header in `pwa/public/_headers` is honoured only by hosts that parse that file, and the meta tag in
 * `pwa/index.html` works on any host but only for HTML.
 *
 * `robots.txt` must allow crawling: a crawler that may not fetch a page never sees its noindex, and
 * can still list the bare link. Its comments say so and contain the word Disallow, so they are left
 * out before the rules are read.
 */

const DIRECTIVES = "noindex, nofollow, noarchive, nosnippet, noimageindex";

const read = (path: string) =>
  readFileSync(resolve(__dirname, "../..", path), "utf8");

/** The rules of `robots.txt`, comments and blank lines left out. */
const robotsRules = () =>
  read("public/robots.txt")
    .split(/\r?\n/)
    .map((line) => line.replace(/#.*$/, "").trim())
    .filter((line) => line !== "");

describe("search engine directives", () => {
  it("carries the meta tag on the one HTML page", () => {
    const page = new DOMParser().parseFromString(
      read("index.html"),
      "text/html",
    );
    const tags = [...page.querySelectorAll('meta[name="robots"]')];

    expect(tags.map((tag) => tag.getAttribute("content"))).toEqual([
      DIRECTIVES,
    ]);
  });

  it("sends the same words as a header on every path", () => {
    const [firstPath, ...lines] = read("public/_headers")
      .split(/\r?\n/)
      .filter((line) => line.trim() !== "");
    const nextPath = lines.findIndex((line) => !/^\s/.test(line));
    const block = nextPath === -1 ? lines : lines.slice(0, nextPath);

    expect(firstPath).toBe("/*");
    expect(
      block.map((line) => line.trim()).filter((l) => /^x-robots-tag:/i.test(l)),
    ).toEqual([`X-Robots-Tag: ${DIRECTIVES}`]);
    // No other block may answer differently for some path.
    expect(read("public/_headers").match(/x-robots-tag/gi)).toHaveLength(1);
  });

  it("lets every crawler fetch the pages, so that it can see the above", () => {
    expect(robotsRules()).toEqual(["User-agent: *", "Allow: /"]);
  });
});
