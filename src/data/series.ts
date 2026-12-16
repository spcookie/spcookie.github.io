import type { CollectionEntry } from "astro:content";

type Post = CollectionEntry<"post">;

interface SeriesInfo {
	title: string;
	description?: string;
}

export interface Series extends SeriesInfo {
	slug: string;
	posts: Post[];
}

// Optional display copy. The articles alone determine membership and reading order.
const descriptions = new Map<string, SeriesInfo>([
	[
		"server-basics",
		{
			title: "服务端部署与存储",
			description: "从 Linux 常用命令入手，用 Kubernetes 部署服务，再看 MinIO 如何存储和恢复数据。",
		},
	],
	[
		"auth",
		{
			title: "认证与授权",
			description: "为什么登录一次就能访问多个应用？第三方应用又是怎样获得授权的？",
		},
	],
	[
		"git-and-github",
		{
			title: "Git 与 GitHub",
			description: "给提交信息配上表情，再用一份 README 打理自己的 GitHub 主页。",
		},
	],
]);

/** Pass visible posts newest first. The most recently published series appears first. */
export function groupSeries(posts: readonly Post[]) {
	const groups = new Map<string, Series>();
	for (const post of posts) {
		const slug = post.data.series;
		if (!slug) continue;
		let group = groups.get(slug);
		if (!group) {
			group = { slug, ...(descriptions.get(slug) ?? { title: slug }), posts: [] };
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

export function getReadingContext(newestFirst: readonly Post[], post: Post) {
	const series = post.data.series ? groupSeries(newestFirst).get(post.data.series) : undefined;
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
