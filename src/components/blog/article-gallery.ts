import PhotoSwipe from "photoswipe";

function icon(shapes: string) {
	return `<svg class="gallery-icon" aria-hidden="true" viewBox="0 0 20 20">${shapes}</svg>`;
}

export type GalleryMedia = HTMLImageElement | HTMLElement;

function parseViewBox(svg: SVGSVGElement) {
	const base = svg.viewBox?.baseVal;
	if (base && base.width > 0 && base.height > 0) {
		return { x: base.x, y: base.y, width: base.width, height: base.height };
	}
	const parts = (svg.getAttribute?.("viewBox") ?? "")
		.trim()
		.split(/[\s,]+/)
		.map(Number);
	if (parts.length === 4 && parts[2] > 0 && parts[3] > 0 && parts.every(Number.isFinite)) {
		return { x: parts[0], y: parts[1], width: parts[2], height: parts[3] };
	}
	const rect = svg.getBoundingClientRect?.();
	return { x: 0, y: 0, width: rect?.width || 640, height: rect?.height || 360 };
}

function getMermaidSlide(container: HTMLElement, isTrigger: boolean) {
	const svg = container.querySelector?.("svg") as SVGSVGElement | null;
	if (!svg) {
		return {
			src: "",
			alt: "",
			width: 0,
			height: 0,
			element: undefined,
			msrc: undefined,
			caption: "",
		};
	}
	const vb = parseViewBox(svg);
	const pad = 24;
	const x = vb.x - pad;
	const y = vb.y - pad;
	const width = Math.round(vb.width + pad * 2);
	const height = Math.round(vb.height + pad * 2);
	const dark = typeof document !== "undefined" && document.documentElement.dataset.theme === "dark";
	const fill = dark ? "#1a1715" : "#fbf6ec";

	let xml: string;
	if (
		typeof XMLSerializer !== "undefined" &&
		typeof document !== "undefined" &&
		typeof svg.cloneNode === "function"
	) {
		const clone = svg.cloneNode(true) as SVGSVGElement;
		clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
		clone.setAttribute("viewBox", `${x} ${y} ${width} ${height}`);
		clone.setAttribute("width", String(width));
		clone.setAttribute("height", String(height));
		clone.removeAttribute("style");
		for (const fo of clone.querySelectorAll("foreignObject")) {
			fo.setAttribute("overflow", "visible");
		}
		const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
		bg.setAttribute("x", String(x));
		bg.setAttribute("y", String(y));
		bg.setAttribute("width", String(width));
		bg.setAttribute("height", String(height));
		bg.setAttribute("rx", "10");
		bg.setAttribute("fill", fill);
		clone.prepend(bg);
		xml = new XMLSerializer().serializeToString(clone);
	} else {
		const body = svg.innerHTML ?? "";
		xml = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${y} ${width} ${height}" width="${width}" height="${height}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="10" fill="${fill}"/>${body}</svg>`;
	}

	const src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;
	const scale = 4;
	const clipped = container.clientWidth > 0 && container.scrollWidth > container.clientWidth + 2;
	const caption =
		container.closest?.("figure")?.querySelector?.("figcaption")?.textContent?.trim() ||
		svg.querySelector?.("title")?.textContent?.trim() ||
		"";

	return {
		src,
		alt: caption || "流程图",
		width: width * scale,
		height: height * scale,
		element: isTrigger && !clipped ? container : undefined,
		msrc: src,
		caption,
	};
}

export function getSlide(media: GalleryMedia, isTrigger: boolean) {
	if (!("src" in media)) return getMermaidSlide(media, isTrigger);
	const image = media;
	const src = image.currentSrc || image.src;
	const width = image.naturalWidth || Number(image.getAttribute("width"));
	const height = image.naturalHeight || Number(image.getAttribute("height"));
	// PhotoSwipe caps "fit" at 1:1. Give vector diagrams room to fill larger screens.
	const scale = /\.svg(?:[?#]|$)|[?&]f=svg(?:&|$)/i.test(src) ? 4 : 1;
	return {
		src,
		alt: image.alt,
		width: width * scale,
		height: height * scale,
		// Other steps may be hidden in tabs, so only animate to the original thumbnail.
		element: isTrigger && width && height ? image : undefined,
		msrc: image.currentSrc,
		caption: image.closest("figure")?.querySelector("figcaption")?.textContent?.trim() || image.alt,
	};
}

export function openGallery(items: GalleryMedia[], index: number) {
	const slides = items.map((item, i) => getSlide(item, i === index));
	const gallery = new PhotoSwipe({
		dataSource: slides,
		index,
		thumbSelector: "img, svg",
		bgOpacity: 0.92,
		wheelToZoom: true,
		secondaryZoomLevel: ({ fit }) => fit * 2,
		preload: [1, 1],
		paddingFn: ({ x }) => {
			const side = x >= 900 ? 76 : 0;
			return { top: 60, bottom: x < 640 ? 144 : 88, left: side, right: side };
		},
		closeTitle: "关闭",
		closeSVG: icon('<path d="M4 4l12 12M16 4 4 16"/>'),
		zoomTitle: "放大",
		zoomSVG: icon(`
			<circle cx="8.5" cy="8.5" r="6.25"/>
			<path d="M13 13l4.5 4.5M6 8.5h5"/>
			<path class="pswp__zoom-icn-bar-v" d="M8.5 6v5"/>
		`),
		arrowPrevTitle: "上一张",
		arrowPrevSVG: icon('<path d="M12.75 4.5 7.25 10l5.5 5.5"/>'),
		arrowNextTitle: "下一张",
		arrowNextSVG: icon('<path d="M7.25 4.5 12.75 10l-5.5 5.5"/>'),
		errorMsg: "图片加载失败",
	});

	gallery.on("afterInit", () => {
		const zoom = gallery.element?.querySelector<HTMLButtonElement>(".pswp__button--zoom");
		if (!zoom) return;
		gallery.on("zoomPanUpdate", () => {
			const title = gallery.element?.classList.contains("pswp--zoomed-in") ? "缩小" : "放大";
			if (zoom.title === title) return;
			zoom.title = title;
			zoom.setAttribute("aria-label", title);
		});
	});

	// Lazy external images may have only a display width. Read their actual
	// dimensions when PhotoSwipe loads the slide, without fetching the whole post.
	gallery.on("loadComplete", ({ slide, content, isError }) => {
		const img = content.element;
		if (isError || (content.width && content.height) || !(img instanceof HTMLImageElement)) return;
		slide.width = content.width = content.data.width = img.naturalWidth;
		slide.height = content.height = content.data.height = img.naturalHeight;
		slide.resize();
	});

	gallery.on("uiRegister", () => {
		gallery.element?.setAttribute("aria-label", "查看大图");
		gallery.element?.setAttribute("aria-modal", "true");
		gallery.ui?.registerElement({
			name: "caption",
			appendTo: "root",
			onInit(element) {
				element.setAttribute("aria-live", "polite");
				gallery.on("change", () => {
					element.textContent = slides[gallery.currIndex].caption;
				});
			},
		});
	});
	gallery.init();
}
