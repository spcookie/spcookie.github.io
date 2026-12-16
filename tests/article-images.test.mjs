import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import rehypeUnwrapImages from "rehype-unwrap-images";
import remarkDirective from "remark-directive";
import { remarkAdmonitions } from "../src/plugins/remark-admonitions.ts";
import { remarkArticleImages } from "../src/plugins/remark-article-images.ts";

const renderer = await createMarkdownProcessor({
	remarkPlugins: [remarkDirective, remarkArticleImages, remarkAdmonitions],
	rehypePlugins: [rehypeUnwrapImages],
});
const fileURL = new URL("../src/content/post/demo/index.md", import.meta.url);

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
