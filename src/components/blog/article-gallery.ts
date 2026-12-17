import PhotoSwipe from "photoswipe";

function icon(shapes: string) {
	return `<svg class="gallery-icon" aria-hidden="true" viewBox="0 0 20 20">${shapes}</svg>`;
}

export function getSlide(image: HTMLImageElement, isTrigger: boolean) {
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

export function openGallery(images: HTMLImageElement[], index: number) {
	const slides = images.map((image, i) => getSlide(image, i === index));
	const gallery = new PhotoSwipe({
		dataSource: slides,
		index,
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
