import { siteConfig } from "@/site-config";

const { locale, options } = siteConfig.date;
const full = new Intl.DateTimeFormat(locale, options);
const month = new Intl.DateTimeFormat(locale, { ...options, day: undefined });
const rail = new Intl.DateTimeFormat(locale, { ...options, month: "2-digit", day: "2-digit" });

export function getFormattedDate(date: string | number | Date, overrides?: Intl.DateTimeFormatOptions) {
	return new Intl.DateTimeFormat(locale, { ...options, ...overrides }).format(new Date(date));
}

export const formatRailDate = (date: Date) => rail.format(date).replaceAll("/", ".");
export const formatStampDate = (date: Date) => month.format(date);
export const formatEyebrowDate = formatStampDate;
export const formatBylineDate = (date: Date) => full.format(date);
