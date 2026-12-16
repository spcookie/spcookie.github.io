import assert from "node:assert/strict";
import { test } from "node:test";
import { getReadingContext, groupSeries } from "../src/data/series.ts";

const slug = "test-tutorial";
const first = { id: "a", data: { title: "A", series: slug, seriesOrder: 2 } };
const middle = { id: "b", data: { title: "B", series: slug, seriesOrder: 10 } };
const last = { id: "c", data: { title: "C", series: slug, seriesOrder: 20, pinned: true } };
const other = { id: "d", data: { title: "D", series: "test-guide", seriesOrder: 2 } };
const standalone = { id: "e", data: { title: "E" } };
const posts = [last, standalone, first, other, middle];

test("Series use numeric reading order independently of pins and publication dates", () => {
	const source = structuredClone(posts);
	const groups = groupSeries(posts);
	assert.equal(groups.size, 2);
	const series = groups.get(slug);
	assert.equal(series.slug, slug);
	assert.equal(series.title, slug);
	assert.deepEqual(series.posts, [first, middle, last]);
	assert.deepEqual(groups.get("test-guide").posts, [other]);
	assert.deepEqual(posts, source);
});

test("Duplicate reading positions are rejected within a series", () => {
	const duplicate = { id: "f", data: { title: "F", series: slug, seriesOrder: 2 } };
	assert.throws(() => groupSeries([first, duplicate]));
});

test("Series navigation stays within the series and stops at each end", () => {
	const ordered = [first, middle, last];
	for (const [index, post] of ordered.entries()) {
		const context = getReadingContext(posts, post);
		assert.equal(context.series.slug, slug);
		assert.equal(context.index, index);
		assert.deepEqual(context.previous, ordered[index - 1]);
		assert.deepEqual(context.next, ordered[index + 1]);
	}
});

test("Standalone posts keep chronological neighbors from the full archive", () => {
	const { series, previous, next } = getReadingContext(posts, standalone);
	assert.equal(series, undefined);
	assert.deepEqual(previous, first);
	assert.deepEqual(next, last);
});
