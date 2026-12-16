import assert from "node:assert/strict";
import { test } from "node:test";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import { remarkSectionIds } from "../src/plugins/remark-section-ids.ts";
import { prioritizePinned } from "../src/utils/pinned.ts";

test("Pinned posts keep their relative order without changing the source or losing overflow", () => {
	const posts = [false, true, false, true, true, false, true].map((pinned, id) => ({ id, data: { pinned } }));
	const ids = (list) => list.map((post) => post.id);
	assert.deepEqual(ids(prioritizePinned(posts)), [1, 3, 4, 0, 2, 5, 6]);
	assert.deepEqual(ids(posts), [0, 1, 2, 3, 4, 5, 6]);
	assert.deepEqual(prioritizePinned([]), []);
});

test("Chinese heading links and the article outline preserve case, punctuation and duplicate IDs", async () => {
	const renderer = await createMarkdownProcessor({ remarkPlugins: [remarkSectionIds] });
	const { code, metadata } = await renderer.render(
		"## Charter 交易模型 1 至 13\n\n### **收破**，还是回访？\n\n### 收破，还是回访？",
	);
	const ids = ["Charter-交易模型-1-至-13", "收破，还是回访？", "收破，还是回访？-v2"];
	assert.deepEqual(metadata.headings.map(({ slug }) => slug), ids);
	for (const id of ids) assert.ok(code.includes(`id="${id}"`));
});
