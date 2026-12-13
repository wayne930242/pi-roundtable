import type { CatalogContext } from "./types.ts";

function activity<T extends string>(
	labels: Record<T, string> & { working: string },
) {
	return (action: T) => labels[action] ?? labels.working;
}

/** The owner's root command, the stop button, and the failure line of an interaction. */
export function ownerEn(ctx: CatalogContext) {
	return {
		ownerRootDescription: `${ctx.assistant} control panel (owner only)`,
		ownerFailedTitle: "Could not complete",
		ownerErrorTitle: "Something went wrong",
		ownerErrorBody:
			"That did not finish; try again later. The details are in the log.",
		ownerRefusalTitle: "Owner only",
		ownerRefusalBody: `\`/${ctx.root}\` is the control panel of ${ctx.assistant}'s owner.`,
		surfaceActionFailed: "Sorry, that action did not work.",
		stopStatus: activity({
			working: "Working",
			search: "Searching the web",
			reading: "Reading web pages",
			image: "Generating an image",
			media: "Looking for media",
			attachment: "Reading an attachment",
			processing: "Processing",
			subtask: "Running a subtask",
			reply: "Preparing a reply",
		}),
		stopNote: (action: string, seconds: number, count: number) =>
			`-# ${action} · ${seconds}s elapsed · ${count} completed`,
		stopLabel: "Stop",
		stopDone: "Stopped.",
		stopIdle: "Nothing is running right now.",
		stopOwnerOnly: "You can’t stop this turn.",
		panelPage: (title: string, page: number, pages: number) =>
			`${title} (${page}/${pages})`,
	};
}

export function ownerZhTW(ctx: CatalogContext): ReturnType<typeof ownerEn> {
	return {
		ownerRootDescription: `${ctx.assistant} 控制台（只有擁有者能用）`,
		ownerFailedTitle: "無法完成",
		ownerErrorTitle: "出了點問題",
		ownerErrorBody: "這次沒能完成，請稍後再試；細節已經記在 log 裡。",
		ownerRefusalTitle: "只有擁有者能用",
		ownerRefusalBody: `\`/${ctx.root}\` 是 ${ctx.assistant} 擁有者的控制台。`,
		surfaceActionFailed: "抱歉，這個操作沒有成功。",
		stopStatus: activity({
			working: "工作中",
			search: "正在搜尋網路",
			reading: "正在閱讀網頁",
			image: "正在產生圖片",
			media: "正在尋找影音",
			attachment: "正在讀取附件",
			processing: "處理中",
			subtask: "正在執行子任務",
			reply: "正在準備回覆",
		}),
		stopNote: (action, seconds, count) =>
			`-# ${action} · 已過 ${seconds} 秒 · 已完成 ${count} 項`,
		stopLabel: "停止",
		stopDone: "已停止。",
		stopIdle: "現在沒有進行中的工作。",
		stopOwnerOnly: "你沒有權限停止這次工作。",
		panelPage: (title: string, page: number, pages: number) =>
			`${title}（${page}/${pages}）`,
	};
}
