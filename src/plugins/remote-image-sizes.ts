// Intrinsic pixel sizes read from the original files. Keep builds offline and
// preserve the public URLs. Update the entry if a file is replaced in place.
const prefix = "https://img.spcookie.top/posts/";
const sizes = new Map<string, [number, number]>([
	["cas/cas-app1-2-2024-07-29.jpg", [1302, 1041]],
	["cas/cas-app1-2024-07-29.jpg", [2412, 1491]],
	["cas/cas-app2-2024-07-29.jpg", [1941, 1491]],
	["compress-test/20240906100257-2024-09-06.png", [1912, 964]],
	["k8s-note/5jm9TXu1wIilRNO.png", [1513, 1376]],
	["k8s-note/5tUDCNp9RdhvXWq.png", [1231, 1376]],
	["k8s-note/B81KgE6mXuos3d7.png", [1094, 625]],
	["k8s-note/D56qn2bWfrakM7V.png", [1231, 1376]],
	["k8s-note/DIfNc16uazjAohs.png", [1488, 1204]],
	["k8s-note/EYwgptMb1vfaWJy.png", [1513, 1376]],
	["k8s-note/Hn3KRQACqDkYsrw.png", [2088, 866]],
	["k8s-note/lvXqATbmWJDzo9d.png", [1488, 1204]],
	["k8s-note/yZ6Fh5rY3KUGXLk.png", [1575, 1350]],
	["linux-manual/20240801112700-2024-08-01.png", [1600, 614]],
	["linux-manual/20240801144130-2024-08-01.png", [1024, 340]],
	["linux-manual/20240801144201-2024-08-01.png", [600, 400]],
	["oauth-2-0/9JGLkhWpdvo6imK.png", [799, 406]],
	["oauth-2-0/F6ojnwReJcArsMP.png", [764, 529]],
	["oauth-2-0/LJrDQkmgpfSXEnU.png", [766, 411]],
	["oauth-2-0/QOud5phCxromjKn.png", [802, 183]],
	["oauth-2-0/eT8kI3WZmosBgiY.png", [671, 573]],
]);

export function remoteImageSize(src: string) {
	return src.startsWith(prefix) ? sizes.get(src.slice(prefix.length)) : undefined;
}
