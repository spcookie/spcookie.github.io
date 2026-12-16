import { basename } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";

// Both articles originally shared one set of published diagram URLs.
export const getStaticPaths = (() => {
	const figures = import.meta.glob<string>("/src/content/post/{ict-price-action,ict-trading-models}/images/*.svg", {
		eager: true,
		import: "default",
		query: "?raw",
	});
	return Object.entries(figures).map(([path, svg]) => ({
		params: { file: basename(path, ".svg") },
		props: { svg },
	}));
}) satisfies GetStaticPaths;

export const GET: APIRoute = ({ props }) =>
	new Response(props.svg, { headers: { "Content-Type": "image/svg+xml" } });
