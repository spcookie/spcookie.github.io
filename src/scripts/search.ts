import { withBase } from "@/utils/path";

// Pagefind generates the browser module after Astro finishes building.
interface SearchHit {
	url: string;
	meta: { title?: string; description?: string };
	excerpt: string;
}

interface Pagefind {
	filters(): Promise<{ tag?: Record<string, number> }>;
	search(
		term: string | null,
		options: { filters: { tag?: string } },
	): Promise<{ results: { data(): Promise<SearchHit> }[] }>;
}

function element<T extends HTMLElement>(id: string) {
	const node = document.getElementById(id);
	if (!node) throw new Error(`Missing search element #${id}`);
	return node as T;
}

const dialog = element<HTMLDialogElement>("site-search");
const trigger = element<HTMLButtonElement>("open-search");
const query = element<HTMLInputElement>("search-query");
const tags = element<HTMLSelectElement>("search-tag");
const status = element("search-status");
const suggestions = element("search-suggestions");
const list = element("search-results");
let index: Promise<Pagefind> | undefined;
let revision = 0;
let timer: number;

async function loadIndex() {
	const path = withBase("/pagefind/pagefind.js");
	const pagefind: Pagefind = await import(/* @vite-ignore */ path);
	const filters = await pagefind.filters();
	const entries = Object.entries(filters.tag ?? {}).sort(
		([a, countA], [b, countB]) => countB - countA || a.localeCompare(b, "zh-CN"),
	);
	for (const [tag, count] of entries) {
		tags.add(new Option(`${tag} (${count})`, tag));
	}
	tags.hidden = !entries.length;
	return pagefind;
}

function showSuggestions() {
	status.textContent = tags.hidden ? "输入关键词查找文章" : "按标签浏览";
	for (const option of Array.from(tags.options).slice(1, 8)) {
		const button = document.createElement("button");
		button.type = "button";
		button.textContent = option.value;
		button.addEventListener("click", () => {
			tags.value = option.value;
			query.focus();
			update();
		});
		suggestions.append(button);
	}
}

function resultItem(hit: SearchHit, term: string) {
	const item = document.createElement("li");
	const link = document.createElement("a");
	const url = new URL(hit.url, location.origin);
	if (url.origin !== location.origin) throw new Error("Invalid search result URL");
	link.href = url.href;
	const title = document.createElement("strong");
	title.textContent = hit.meta.title ?? hit.url;
	const snippet = document.createElement("p");
	if ((!term || !hit.excerpt) && hit.meta.description) {
		snippet.textContent = hit.meta.description;
	} else {
		// Only allow the exact highlight tags in Pagefind's entity-encoded excerpt.
		snippet.innerHTML = hit.excerpt.replace(/<(?!\/?mark>)/g, "&lt;");
	}
	link.append(title, snippet);
	item.append(link);
	return item;
}

async function search(id: number) {
	try {
		index ??= loadIndex().catch((error) => {
			index = undefined;
			throw error;
		});
		const pagefind = await index;
		if (id !== revision) return;
		const term = query.value.trim();
		const tag = tags.value;
		if (!term && !tag) return showSuggestions();

		const { results } = await pagefind.search(term || null, { filters: tag ? { tag } : {} });
		if (id !== revision) return;
		if (!results.length) {
			status.textContent = tag ? "此标签下没有匹配的文章" : "未找到相关文章，试试其他关键词";
			return;
		}
		const hits = await Promise.all(results.map((result) => result.data()));
		if (id !== revision) return;
		list.replaceChildren(...hits.map((hit) => resultItem(hit, term)));
		status.textContent = `找到 ${hits.length} 篇文章`;
	} catch {
		if (id === revision) status.textContent = "搜索暂时不可用，请稍后重试";
	}
}

function update(delay = 0) {
	const id = ++revision;
	clearTimeout(timer);
	suggestions.replaceChildren();
	list.replaceChildren();
	if (import.meta.env.DEV) {
		status.textContent = "搜索索引在构建后生成，请在预览站中搜索。";
		return;
	}
	status.textContent = index ? "正在搜索…" : "正在加载搜索索引…";
	timer = window.setTimeout(() => search(id), delay);
}

function openSearch() {
	if (!dialog.open) {
		dialog.showModal();
		update();
	}
	query.focus({ preventScroll: true });
	query.select();
}

trigger.disabled = false;
trigger.addEventListener("click", openSearch);
element("close-search").addEventListener("click", () => dialog.close());
dialog.addEventListener("click", (event) => {
	if (event.target === dialog) dialog.close();
});
dialog.addEventListener("close", () => {
	clearTimeout(timer);
	revision++;
});
query.addEventListener("input", (event) => {
	if (!(event instanceof InputEvent && event.isComposing)) update(120);
});
query.addEventListener("compositionend", () => update(120));
tags.addEventListener("change", () => update());

document.addEventListener("keydown", (event) => {
	if (event.defaultPrevented || event.isComposing || event.altKey) return;
	const command = event.metaKey || event.ctrlKey;
	const shortcut = command ? event.key.toLowerCase() === "k" : event.key === "/";
	if (!shortcut || event.shiftKey) return;
	const target = event.target;
	if (
		target instanceof HTMLElement &&
		(target.isContentEditable || target.closest("input, textarea, select"))
	) {
		return;
	}
	if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') && !dialog.open) return;
	event.preventDefault();
	openSearch();
});

dialog.addEventListener("keydown", (event) => {
	if (event.isComposing) return;
	if (event.key === "Escape") {
		event.preventDefault();
		dialog.close();
		return;
	}
	const target = event.target;
	if (!(target instanceof HTMLInputElement || target instanceof HTMLAnchorElement)) return;
	if (event.key === "Enter" && target === query) {
		event.preventDefault();
		list.querySelector("a")?.click();
		return;
	}
	if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
	const links = Array.from(list.querySelectorAll("a"));
	if (!links.length) return;
	event.preventDefault();
	const choices = [query, ...links];
	const next = choices.indexOf(target) + (event.key === "ArrowDown" ? 1 : -1);
	choices.at(next % choices.length)?.focus();
});
