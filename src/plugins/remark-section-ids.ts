import type { Root } from "mdast";
import { toString as headingText } from "mdast-util-to-string";
import type { Plugin } from "unified";
import { visit } from "unist-util-visit";

// The handbook links to headings by their original case and Chinese punctuation.
// Supply ids before Astro collects the outline, so links, TOC and headings agree.
export const remarkSectionIds: Plugin<[], Root> = () => (tree) => {
	const used = new Set<string>();
	visit(tree, "heading", (node) => {
		node.data ??= {};
		node.data.hProperties ??= {};
		const properties = node.data.hProperties;
		const base = String(properties.id ?? headingText(node)).trim().replace(/\s+/g, "-") || "section";
		let id = base;
		for (let n = 2; used.has(id); n++) id = `${base}-v${n}`;
		properties.id = id;
		used.add(id);
	});
};
