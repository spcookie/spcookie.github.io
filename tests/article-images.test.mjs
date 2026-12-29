import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import rehypeUnwrapImages from "rehype-unwrap-images";
import remarkDirective from "remark-directive";
import { getSlide } from "../src/components/blog/article-gallery.ts";
import { remarkAdmonitions } from "../src/plugins/remark-admonitions.ts";
import { remarkArticleImages } from "../src/plugins/remark-article-images.ts";

const renderer = await createMarkdownProcessor({
	remarkPlugins: [remarkDirective, remarkArticleImages, remarkAdmonitions],
	rehypePlugins: [rehypeUnwrapImages],
});
const fileURL = new URL("../src/content/post/demo/index.md", import.meta.url);

test("PhotoSwipe can enlarge lazy SVG steps without animating to a hidden tab", () => {
	for (const src of ["/_astro/walk.svg", "/_image?href=walk&w=621&h=396&f=svg"]) {
		const image = {
			src,
			alt: "图解",
			getAttribute: (key) => ({ width: "621", height: "396" })[key],
			closest: () => ({ querySelector: () => ({ textContent: " 观察 10:49 到 10:51。 " }) }),
		};
		const slide = getSlide(image, false);
		assert.ok(slide.width > 621);
		assert.equal(slide.width / slide.height, 621 / 396);
		assert.equal(slide.caption, "观察 10:49 到 10:51。");
		assert.equal(slide.element, undefined);
		assert.equal(getSlide(image, true).element, image);
	}
});

test("PhotoSwipe serializes rendered Mermaid diagrams as padded vector slides", () => {
	const svg = {
		getAttribute: (key) => (key === "viewBox" ? "-67 -10 1676 855" : null),
		innerHTML: "<g><text>Turn</text></g>",
		querySelector: (selector) => (selector === "title" ? { textContent: " 单轮状态机 " } : null),
	};
	const container = {
		clientWidth: 680,
		scrollWidth: 680,
		querySelector: (selector) => (selector === "svg" ? svg : null),
		closest: () => null,
	};
	const slide = getSlide(container, true);
	assert.match(slide.src, /^data:image\/svg\+xml;charset=utf-8,/);
	const xml = decodeURIComponent(slide.src.slice("data:image/svg+xml;charset=utf-8,".length));
	assert.match(xml, /viewBox="-91 -34 1724 903"/);
	assert.match(xml, /width="1724" height="903"/);
	assert.match(xml, /fill="#fbf6ec"/);
	assert.match(xml, /<g><text>Turn<\/text><\/g>/);
	assert.deepEqual([slide.width, slide.height], [1724 * 4, 903 * 4]);
	assert.equal(slide.caption, "单轮状态机");
	assert.equal(slide.alt, "单轮状态机");
	assert.equal(slide.element, container);
	assert.equal(getSlide(container, false).element, undefined);
	assert.equal(getSlide({ ...container, scrollWidth: 1280 }, true).element, undefined);
});

test("PhotoSwipe uses the selected source and intrinsic size of external images", () => {
	const image = {
		src: "https://img.spcookie.top/example.png",
		alt: "集群结构",
		getAttribute: (key) => (key === "width" ? "360" : null),
		closest: () => null,
	};
	const pending = getSlide(image, true);
	assert.equal(pending.element, undefined);
	assert.equal(pending.height, 0);
	const currentSrc = "https://img.spcookie.top/example@2x.png";
	const slide = getSlide({ ...image, currentSrc, naturalWidth: 1200, naturalHeight: 720 }, true);
	assert.equal(slide.src, currentSrc);
	assert.deepEqual([slide.width, slide.height], [1200, 720]);
	assert.equal(slide.caption, image.alt);
});

test("Astro collects regular images and sized illustrations relative to the post", async () => {
	const { code, metadata } = await renderer.render(
		'![概览](./images/map.png)\n\n::image{src="cluster.png" alt="集群结构" width="640"}',
		{ fileURL },
	);
	assert.deepEqual(metadata.localImagePaths, ["./images/map.png", "./images/cluster.png"]);
	assert.match(code, /集群结构/);
	assert.match(code, /width: 640px/);
	assert.doesNotMatch(code, /figcaption|::image/);
});

test("Known remote images reserve intrinsic space without rewriting sources or display widths", async () => {
	const root = "https://img.spcookie.top/posts/cas/";
	const first = `${root}cas-app1-2024-07-29.jpg`;
	const small = `${root}cas-app1-2-2024-07-29.jpg`;
	const last = `${root}cas-app2-2024-07-29.jpg`;
	const { code, metadata } = await renderer.render(
		`![cas-app1](${first})

<img src="${small}" alt="再次访问" width="360" loading="lazy" />

![cas-app2](${last})`,
		{ fileURL },
	);
	const images = code.match(/<img [^>]+>/g);
	assert.equal(images.length, 3);
	assert.deepEqual(metadata.remoteImagePaths, []);
	for (const [i, src] of [first, small, last].entries()) {
		assert.ok(images[i].includes(`src="${src}"`));
		assert.match(images[i], /decoding="async"/);
		assert.equal(images[i].includes('loading="lazy"'), i !== 0);
	}
	assert.match(images[0], /width="2412" height="1491"/);
	assert.match(images[1], /width="1302" height="1041"/);
	assert.match(images[1], /width: 360px/);
	assert.match(images[2], /width="1941" height="1491"/);
});

test("Unknown or third-party images do not inherit another image's dimensions", async () => {
	const { code } = await renderer.render(
		"![新图](https://img.spcookie.top/posts/cas/new.jpg)\n\n" +
			"![示例](https://example.org/posts/cas/cas-app1-2024-07-29.jpg)",
		{ fileURL },
	);
	assert.doesNotMatch(code, /width=|height=|loading=|decoding=/);
});

test("Stepped diagrams expose captions, tab names and the selected step to the viewer", async () => {
	const { code, metadata } = await renderer.render(
		`:::figure-tabs
::image[第一步]{src="step1.svg" tab="定点"}
::image[观察 10:49 到 10:51。]{src="./images/step2.svg" tab="回访" selected}
:::`,
		{ fileURL },
	);
	assert.deepEqual(metadata.localImagePaths, ["./images/step1.svg", "./images/step2.svg"]);
	assert.match(code, /<div class="figure-tabs"><figure data-tab="定点">/);
	assert.match(code, /<figure data-tab="回访" data-selected="">/);
	assert.match(code, /<figcaption>第一步<\/figcaption>/);
	assert.match(code, /<figcaption>观察 10:49 到 10:51。<\/figcaption>/);
	assert.equal(code.match(/观察 10:49 到 10:51。/g)?.length, 2);
});
