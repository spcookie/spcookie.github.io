import type { CollectionEntry } from "astro:content";

type Post = CollectionEntry<"post">;
type Definition = CollectionEntry<"series">;
export type Series = Definition["data"] & { slug: string; posts: Post[] };

/** Only visible posts create groups, in newest-first order. */
export function groupSeries(posts: readonly Post[], definitions: readonly Definition[]) {
	const metadata = new Map(definitions.map(({ id, data }) => [id, data]));
	const groups = new Map<string, Series>();
	for (const post of posts) {
		if (!post.data.series) continue;
		const slug = post.data.series.id;
		let group = groups.get(slug);
		if (!group) {
			const info = metadata.get(slug);
			if (!info) {
				throw new Error(`文章 ${post.id} 引用了未定义的专栏，请检查 src/content/series/${slug}.yaml`);
			}
			group = { slug, ...info, posts: [] };
			groups.set(slug, group);
		}
		group.posts.push(post);
	}
	for (const group of groups.values()) {
		// The collection schema requires a positive order for every series member.
		group.posts.sort((a, b) => (a.data.seriesOrder ?? 0) - (b.data.seriesOrder ?? 0));
		for (const [i, post] of group.posts.entries()) {
			const previous = group.posts[i - 1];
			if (previous && previous.data.seriesOrder === post.data.seriesOrder) {
				throw new Error(
					`专栏 ${group.slug} 的篇序 ${post.data.seriesOrder} 重复：${previous.id}、${post.id}`,
				);
			}
		}
	}
	return groups;
}

export function getReadingContext(newestFirst: readonly Post[], post: Post, groups: ReadonlyMap<string, Series>) {
	const series = post.data.series ? groups.get(post.data.series.id) : undefined;
	const order = series?.posts ?? newestFirst;
	const index = order.findIndex((entry) => entry.id === post.id);
	const step = series ? 1 : -1;
	return {
		series,
		index,
		previous: order[index - step],
		next: order[index + step],
	};
}
