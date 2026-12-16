import { defineCollection } from "astro:content";
import { z } from "astro/zod";
import { glob } from "astro/loaders";

function uniqueTags(array: string[]) {
	if (!array.length) return array;
	const items = array.map((str) => str.trim()).filter(Boolean);
	const distinctItems = new Set(items);
	return Array.from(distinctItems);
}

const post = defineCollection({
	loader: glob({ pattern: "**/*.{md,mdx}", base: "./src/content/post" }),
	schema: ({ image }) =>
		z
			.object({
				coverImage: z
					.object({
						alt: z.string(),
						src: image(),
					})
					.optional(),
				description: z.string().min(10).max(160),
				draft: z.boolean().default(false),
				pinned: z.boolean().default(false),
				series: z
					.string()
					.trim()
					.regex(
						/^[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*$/u,
						"专栏标识请使用汉字、字母、数字、短横线或下划线",
					)
					.optional(),
				seriesOrder: z.number().int().positive().optional(),
				externalUrl: z.url().optional(),
				ogImage: z.string().optional(),
				publishDate: z
					.string()
					.or(z.date())
					.transform((val) => new Date(val)),
				tags: z.array(z.string()).default([]).transform(uniqueTags),
				title: z.string().max(120),
				updatedDate: z
					.string()
					.or(z.date())
					.optional()
					.transform((val) => (val ? new Date(val) : undefined)),
			})
			.refine((data) => (data.series === undefined) === (data.seriesOrder === undefined), {
				message: "请同时填写专栏 series 和篇序 seriesOrder，普通文章可同时省略",
			}),
});

const page = defineCollection({
	loader: glob({ pattern: "**/*.md", base: "./src/content/page" }),
	schema: z.object({
		title: z.string().max(120),
		description: z.string().max(160).optional(),
	}),
});

export const collections = { post, page };
