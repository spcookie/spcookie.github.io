import { basename } from "node:path";
import type { APIRoute, GetStaticPaths } from "astro";

// Preserve previously published diagram URLs from the same source as the post.
export const getStaticPaths = (() => {
	const figures = import.meta.glob<string>("/src/content/post/ict-price-action/images/*.svg", {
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
