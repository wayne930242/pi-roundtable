import type { CatalogContext } from "./types.ts";

/** A size in B, KiB, or MiB. */
function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
	return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/** Notices, thread lines, and titles a conversation posts on its own. */
export function conversationEn(ctx: CatalogContext) {
	return {
		failureNotice:
			"Sorry, this reply did not go through. Please try again later.",
		stoppedNotice: "-# Stopped.",
		approvalPublicationUnknown:
			"I couldn't verify which approval requests were published. Check their current status before repeating any action.",
		restartingNotice: `-# ${ctx.assistant} is restarting and takes no new messages right now; please send this again in a few minutes.`,
		restartingAnswerLater: `-# ${ctx.assistant} is restarting; it will answer this once it is back, so there is no need to send it again.`,
		roundLimitNotice:
			"-# This round already has 8 replies, so it stops here; call us again if you need more.",
		roundStoppedNotice:
			"-# The round was stopped, so the members still waiting did not speak.",
		restartNotice: `-# ${ctx.assistant} restarted before this job finished, so nothing more will be reported here.`,
		threadStarted: (name: string, thread: string | undefined) =>
			thread ? `🧵 Started: ${name} → ${thread}` : `🧵 Started: ${name}`,
		delegationTask: (task: string) => `📋 Task:\n${task}`,
		delegationDone: (report: string) => `✅ Done\n\n${report}`,
		delegationFailed: (error: string) => `❌ Failed: ${error}`,
		messageDelivered: (displayName: string, text: string) =>
			`📨 To **${displayName}**:\n${text}`,
		intercomSent: (displayName: string) => `→ To **${displayName}**`,
		intercomAnswered: (displayName: string) => `← From **${displayName}**`,
		intercomFailed: (displayName: string) =>
			`⚠️ No answer from **${displayName}**`,
		intercomLine: (heading: string, summary: string) =>
			summary ? `${heading}: ${summary}` : heading,
		intercomExpand: "Show all",
		intercomGone:
			"The full text of this message is no longer kept; it is still in the agents' conversations.",
		thinkingAuto: "auto",
		confirmTitle: (asker: string) => `${asker} wants to run this action`,
		holdGeneric: (tool: string) => `run ${tool}`,
		askTitle: (asker: string) => `${asker} has a question for you`,
		cardFile: (path: string, bytes: number | undefined) =>
			bytes === undefined
				? `File \`${path}\` (not found now)`
				: `File \`${path}\` (${formatBytes(bytes)})`,
		cardHiddenKeys: (keys: readonly string[]) =>
			`… not shown: ${keys.join(", ")}`,
	};
}

export function conversationZhTW(
	ctx: CatalogContext,
): ReturnType<typeof conversationEn> {
	return {
		failureNotice: "抱歉，這次沒能完成回覆，請稍後再試一次。",
		stoppedNotice: "-# 已停止。",
		approvalPublicationUnknown:
			"無法確認哪些核准要求已送出。請先查看目前的核准狀態，不要重送。",
		restartingNotice: `-# ${ctx.assistant} 正在重新啟動，暫時不接新訊息；請過幾分鐘再傳一次。`,
		restartingAnswerLater: `-# ${ctx.assistant} 正在重新啟動，回來後會回覆這則訊息，不用再傳一次。`,
		roundLimitNotice:
			"-# 這一輪已經有 8 則回覆，先停在這裡；需要的話請再叫我們。",
		roundStoppedNotice: "-# 本輪已停止，還沒輪到的成員不再發言。",
		restartNotice: `-# ${ctx.assistant} 在這項工作結束前重新啟動了，這裡不會再有回報。`,
		threadStarted: (name: string, thread: string | undefined) =>
			thread ? `🧵 開始：${name} → ${thread}` : `🧵 開始：${name}`,
		delegationTask: (task: string) => `📋 任務：\n${task}`,
		delegationDone: (report: string) => `✅ 完成\n\n${report}`,
		delegationFailed: (error: string) => `❌ 失敗：${error}`,
		messageDelivered: (displayName: string, text: string) =>
			`📨 給 **${displayName}**：\n${text}`,
		intercomSent: (displayName: string) => `→ 給 **${displayName}**`,
		intercomAnswered: (displayName: string) => `← 來自 **${displayName}**`,
		intercomFailed: (displayName: string) => `⚠️ **${displayName}** 沒有回覆`,
		intercomLine: (heading: string, summary: string) =>
			summary ? `${heading}：${summary}` : heading,
		intercomExpand: "展開全文",
		intercomGone: "這則對講的全文已經不在了；夥伴們的對話裡還找得到。",
		thinkingAuto: "自動",
		confirmTitle: (asker: string) => `${asker} 要執行這個動作`,
		holdGeneric: (tool: string) => `執行 ${tool}`,
		askTitle: (asker: string) => `${asker} 想問你`,
		cardFile: (path: string, bytes: number | undefined) =>
			bytes === undefined
				? `檔案 \`${path}\`（目前找不到）`
				: `檔案 \`${path}\`（${formatBytes(bytes)}）`,
		cardHiddenKeys: (keys: readonly string[]) => `… 未顯示：${keys.join("、")}`,
	};
}
