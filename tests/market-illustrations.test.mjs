import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { test } from "node:test";

const posts = new URL("../src/content/post/", import.meta.url);
const guides = new Set(["ict-price-action", "ict-trading-models"]);

test("Each market model and ICT lesson has its own local illustration", () => {
	let models = 0;
	for (const file of globSync("*/index.md", { cwd: posts })) {
		const url = new URL(file, posts);
		const text = readFileSync(url, "utf8");
		if (!/^series: market-reading$/m.test(text)) continue;

		const guide = guides.has(file.split("/")[0]);
		const seen = new Set();
		const sections = text.split(guide ? /(?=^#{2,3} )/m : /(?=^## )/m);
		for (const section of sections) {
			if (!section.startsWith(guide ? "### " : "## 独立交易模型｜")) continue;
			const heading = section.split("\n", 1)[0];
			const figure = /^::image\[[^\n]+\]\{src="([^"]+\.svg)"/m.exec(section);
			assert.ok(figure, `${file} 缺少配图 ${heading}`);
			const src = figure[1];
			assert.ok(!seen.has(src), `${file} 重复使用模型图 ${src}`);
			seen.add(src);
			const svg = readFileSync(new URL(`./images/${src}`, url), "utf8");
			assert.match(svg, /<svg\b[^>]*\bviewBox=/);
		}
		assert.ok(seen.size > 0, `${file} 没有找到模型或读图小节`);
		if (!guide) models += seen.size;
	}

	const series = readFileSync(new URL("../series/market-reading.yaml", posts), "utf8");
	const advertised = series.match(/(\d+) 套独立交易练习/);
	assert.equal(models, Number(advertised?.[1]), "核对交易专栏简介中的模型总数");
});
