import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { ConfigView, ScheduleView } from "../src/api-types.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { ConfigContext } from "./lib/config.ts";
import { listPreview } from "./lib/list-preview.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { scheduleStatus } from "./lib/schedule-status.ts";

let page: TestPage;
beforeAll(async () => {
	page = await openPage();
	await loadBuiltInMessages("zh-TW");
});
afterAll(async () => {
	await loadBuiltInMessages(undefined);
	await page.unmount();
	await releaseDom();
});
const config: ConfigView = {
	title: "Work",
	timeZone: "UTC",
	panes: ["rooms", "schedules"],
	app: {
		surface: "app",
		protocol: "test",
		taskWorkspace: true,
		openCoordinator: true,
	},
};
const row: ScheduleView = {
	id: 3,
	room: "app:guide",
	channel: "app:guide",
	label: "Guide",
	title: "每日報告",
	prompt: "Read",
	recurrence: { kind: "every", everyDays: 1, time: "12:00" },
	nextRun: "2099-01-01T12:00:00Z",
	createdBy: "A",
	lastStatus: "ran",
};

test("page and entry controls pause and resume; legacy navigation has no new button", async () => {
	const { SchedulesPage } = await import("./pages/schedules.tsx");
	const { default: EntrySchedules } = await import(
		"./components/entry-schedules.tsx"
	);
	let paused = false;
	const writes: unknown[] = [];
	const mock = spyOn(globalThis, "fetch").mockImplementation((async (
		path,
		init,
	) => {
		if (init?.method === "PATCH") {
			const body = JSON.parse(String(init.body));
			writes.push([String(path), body]);
			paused = body.paused;
			return Response.json({ ok: true });
		}
		return Response.json({
			schedules: [paused ? { ...row, nextRun: null, paused } : row],
		});
	}) as typeof fetch);
	try {
		await page.render(
			<ConfigContext.Provider value={config}>
				<SchedulesPage />
			</ConfigContext.Provider>,
		);
		const query = (label: string) =>
			document.querySelector(`[aria-label="${label}「每日報告」"]`);
		expect(page.container.textContent).toContain("已完成");
		expect(page.container.textContent).toContain("下次");
		await page.click(query("暫停"));
		expect(page.container.textContent).toContain("已暫停");
		expect(page.container.textContent).not.toContain("下次");
		expect(query("恢復")).not.toBeNull();
		await page.render(
			<ConfigContext.Provider value={config}>
				<EntrySchedules room="app:guide" />
			</ConfigContext.Provider>,
		);
		expect(page.container.textContent).toContain("已暫停");
		await page.click(page.container.querySelector(".entry-schedules"));
		await page.click(query("恢復"));
		expect(page.container.textContent).toContain("下次");
		expect(writes).toEqual([
			[expect.stringContaining("schedules/3"), { paused: true }],
			[expect.stringContaining("schedules/3"), { paused: false }],
		]);
		await page.render(
			<ConfigContext.Provider
				value={{
					...config,
					app: {
						surface: "app",
						protocol: "test",
						...config.app,
						legacyNavigation: true,
					},
				}}
			>
				<SchedulesPage />
			</ConfigContext.Provider>,
		);
		expect(query("暫停")).toBeNull();
	} finally {
		mock.mockRestore();
		await page.render(null);
	}
});

for (const [status, text] of [
	["ran", "已完成"],
	["running", "執行中"],
	["skipped: unknown", "已略過"],
	["failed: error", "執行失敗"],
	["skipped by precheck", "預先檢查後略過"],
	["skipped by precheck (note)", "預先檢查後略過"],
	["skipped: missed while offline", "離線期間錯過，已略過"],
	["skipped: the host stopped before its run", "執行前服務已停止"],
	["skipped: the host stopped during its precheck", "預先檢查時服務已停止"],
	[
		"skipped: precheck approval scope not verified",
		"無法確認預先檢查的授權範圍，已略過",
	],
	[
		"skipped: the scheduled approval could not be verified",
		"無法確認排程授權，已略過",
	],
	["failed: schedule could not be dispatched", "無法開始執行"],
	["precheck failed (truncated", "預先檢查失敗，仍已要求執行。"],
	["unknown_code", "目前無法取得執行結果。"],
] as const)
	test(`localized ${status}`, () => expect(scheduleStatus(status)).toBe(text));
for (const [prefix, label] of [
	["woken by precheck; ", "預先檢查要求執行："],
	["precheck failed (error), woke; ", "預先檢查失敗，仍已要求執行："],
] as const)
	for (const [status, text] of [
		["ran", "已完成"],
		["skipped: reason", "已略過"],
		["failed: reason", "執行失敗"],
	] as const)
		test(`${prefix}${status}`, () =>
			expect(scheduleStatus(prefix + status)).toBe(label + text));

test("only the system placeholder is translated", async () => {
	const { workAuthor } = await import("./components/work-detail.tsx");
	expect(workAuthor({ kind: "system", author: "Knight" })).toBe("騎士");
	expect(workAuthor({ kind: "agent", author: "Knight" })).toBe("Knight");
	expect(workAuthor({ kind: "system", author: "Other" })).toBe("Other");
});
test("task, room and archive previews flatten markup, not stored content", async () => {
	const { conversationPreview } = await import("./lib/task-board-model.ts");
	const { previewOf } = await import("./pages/rooms.tsx");
	const source =
		"# **報告**\n| 日期 | 結果 |\n|---|:---:|\n| `今天` | [通過](https://example.org/a(b)) |";
	const message = { text: source };
	for (const preview of [
		conversationPreview(message.text),
		previewOf(message.text, 0),
		listPreview(message.text),
	])
		expect(preview).toBe("報告 日期 結果 今天 通過");
	expect(listPreview("|---|\n- [x] **done** `file_name` #12")).toBe(
		"done file_name #12",
	);
	expect(conversationPreview("secret", "Feed")).not.toContain("secret");
	expect(message.text).toBe(source);
});
