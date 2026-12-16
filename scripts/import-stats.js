import { readFileSync } from "node:fs";
import { neonRunner, setBaselines } from "../lib/stats-db.js";
import pages from "../lib/stats-pages.json" with { type: "json" };
import { buildScopes, canonical } from "../lib/stats-path.js";

const scopes = buildScopes(pages);

export function parseSnapshot(snapshot) {
	const entries = {};
	const accept = (key, n) => {
		if (!Number.isSafeInteger(n) || n < 0 || Object.hasOwn(entries, key)) {
			throw new Error(`Invalid or duplicate history entry for ${key}`);
		}
		entries[key] = n;
	};
	if (snapshot.sitePv !== undefined) accept("@site", snapshot.sitePv);
	for (const [path, pv] of Object.entries(snapshot.posts || {})) {
		const key = scopes.get(canonical(path));
		if (!key) throw new Error(`Unknown article: ${path}`);
		accept(key, pv);
	}
	if (!Object.keys(entries).length) throw new Error("No PV values supplied");
	return entries;
}

async function main() {
	const entries = parseSnapshot(JSON.parse(readFileSync(process.argv[2], "utf8")));
	console.log("Validated baseline rows:", Object.keys(entries).length);
	if (process.argv[3] !== "--apply") return;
	if (!process.env.DATABASE_URL) throw new Error("Missing DATABASE_URL");
	await setBaselines(neonRunner(process.env.DATABASE_URL), entries);
	console.log("Legacy PV baselines updated. Live counts were preserved.");
}

if (import.meta.main)
	main().catch(() => {
		console.error("Import failed. Check the snapshot and database configuration.");
		process.exitCode = 1;
	});
