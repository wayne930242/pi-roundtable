import type { CatalogContext } from "./types.ts";

const WEEKDAYS_ZH: Record<string, string> = {
	sun: "日",
	mon: "一",
	tue: "二",
	wed: "三",
	thu: "四",
	fri: "五",
	sat: "六",
};

const WEEKDAYS_EN: Record<string, string> = {
	sun: "Sun",
	mon: "Mon",
	tue: "Tue",
	wed: "Wed",
	thu: "Thu",
	fri: "Fri",
	sat: "Sat",
};

/** The schedule panel, the schedule slash commands, and how a recurrence reads. */
export function schedulesEn(ctx: CatalogContext) {
	return {
		scheduleWeekday: (day: string) => WEEKDAYS_EN[day] ?? day,
		scheduleOnce: (date: string, time: string) => `Once on ${date} at ${time}`,
		scheduleDaily: (time: string) => `Daily at ${time}`,
		scheduleEveryDays: (days: number, time: string, startDate: string) =>
			`Every ${days} days at ${time} (counting from ${startDate})`,
		scheduleWeekly: (days: readonly string[], time: string) =>
			`Weekly on ${days.join(", ")} at ${time}`,
		scheduleHead: (
			id: number,
			title: string,
			channel: string,
			target: string,
		) => `**#${id} ${title}** · ${channel} · ${target}`,
		scheduleModeOwner: ctx.assistant,
		scheduleModePoll: "Poll results",
		scheduleFooter: `Schedules are created and edited by the bot in conversation; here you can review and cancel them. \`/${ctx.root} schedule cancel\` cancels one.`,
		scheduleGroupDescription: "Schedules",
		scheduleListDescription: "List the schedules of every channel",
		scheduleCancelDescription: "Cancel a schedule",
		scheduleIdDescription: "The schedule to cancel",
		scheduleLastRun: (unix: number, status: string) =>
			`; last run <t:${unix}:R> (${status})`,
		scheduleNextRun: (recurrence: string, unix: number) =>
			`${recurrence}; next run <t:${unix}:f>`,
		schedulePaused: (recurrence: string) => `${recurrence}; paused`,
		scheduleSetBy: (name: string, lastRun: string) =>
			`Set by ${name}${lastRun}`,
		schedulePrecheck: (name: string) => `Checked first by precheck ${name}`,
		schedulePrecheckScript: (chars: number) =>
			`Checked first by its own precheck script (${chars} characters)`,
		schedulePrecheckNote: (id: number, title: string, note: string) =>
			`-# Schedule #${id} ${title}, skipped by its precheck: ${note.replace(/\n+/g, "\n-# ")}`,
		precheckScriptHeld: (
			schedule: { title?: string; id?: number },
			held: readonly string[],
		) =>
			`save schedule ${schedule.title ? `"${schedule.title}" ` : schedule.id === undefined ? "" : `#${schedule.id} `}with a precheck script that, each time it runs, may: ${held.join("; ")}`,
		precheckStanding: (
			when: string,
			destination: string,
			creator: string,
			tier: string,
		) =>
			`Save this precheck for ${destination}. ${when}. It runs for ${creator} at most as ${tier}. Each scheduled run can use the listed tools without asking again.`,
		/** Where a task's schedule runs; without the task, for a reader who may not know it. */
		scheduleTask: (task?: { title: string; knight: string }) =>
			task
				? `the task "${task.title}" (${task.knight})`
				: "a task conversation",
		precheckScopeRefused: (id: number) =>
			`Schedule #${id} skipped this run because the precheck could not verify its approval. To expand its scope, save the script again for approval.`,
		precheckComputed:
			"computed at each run; a call that needs approval must match an approved fixed input",
		precheckLiteral: "literal",
		precheckScriptCopy: "Full precheck script",
		precheckRelative: (minutes: number) =>
			`Once, ${minutes} minutes after saving, rounded up to the minute`,
		precheckToolMayHold: (tool: string, rule: string) =>
			`call ${tool}, which the ${rule} rule may hold depending on its input`,
		scheduleChoice: (id: number, title: string, recurrence: string) =>
			`#${id} ${title} (${recurrence})`,
		scheduleTitle: "Schedules",
		scheduleNone: "No schedules right now.",
		schedulePickOne: "Pick a schedule from the list.",
		scheduleUnknown: (id: string) => `There is no schedule #${id}.`,
		scheduleCancelled: "Schedule cancelled",
	};
}

