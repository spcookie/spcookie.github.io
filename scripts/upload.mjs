import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parse } from "node:path";
import { parseArgs } from "node:util";
import { put } from "@vercel/blob";
import sharp from "sharp";

const storeKey = "ycz6l0OqBpFw6mab";
const origin = "https://img.spcookie.top";
const usage = 'pnpm upload <文章标识> <图片路径> [--alt "图片说明"] [--dry-run]';

async function uploadToBlog(pathname, bytes, options) {
	if (existsSync(".env.local")) process.loadEnvFile(".env.local");
	// A read-write token targets its own store even when we supply storeId.
	const token = process.env.BLOB_READ_WRITE_TOKEN?.trim().toLowerCase();
	if (token && !token.startsWith(`vercel_blob_rw_${storeKey.toLowerCase()}_`)) {
		throw new Error("BLOB_READ_WRITE_TOKEN 与 spcookie-blog-images 不匹配，请检查本地配置。");
	}
	return put(pathname, bytes, options);
}

export async function uploadImage(args, upload = uploadToBlog) {
	const { positionals, values } = parseArgs({
		args,
		allowPositionals: true,
		options: { alt: { type: "string" }, "dry-run": { type: "boolean" } },
	});
	if (positionals.length !== 2) throw new Error(usage);
	const [slug, file] = positionals;
	if (!/^[\p{L}\p{N}]+(?:[-_][\p{L}\p{N}]+)*$/u.test(slug)) {
		throw new Error("请填写文章标识，例如 cas 或 k8s-note。");
	}
	const { name, ext } = parse(file);
	const stem = name.normalize("NFC").replace(/[^\p{L}\p{N}._-]+/gu, "-");
	if (!/[\p{L}\p{N}]/u.test(stem)) throw new Error("请使用包含文字或数字的图片文件名。");
	const bytes = await readFile(file);
	const { format, compression } = await sharp(bytes).metadata();
	const type = format === "heif" && compression === "av1" ? "avif" : format;
	const extension = ext.slice(1).toLowerCase();
	if (
		!["png", "jpeg", "webp", "gif", "avif", "svg"].includes(type) ||
		(extension === "jpg" ? "jpeg" : extension) !== type
	) {
		throw new Error("请确认文件格式和扩展名一致，支持 PNG、JPEG、WebP、GIF、AVIF 和 SVG。");
	}

	const pathname = `posts/${slug}/${stem}.${extension}`;
	if (!values["dry-run"]) {
		await upload(pathname, bytes, {
			storeId: `store_${storeKey}`,
			access: "public",
			addRandomSuffix: false,
			allowOverwrite: false,
			contentType: type === "svg" ? "image/svg+xml" : `image/${type}`,
		});
	}
	const alt = (values.alt ?? name).replace(/[\r\n]+/g, " ").replace(/[\\[\]]/g, "\\$&");
	return {
		markdown: `![${alt}](${new URL(pathname, origin).href})`,
		dryRun: Boolean(values["dry-run"]),
	};
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	if (args.includes("--help")) {
		console.log(usage);
	} else {
		try {
			const { markdown, dryRun } = await uploadImage(args);
			console.log(markdown);
			if (!dryRun && process.platform === "darwin") {
				const result = spawnSync("pbcopy", { input: markdown });
				console.error(
					result.status === 0 ? "已复制到剪贴板。" : "剪贴板不可用，请复制上方 Markdown。",
				);
			}
		} catch (error) {
			if (/No blob credentials|access denied|forbidden/i.test(error.message)) {
				console.error(
					"请先登录 Vercel 并关联 spcookie-blog，或在 .env.local 设置 BLOB_READ_WRITE_TOKEN。",
				);
			} else if (/already exists/i.test(error.message)) {
				console.error("该位置已有图片，未覆盖。请更换文件名后重试。");
			} else {
				console.error(error.message);
			}
			process.exitCode = 1;
		}
	}
}
