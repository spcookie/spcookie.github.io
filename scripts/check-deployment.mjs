import assert from "node:assert/strict";
import { accessSync, readFileSync } from "node:fs";
import { join } from "node:path";
import legacyPosts from "../lib/legacy-posts.json" with { type: "json" };
import pages from "../lib/stats-pages.json" with { type: "json" };
import config from "../vercel.json" with { type: "json" };

for (const [oldPath, destination] of Object.entries(legacyPosts)) {
	for (const source of [oldPath, oldPath.slice(0, -1)]) {
		const rule = config.redirects.find((entry) => entry.source === source);
		assert.equal(rule?.destination, destination, `Missing redirect for ${source}`);
		assert.equal(rule.permanent, true, source);
	}
}

const production = process.env.VERCEL_ENV === "production";
for (const [path, kind] of Object.entries({ ...pages, "/404.html": "error" })) {
	const file = join("dist", path, path.endsWith("/") ? "index.html" : "");
	const html = readFileSync(file, "utf8");
	const track = production && kind !== "error";
	for (const src of [
		"/_vercel/insights/script.js",
		"/_vercel/speed-insights/script.js",
		"/js/blog-stats.js",
	]) {
		assert.equal(html.includes(src), track, `${path} ${src}`);
	}
	for (const counter of ["siteUv", "sitePv", "postPv"]) {
		const rendered = new RegExp(`data-blog-stat=["']?${counter}\\b`).test(html);
		assert.equal(
			rendered,
			track && (counter !== "postPv" || kind === "post"),
			`${path} ${counter}`,
		);
	}
}
for (const file of ["js/blog-stats.js", "pagefind/pagefind.js", "rss.xml", "sitemap-index.xml"]) {
	accessSync(join("dist", file));
}
console.log("Verified article redirects, analytics, counters, search and feeds.");
