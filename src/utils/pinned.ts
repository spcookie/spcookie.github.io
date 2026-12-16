export const MAX_PINNED = 3;

/** Input is newest first. Preserve order within both groups and keep every post once. */
export function prioritizePinned<T extends { data: { pinned: boolean } }>(posts: readonly T[]) {
	const featured: T[] = [];
	const rest: T[] = [];
	for (const post of posts) {
		if (post.data.pinned && featured.length < MAX_PINNED) featured.push(post);
		else rest.push(post);
	}
	return [...featured, ...rest];
}
