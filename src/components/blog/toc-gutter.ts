import type { MarkdownHeading } from "astro";

// A single chapter can be a wrapper for the whole article. Keep its sections reachable.
export function getChapters(entries: MarkdownHeading[]) {
	const depth = Math.min(...entries.map((entry) => entry.depth));
	const roots = entries.filter((entry) => entry.depth === depth);
	return roots.length === 1 ? entries.filter((entry) => entry.depth <= depth + 1) : roots;
}

function excerpt(heading: HTMLElement) {
	for (let el = heading.nextElementSibling; el; el = el.nextElementSibling) {
		if (el.matches("h1,h2,h3,h4")) return (el as HTMLElement).dataset.headingLabel ?? "";
		if (el.matches("pre,[hidden],.expressive-code")) continue;
		const body = el.matches("p") ? el : el.querySelector("p,li,figcaption");
		const text = body?.textContent?.trim().replace(/\s+/g, " ");
		if (text) return text.slice(0, 180);
	}
	return "";
}

export function initGutter(toc: HTMLDetailsElement, nav: HTMLElement, desktop: MediaQueryList) {
	const rail = document.querySelector<HTMLElement>(".post-gutter");
	if (!rail) return;
	const marks = [...rail.querySelectorAll<HTMLAnchorElement>(".mark")];
	const preview = rail.querySelector<HTMLElement>(".preview");
	const target = preview?.querySelector<HTMLAnchorElement>(".peek-target");
	const title = preview?.querySelector<HTMLElement>(".peek-title");
	const description = preview?.querySelector<HTMLElement>(".peek-desc");
	const index = preview?.querySelector<HTMLButtonElement>(".peek-index");
	const summary = toc.querySelector("summary");
	if (!marks.length || !preview || !target || !title || !description || !index || !summary) return;

	// Tocbot emits raw heading IDs. Pair each link with its enclosing chapter once,
	// so scrolling through subsections needs no second scroll listener or layout reads.
	const chapters = new Map(marks.map((mark) => [decodeURIComponent(mark.hash.slice(1)), mark]));
	const owners = new Map<HTMLAnchorElement, HTMLAnchorElement>();
	let chapter = marks[0];
	for (const link of nav.querySelectorAll<HTMLAnchorElement>("a.toc-link")) {
		chapter = chapters.get(link.getAttribute("href")?.slice(1) ?? "") ?? chapter;
		owners.set(link, chapter);
	}
	let current = marks[0];
	let showing = -1;
	let keyboardPreview = false;
	let closeTimer: number | undefined;
	let touched: HTMLAnchorElement | undefined;

	const sync = (active?: HTMLAnchorElement | null) => {
		const next = (active && owners.get(active)) || marks[0];
		if (next === current && next.hasAttribute("aria-current")) return;
		current.removeAttribute("aria-current");
		current = next;
		current.setAttribute("aria-current", "location");
		if (!rail.contains(document.activeElement)) tabStop(current);
	};

	function tabStop(focus: HTMLAnchorElement) {
		for (const mark of marks) mark.tabIndex = mark === focus ? 0 : -1;
	}

	const hide = () => {
		clearTimeout(closeTimer);
		showing = -1;
		touched = undefined;
		preview.inert = true;
		rail.classList.remove("previewing");
	};

	const show = (i: number, fromKeyboard = false) => {
		clearTimeout(closeTimer);
		keyboardPreview = fromKeyboard;
		if (showing === i) return;
		showing = i;
		const mark = marks[i];
		const heading = document.getElementById(decodeURIComponent(mark.hash.slice(1)));
		target.href = mark.href;
		title.textContent = mark.textContent;
		description.textContent = heading ? excerpt(heading) : "";
		rail.style.setProperty("--index", String(i));
		for (const [j, other] of marks.entries()) {
			const d = Math.min(4, Math.abs(j - i));
			other.style.setProperty("--bar", `${[27, 20, 14, 10, 6][d]}px`);
			other.style.setProperty("--alpha", String([0.96, 0.46, 0.34, 0.26, 0.23][d]));
		}
		preview.inert = false;
		rail.classList.add("previewing");
	};

	for (const [i, mark] of marks.entries()) {
		// Keep the preview steady while the pointer crosses the gap to its list button.
		const point = (event: PointerEvent) => {
			if (event.pointerType === "touch" || preview.contains(document.activeElement)) return;
			if (showing < 0 || event.offsetX >= 20) show(i);
		};
		mark.addEventListener("pointerenter", point);
		mark.addEventListener("pointermove", point);
		mark.addEventListener("focus", () => {
			if (mark.matches(":focus-visible")) show(i, true);
		});
		mark.addEventListener("click", (event) => {
			if (event.pointerType === "touch" && touched !== mark) {
				event.preventDefault();
				show(i);
				touched = mark;
				return;
			}
			hide();
		});
		mark.addEventListener("keydown", (event) => {
			const keys: Record<string, number> = {
				ArrowUp: i - 1,
				ArrowDown: i + 1,
				Home: 0,
				End: marks.length - 1,
			};
			if (!(event.key in keys)) return;
			event.preventDefault();
			const next = Math.max(0, Math.min(marks.length - 1, keys[event.key]));
			tabStop(marks[next]);
			marks[next].focus({ preventScroll: true });
			show(next, true);
		});
	}

	target.addEventListener("click", hide);
	rail.addEventListener("pointerenter", () => clearTimeout(closeTimer));
	rail.addEventListener("pointerleave", (event) => {
		if (
			event.pointerType !== "touch" &&
			!keyboardPreview &&
			!preview.contains(document.activeElement)
		) {
			closeTimer = window.setTimeout(hide, 85);
		}
	});
	rail.addEventListener("focusout", (event) => {
		if (event.relatedTarget instanceof Node && rail.contains(event.relatedTarget)) return;
		hide();
		tabStop(current);
	});

	index.addEventListener("click", () => {
		hide();
		rail.hidden = true;
		toc.open = true;
		const active = nav.querySelector<HTMLElement>(".is-active-link");
		(active ?? summary).focus({ preventScroll: true });
		if (active) {
			nav.scrollTop +=
				active.getBoundingClientRect().top -
				nav.getBoundingClientRect().top -
				nav.clientHeight * 0.35;
		}
	});

	const closeOutline = () => {
		toc.open = false;
		rail.hidden = false;
		current.focus({ preventScroll: true });
		hide();
	};

	summary.addEventListener("click", (event) => {
		if (!desktop.matches || !toc.open) return;
		event.preventDefault();
		closeOutline();
	});
	document.addEventListener(
		"keydown",
		(event) => {
			if (event.key !== "Escape" || !desktop.matches || document.querySelector("dialog[open]"))
				return;
			if (toc.open) closeOutline();
			else if (showing >= 0) {
				if (preview.contains(document.activeElement)) current.focus({ preventScroll: true });
				hide();
			}
		},
		true,
	);
	document.addEventListener("pointerdown", (event) => {
		if (!desktop.matches || !(event.target instanceof Node)) return;
		if (!rail.contains(event.target)) hide();
		if (toc.open && !toc.contains(event.target)) {
			toc.open = false;
			rail.hidden = false;
		}
	});
	desktop.addEventListener("change", () => {
		hide();
		toc.open = false;
		rail.hidden = !desktop.matches;
	});
	toc.dataset.gutter = "";
	rail.hidden = !desktop.matches;
	return sync;
}
