import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Exact paths relative to the site root. Even the .html files are opaque tokens.
export const verificationFiles = Object.freeze([
	"google7daa8542710d8273.html",
	"baidu_verify_codeva-HMgnsyncw9.html",
	"BingSiteAuth.xml",
]);

export function checkVerificationFiles(root, pages) {
	for (const file of verificationFiles) {
		const source = readFileSync(join(root, "public", file));
		const output = readFileSync(join(root, "dist", file));
		assert.ok(output.equals(source), `Verification file changed: ${file}`);
		assert.ok(!Object.hasOwn(pages, `/${file}`), `Verification file in stats: ${file}`);
	}
}
