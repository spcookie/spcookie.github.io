export interface ShowcaseItem {
	name: string;
	href: string;
	stack: string;
	badge?: string;
	desc: string;
}

export const showcase: ShowcaseItem[] = [
	{
		name: "Erii",
		href: "https://github.com/spcookie/erii",
		stack: "Kotlin · Ktor",
		desc: "能记住聊天内容的 AI 群聊机器人。它会根据对话气氛主动接话，也能记下待办并按时提醒。",
	},
	{
		name: "Mock4K",
		href: "https://github.com/spcookie/mock4k",
		stack: "Kotlin · Java",
		desc: "为测试生成模拟数据。可以按语言和地区生成姓名、地址，也可以用模板或正则表达式定义自己的数据格式。",
	},
];
