import { getCollection } from "astro:content";
import { getAllPosts, sortMDByDate } from "@/data/post";
import { groupSeries } from "@/utils/series";

export type { Series } from "@/utils/series";

export async function getSeriesCatalog() {
	const [posts, definitions] = await Promise.all([getAllPosts(), getCollection("series")]);
	const newestFirst = sortMDByDate(posts);
	return { newestFirst, groups: groupSeries(newestFirst, definitions) };
}
