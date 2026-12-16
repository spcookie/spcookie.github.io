import assert from "node:assert/strict";
import { test } from "node:test";
import { getReadingContext, groupSeries } from "../src/utils/series.ts";

const slug = "test-tutorial";
const series = { collection: "series", id: slug };
const guide = { collection: "series", id: "test-guide" };
const definitions = [
	{ ...guide, data: { title: "Guide" } },
	{ ...series, data: { title: "Tutorial", description: "Three parts" } },
	{ id: "unpublished", data: { title: "No visible articles" } },
];
const first = { id: "a", data: { title: "A", series, seriesOrder: 2 } };
const middle = { id: "b", data: { title: "B", series, seriesOrder: 10 } };
const last = { id: "c", data: { title: "C", series, seriesOrder: 20, pinned: true } };
const other = { id: "d", data: { title: "D", series: guide, seriesOrder: 2 } };
const standalone = { id: "e", data: { title: "E" } };
const posts = [last, standalone, first, other, middle];

test("Series use numeric reading order independently of pins and publication dates", () => {
	const source = structuredClone(posts);
	const groups = groupSeries(posts, definitions);
	assert.deepEqual([...groups.keys()], [slug, guide.id]);
	const tutorial = groups.get(slug);
	assert.equal(tutorial.slug, slug);
	assert.equal(tutorial.title, "Tutorial");
	assert.equal(tutorial.description, "Three parts");
	assert.deepEqual(tutorial.posts, [first, middle, last]);
	assert.deepEqual(groups.get("test-guide").posts, [other]);
	assert.deepEqual(posts, source);
});

test("Duplicate reading positions are rejected within a series", () => {
	const duplicate = { id: "f", data: { title: "F", series, seriesOrder: 2 } };
	assert.throws(() => groupSeries([first, duplicate], definitions), /test-tutorial.*2.*a.*f/);
});

test("Missing series references identify the article and the expected YAML file", () => {
	assert.throws(() => groupSeries([middle], []), /b .*src\/content\/series\/test-tutorial\.yaml/);
});

test("Series navigation stays within the series and stops at each end", () => {
	const groups = groupSeries(posts, definitions);
	const ordered = [first, middle, last];
	for (const [index, post] of ordered.entries()) {
		const context = getReadingContext(posts, post, groups);
		assert.equal(context.series.slug, slug);
		assert.equal(context.index, index);
		assert.deepEqual(context.previous, ordered[index - 1]);
		assert.deepEqual(context.next, ordered[index + 1]);
	}
});

test("Standalone posts keep chronological neighbors from the full archive", () => {
	const { series, previous, next } = getReadingContext(posts, standalone, groupSeries(posts, definitions));
	assert.equal(series, undefined);
	assert.deepEqual(previous, first);
	assert.deepEqual(next, last);
});
