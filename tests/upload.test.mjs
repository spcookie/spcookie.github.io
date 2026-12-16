import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { uploadImage } from "../scripts/upload.mjs";

const image = fileURLToPath(new URL("../public/icon.png", import.meta.url));

test("Uploads the original bytes under posts/<slug> without replacing existing blobs", async (t) => {
	const upload = t.mock.fn();
	const result = await uploadImage(["k8s-note", image, "--alt", "集群 [示意图]"], upload);
	assert.equal(upload.mock.callCount(), 1);
	const [path, bytes, options] = upload.mock.calls[0].arguments;
	assert.equal(path, "posts/k8s-note/icon.png");
	assert.deepEqual(bytes, await readFile(image));
	assert.equal(options.access, "public");
	assert.equal(options.allowOverwrite, false);
	assert.equal(options.addRandomSuffix, false);
	assert.equal(options.contentType, "image/png");
	assert.equal(
		result.markdown,
		"![集群 \\[示意图\\]](https://img.spcookie.top/posts/k8s-note/icon.png)",
	);
});

test("Dry runs generate Markdown without writing to Blob", async (t) => {
	const upload = t.mock.fn();
	const result = await uploadImage(["cas", image, "--dry-run"], upload);
	assert.equal(upload.mock.callCount(), 0);
	assert.deepEqual(result, {
		dryRun: true,
		markdown: "![icon](https://img.spcookie.top/posts/cas/icon.png)",
	});
});

test("Invalid paths and non-images are rejected before upload", async (t) => {
	const upload = t.mock.fn();
	await assert.rejects(uploadImage(["../cas", image], upload), /文章标识/);
	await assert.rejects(uploadImage(["cas", fileURLToPath(import.meta.url)], upload));
	assert.equal(upload.mock.callCount(), 0);
});

test("Failed uploads do not produce a Markdown link", async () => {
	await assert.rejects(
		uploadImage(["cas", image], async () => {
			throw new Error("already exists");
		}),
		/already exists/,
	);
});
