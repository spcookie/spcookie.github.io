import { getCollection } from "astro:content";

export async function getShowcase() {
	const projects = await getCollection("projects", ({ data }) => !import.meta.env.PROD || !data.draft);
	return projects
		.sort((a, b) => a.data.order - b.data.order || a.id.localeCompare(b.id))
		.map(({ data }) => data);
}
