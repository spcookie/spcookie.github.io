import type { SiteConfig } from "@/types";
import type { AstroExpressiveCodeOptions } from "astro-expressive-code";

// Evaluated on the build server. Development and preview deployments do not report visits.
export const productionStats = process.env.VERCEL_ENV === "production";

export const siteConfig: SiteConfig = {
	author: "咸小鱼",
	title: "咸小鱼的猫会发光",
	description: "把今天的「原来如此」，写给明天的「怎么来着」",
	lang: "zh-CN",
	ogLocale: "zh_CN",
	date: {
		locale: "zh-CN",
		options: { year: "numeric", month: "long", day: "numeric", timeZone: "Asia/Shanghai" },
	},
	sortPostsByUpdatedDate: false,
	profile: { name: "咸小鱼", github: "https://github.com/spcookie" },
};

export const menuLinks = [
	{ path: "/", title: "首页" },
	{ path: "/posts/", title: "文章" },
	{ path: "/series/", title: "专栏" },
	{ path: "/showcase/", title: "项目" },
	{ path: "/about/", title: "关于" },
];

export const expressiveCodeOptions: AstroExpressiveCodeOptions = {
	styleOverrides: {
		borderRadius: "4px",
		codeBackground: ({ theme }) => (theme.type === "light" ? "#f0e9d6" : "#1a1715"),
		codeFontFamily: "var(--font-mono)",
		codeFontSize: "0.875rem",
		codeLineHeight: "1.7142857rem",
		codePaddingInline: "1rem",
		frames: {
			editorActiveTabBackground: ({ theme }) => (theme.type === "light" ? "#f0e9d6" : "#1a1715"),
			editorTabBarBackground: ({ theme }) => (theme.type === "light" ? "#ebe3cd" : "#15120e"),
			frameBoxShadowCssValue: "none",
			terminalBackground: ({ theme }) => (theme.type === "light" ? "#f0e9d6" : "#1a1715"),
			terminalTitlebarBackground: ({ theme }) => (theme.type === "light" ? "#ebe3cd" : "#15120e"),
		},
		uiLineHeight: "inherit",
	},
	themeCssSelector(theme, { styleVariants }) {
		if (styleVariants.length >= 2) {
			const baseTheme = styleVariants[0]?.theme;
			const altTheme = styleVariants.find((v) => v.theme.type !== baseTheme?.type)?.theme;
			if (theme === baseTheme || theme === altTheme) return `[data-theme='${theme.type}']`;
		}
		return `[data-theme="${theme.name}"]`;
	},
	themes: ["min-dark", "min-light"],
	useThemedScrollbars: false,
};
