import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import legacyPosts from "../lib/legacy-posts.json" with { type: "json" };
import { listPages } from "../scripts/stats-pages.mjs";
import { checkVerificationFiles } from "../scripts/verification-files.mjs";

const google = "google7daa8542710d8273.html";
const baidu = "baidu_verify_codeva-HMgnsyncw9.html";
const bing = "BingSiteAuth.xml";

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), "blog-verification-"));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	return root;
}

test("only exact root verification files are omitted from the page manifest", (t) => {
	const dist = fixture(t);
	writeFileSync(join(dist, "index.html"), "<h1>Home</h1>");
	for (const path of Object.values(legacyPosts)) {
		const file = join(dist, path, "index.html");
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "<article data-pagefind-body></article>");
	}
	const pages = [
		"ordinary.html",
		"baidu_verify_codeva-HMgnsyncw8.html",
		"google7daa8542710d8274.html",
		`nested/${baidu}`,
		`nested/${google}`,
	];
	mkdirSync(join(dist, "nested"));
	for (const name of [google, baidu, bing, ...pages]) writeFileSync(join(dist, name), "token");
	const manifest = listPages(dist);
	assert.equal(manifest["/"], "page");
	for (const name of [google, baidu, bing]) assert.ok(!Object.hasOwn(manifest, `/${name}`), name);
	for (const name of pages) assert.equal(manifest[`/${name}`], "page", name);

	// Replace the original first so this also exercises case-insensitive filesystems.
	rmSync(join(dist, baidu));
	const otherCase = "baidu_verify_codeva-hMgnsyncw9.html";
	writeFileSync(join(dist, otherCase), "token");
	assert.equal(listPages(dist)[`/${otherCase}`], "page");
});

for (const file of [google, baidu, bing]) {
	test(`deployment requires unchanged bytes and no stats entry for ${file}`, (t) => {
		const root = fixture(t);
		for (const dir of ["public", "dist"]) {
			mkdirSync(join(root, dir));
			for (const name of [google, baidu, bing]) writeFileSync(join(root, dir, name), name);
		}
		const pages = { "/": "page", "/baidu_verify_other.html": "page" };
		checkVerificationFiles(root, pages);
		assert.throws(() => checkVerificationFiles(root, { ...pages, [`/${file}`]: "page" }), {
			message: `Verification file in stats: ${file}`,
		});

		const output = join(root, "dist", file);
		for (const changed of [`${file}\n`, `_${file.slice(1)}`]) {
			writeFileSync(output, changed);
			assert.throws(() => checkVerificationFiles(root, pages), {
				message: `Verification file changed: ${file}`,
			});
		}
		rmSync(output);
		assert.throws(() => checkVerificationFiles(root, pages), { code: "ENOENT", path: output });
	});
}