export function schedulesZhTW(
	ctx: CatalogContext,
): ReturnType<typeof schedulesEn> {
	return {
		scheduleWeekday: (day: string) => WEEKDAYS_ZH[day] ?? day,
		scheduleOnce: (date: string, time: string) => `單次 ${date} ${time}`,
		scheduleDaily: (time: string) => `每天 ${time}`,
		scheduleEveryDays: (days: number, time: string, startDate: string) =>
			`每 ${days} 天 ${time}（從 ${startDate} 起算）`,
		scheduleWeekly: (days: readonly string[], time: string) =>
			`每週${days.join("、")} ${time}`,
		scheduleHead: (
			id: number,
			title: string,
			channel: string,
			target: string,
		) => `**#${id} ${title}**　${channel}　${target}`,
		scheduleModeOwner: ctx.assistant,
		scheduleModePoll: "投票結果",
		scheduleFooter: `排程由 bot 在對話中建立與修改；這裡可以總覽與取消。\`/${ctx.root} schedule cancel\` 取消。`,
		scheduleGroupDescription: "排程",
		scheduleListDescription: "列出所有頻道的排程",
		scheduleCancelDescription: "取消一個排程",
		scheduleIdDescription: "要取消的排程",
		scheduleLastRun: (unix: number, status: string) =>
			`；上次 <t:${unix}:R>（${status}）`,
		scheduleNextRun: (recurrence: string, unix: number) =>
			`${recurrence}；下次 <t:${unix}:f>`,
		schedulePaused: (recurrence: string) => `${recurrence}；已暫停`,
		scheduleSetBy: (name: string, lastRun: string) =>
			`由 ${name} 設定${lastRun}`,
		schedulePrecheck: (name: string) => `先由預檢 ${name} 判斷`,
		schedulePrecheckScript: (chars: number) =>
			`先由自訂的預檢腳本判斷（${chars} 字元）`,
		schedulePrecheckNote: (id: number, title: string, note: string) =>
			`-# 排程 #${id} ${title} 經預檢略過：${note.replace(/\n+/g, "\n-# ")}`,
		precheckScriptHeld: (
			schedule: { title?: string; id?: number },
			held: readonly string[],
		) =>
			`儲存排程${schedule.title ? `「${schedule.title}」` : schedule.id === undefined ? "" : ` #${schedule.id} `}，它的預檢腳本每次執行都可能：${held.join("；")}`,
		precheckStanding: (
			when: string,
			destination: string,
			creator: string,
			tier: string,
		) =>
			`將預檢儲存到 ${destination}。${when}。排程以 ${creator} 的身分執行，權限最高為 ${tier}。每次預檢都能使用下列工具，不會再詢問。`,
		scheduleTask: (task?: { title: string; knight: string }) =>
			task ? `任務「${task.title}」（騎士 ${task.knight}）` : "任務對話",
		precheckScopeRefused: (id: number) =>
			`排程 #${id} 無法確認預檢操作是否在核准範圍內，已略過這次執行。如要擴大範圍，請重新儲存腳本並取得核准。`,
		precheckComputed:
			"每次執行時才計算，需要核准的操作必須符合已核准的固定輸入",
		precheckLiteral: "固定輸入",
		precheckScriptCopy: "完整預檢腳本",
		precheckRelative: (minutes: number) =>
			`單次，儲存後 ${minutes} 分鐘，向上取整到下一個整分`,
		precheckToolMayHold: (tool: string, rule: string) =>
			`呼叫 ${tool}（規則 ${rule} 會依輸入決定是否需要確認）`,
		scheduleChoice: (id: number, title: string, recurrence: string) =>
			`#${id} ${title}（${recurrence}）`,
		scheduleTitle: "排程",
		scheduleNone: "目前沒有排程。",
		schedulePickOne: "請從清單選一個排程。",
		scheduleUnknown: (id: string) => `沒有 #${id} 這個排程。`,
		scheduleCancelled: "排程已取消",
	};
}
