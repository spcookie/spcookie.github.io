import legacyPosts from "./legacy-posts.json" with { type: "json" };

// Astro and Vercel can serve the same document through several spellings.
export function canonical(input) {
	if (typeof input !== "string" || !input.startsWith("/") || input.length > 2048) return null;
	const raw = input.split(/[?#]/, 1)[0];
	if (/%(?:2f|5c)/i.test(raw)) return null;
	let path;
	try {
		path = decodeURIComponent(raw).normalize("NFC");
	} catch {
		return null;
	}
	if (/[\p{Cc}\\?#]|\/\/|(?:^|\/)\.{1,2}(?:\/|$)/u.test(path)) return null;
	path = path.replace(/\/index\.html$/, "/");
	return path.endsWith("/") || path.endsWith(".html") ? path : `${path}/`;
}

// The original Hexo path is the permanent database key for a migrated post.
// Page-only routes have a null scope, while unknown routes have no entry.
export function buildScopes(pages, aliases = legacyPosts) {
	const scopes = new Map();
	for (const [path, kind] of Object.entries(pages)) {
		scopes.set(path, kind === "post" ? path : null);
	}
	for (const [oldPath, currentPath] of Object.entries(aliases)) {
		if (
			canonical(oldPath) !== oldPath ||
			pages[oldPath] === "post" ||
			pages[currentPath] !== "post" ||
			scopes.get(currentPath) !== currentPath
		) {
			throw new Error(`Invalid or conflicting post mapping: ${oldPath} -> ${currentPath}`);
		}
		scopes.set(oldPath, oldPath);
		scopes.set(currentPath, oldPath);
	}
	return scopes;
}
