import assert from "node:assert/strict";
import { accessSync, globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import legacyPosts from "../lib/legacy-posts.json" with { type: "json" };
import pages from "../lib/stats-pages.json" with { type: "json" };
import { remoteImageSize } from "../src/plugins/remote-image-sizes.ts";
import { readPosts } from "../src/utils/sitemap.ts";
import config from "../vercel.json" with { type: "json" };
import { verificationFile } from "./stats-pages.mjs";

assert.deepEqual(readFileSync(join("dist", verificationFile)), readFileSync(join("public", verificationFile)));
assert.ok(!Object.hasOwn(pages, `/${verificationFile}`));

for (const [oldPath, destination] of Object.entries(legacyPosts)) {
	for (const source of [oldPath, oldPath.slice(0, -1)]) {
		const rule = config.redirects.find((entry) => entry.source === source);
		assert.equal(rule?.destination, destination, `Missing redirect for ${source}`);
		assert.equal(rule.permanent, true, source);
	}
}

// Check the final, minified HTML. JSON-LD is raw script text, so quotes and
// ampersands must survive a JSON.parse round trip without HTML entities.
const posts = new Map(readPosts().map(({ id, frontmatter }) => [`/posts/${id}/`, frontmatter]));
const base = (process.env.BASE_PATH || "/").replace(/\/?$/, "/");
const site = new URL(base, process.env.SITE_URL || "https://blog.spcookie.top");
const robots = readFileSync("dist/robots.txt", "utf8");
assert.ok(robots.includes(`Sitemap: ${new URL("sitemap-index.xml", site)}`));
const unescapeUrl = (value) => value.replaceAll("&apos;", "'").replaceAll("&#39;", "'").replaceAll("&amp;", "&");
const sitemap = new Set();
for (const file of globSync("dist/sitemap-[0-9]*.xml")) {
	for (const [, loc] of readFileSync(file, "utf8").matchAll(/<loc>([^<]+)<\/loc>/g)) {
		const url = unescapeUrl(loc);
		assert.ok(!sitemap.has(url), `Duplicate sitemap URL ${url}`);
		sitemap.add(url);
	}
}

function checkSeo(html, path, kind) {
	const [head] = html.split(/<\/head>|<body\b/i, 1);
	const canonical = [...head.matchAll(/<link\b(?=[^>]*\brel=["']?canonical\b)[^>]*\bhref=(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g)]
		.map(([, double, single, bare]) => unescapeUrl(double ?? single ?? bare));
	const noindex = /<meta\b(?=[^>]*\bname=["']?robots\b)[^>]*\bnoindex\b/.test(head);
	const url = new URL(path.slice(1), site).href;
	const redirect = posts.get(path)?.externalUrl;
	assert.equal(noindex, kind === "error" || Boolean(redirect), path);
	// Astro generates a refresh stub for external posts without rendering Base.astro.
	if (redirect) {
		assert.match(head, /<meta\b[^>]*\bhttp-equiv=["']?refresh\b/i, path);
		assert.deepEqual(canonical, [new URL(redirect, site).href], path);
		assert.ok(!sitemap.has(url), path);
		return;
	}

	const charsets = [...head.matchAll(/<meta\b[^>]*\s(?:charset=|http-equiv=["']?content-type\b)[^>]*>/gi)];
	assert.equal(charsets.length, 1, path);
	const [charset] = charsets;
	assert.match(charset[0], /^<meta\s+charset=(?:"utf-8"|'utf-8'|utf-8)\s*>$/i, path);
	// Count bytes including the entire declaration, even after non-ASCII text.
	assert.ok(Buffer.byteLength(head.slice(0, charset.index + charset[0].length)) <= 1024, path);
	if (kind === "error") {
		assert.equal(canonical.length, 0, path);
		return;
	}

	assert.deepEqual(canonical, [url], path);
	assert.ok(sitemap.delete(url), `Missing from sitemap: ${path}`);
	assert.equal(html.match(/<h1\b/g)?.length, 1, path);
	if (!posts.get(path)?.ogImage) {
		assert.match(head, /property=["']?og:image:alt\b/, path);
		assert.match(head, /name=["']?twitter:image:alt\b/, path);
	}
	const items = [...head.matchAll(/<script type=["']?application\/ld\+json["']?>(.*?)<\/script>/gs)]
		.map(([, json]) => JSON.parse(json));
	if (path === "/") assert.equal(items.find((item) => item["@type"] === "WebSite")?.url, url);
	if (kind === "post") {
		const post = items.find((item) => item["@type"] === "BlogPosting");
		assert.equal(post?.url, url, path);
		assert.equal(post?.mainEntityOfPage, url, path);
		assert.equal(post.headline, posts.get(path)?.title, path);
		assert.equal(post.description, posts.get(path)?.description, path);
		// A cached Markdown render can survive changes to the image plugin.
		for (const [img] of html.matchAll(/<img\b[^>]*>/g)) {
			const src = img.match(/\ssrc=["']?([^"'\s>]+)/)?.[1];
			const size = src && remoteImageSize(src);
			if (!size) continue;
			const width = img.match(/\swidth=["']?(\d+)/)?.[1];
			const height = img.match(/\sheight=["']?(\d+)/)?.[1];
			assert.deepEqual([Number(width), Number(height)], size, src);
		}
	}
}

const production = process.env.VERCEL_ENV === "production";
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
for (const [path, kind] of Object.entries({ ...pages, "/404.html": "error" })) {
	const file = join("dist", path, path.endsWith("/") ? "index.html" : "");
	const html = utf8.decode(readFileSync(file));
	checkSeo(html, path, kind);
	const track = production && kind !== "error" && !posts.get(path)?.externalUrl;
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
assert.deepEqual([...sitemap], [], "Unexpected sitemap URLs");
for (const file of ["js/blog-stats.js", "pagefind/pagefind.js", "rss.xml", "sitemap-index.xml"]) {
	accessSync(join("dist", file));
}
console.log("Verified article redirects, SEO, analytics, counters, search and feeds.");
