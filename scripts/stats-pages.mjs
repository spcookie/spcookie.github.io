import { existsSync, globSync, readFileSync, writeFileSync } from "node:fs";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { buildScopes, canonical } from "../lib/stats-path.js";

// This plain-text ownership token is served verbatim, outside the blog layout.
export const verificationFile = "google7daa8542710d8273.html";

export function listPages(dist) {
	const pages = {};
	for (const file of globSync("**/*.html", { cwd: dist }).sort()) {
		if (file === verificationFile) continue;
		const path = canonical(`/${file.split(sep).join("/")}`);
		if (!path || Object.hasOwn(pages, path)) throw new Error(`Invalid or duplicate route: ${file}`);
		if (path === "/404.html" || path === "/404/") continue;

		// Only BlogPost.astro marks its content for indexing. Archive and paginated
		// routes also live under /posts/, so their URLs alone are not enough.
		const html = readFileSync(join(dist, file), "utf8");
		pages[path] = /<[a-z][^>]*\sdata-pagefind-body(?=[\s=>])/i.test(html) ? "post" : "page";
	}
	if (pages["/"] !== "page") throw new Error("Missing homepage in Astro output");
	buildScopes(pages); // Require a generated article for every historical counter.
	return pages;
}

if (import.meta.main) {
	const pages = listPages(fileURLToPath(new URL("../dist/", import.meta.url)));
	const file = new URL("../lib/stats-pages.json", import.meta.url);
	const data = `${JSON.stringify(pages, null, 2)}\n`;
	if (!existsSync(file) || readFileSync(file, "utf8") !== data) writeFileSync(file, data);
	console.log(`Stats manifest: ${Object.keys(pages).length} pages`);
}
