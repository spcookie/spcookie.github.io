import type { Image, Paragraph, Root } from "mdast";
import type {} from "mdast-util-directive";
import { toString as mdastToString } from "mdast-util-to-string";
import type { Plugin } from "unified";
import { visit } from "unist-util-visit";
import { remoteImageSize } from "./remote-image-sizes.ts";

/** Keep the image in the Markdown tree so Astro resolves it relative to the post. */
export const remarkArticleImages: Plugin<[], Root> = () => (tree, file) => {
	visit(tree, "containerDirective", (node) => {
		if (node.name === "figure-tabs") {
			node.data = { hName: "div", hProperties: { className: ["figure-tabs"] } };
		}
	});
	visit(tree, "leafDirective", (node, index, parent) => {
		if (node.name !== "image" || !parent || index === undefined) return;
		const { src, alt, width, tab, selected } = node.attributes ?? {};
		const source = src?.trim() || file.fail("图片缺少 src", node);
		if (width != null && !/^[1-9]\d*$/.test(width)) file.fail("图片宽度须为正整数", node);

		// remark-directive reads the minutes in “10:49” as an inline directive.
		// Keep the literal text in both the caption and its generated alt text.
		visit(node, "textDirective", (part, i, container) => {
			if (!container || i === undefined || !part.position) return;
			const { start, end } = part.position;
			container.children[i] = {
				type: "text",
				value: file.toString().slice(start.offset, end.offset),
			};
		});
		const caption = mdastToString(node);
		const image: Image = {
			type: "image",
			url: source.includes("/") ? source : `./images/${source}`,
			alt: alt ?? caption,
		};
		// Constrain display only. The zoom dialog uses the full-size asset.
		if (width) image.data = { hProperties: { style: `width: ${width}px` } };
		const block: Paragraph = { type: "paragraph", children: [image] };
		if (caption || tab) {
			block.data = {
				hName: "figure",
				hProperties: { dataTab: tab, dataSelected: selected != null ? "" : undefined },
			};
			if (caption) {
				block.children.push({
					type: "emphasis",
					data: { hName: "figcaption" },
					children: node.children,
				});
			}
		}
		parent.children[index] = block;
	});

	let firstImage = true;
	visit(tree, "image", (node) => {
		const size = remoteImageSize(node.url);
		if (size) {
			node.data ??= {};
			node.data.hProperties = {
				className: ["natural-size"],
				width: size[0],
				height: size[1],
				decoding: "async",
				...(!firstImage && { loading: "lazy" }),
				...node.data.hProperties,
			};
		}
		firstImage = false;
	});

	// Older posts use standalone HTML for a smaller display width. Keep that
	// width in CSS so PhotoSwipe gets intrinsic dimensions even before loading.
	visit(tree, "html", (node) => {
		const match = /^<img src="([^"]+)" alt="[^"]*" width="(\d+)" loading="lazy"\s*\/>$/.exec(node.value);
		if (!match) return;
		const size = remoteImageSize(match[1]);
		if (!size) return;
		node.value = node.value.replace(
			/width="\d+"/,
			`width="${size[0]}" height="${size[1]}" style="width: ${match[2]}px" decoding="async"`,
		);
	});
};
