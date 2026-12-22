import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import type { ConfigView, ScheduleView } from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { listPreview } from "../src/list-preview.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { scheduleStatus } from "./lib/schedule-status.ts";

function zh(key: string) {
	const value = ZH_TW[key];
	if (!value) throw new Error(`Missing translation: ${key}`);
	return value;
}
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
	title: "Daily",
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
		const query = (label: "Pause {title}" | "Resume {title}") =>
			document.querySelector(
				`[aria-label="${zh(label).replace("{title}", row.title)}"]`,
			);
		const next = zh("next {when}").replace("{when}", "");
		expect(page.container.textContent).toContain(zh("Completed"));
		expect(page.container.textContent).toContain(next);
		await page.click(query("Pause {title}"));
		expect(page.container.textContent).toContain(zh("Paused"));
		expect(page.container.textContent).not.toContain(next);
		expect(query("Resume {title}")).not.toBeNull();
		await page.render(
			<ConfigContext.Provider value={config}>
				<EntrySchedules room="app:guide" />
			</ConfigContext.Provider>,
		);
		expect(page.container.textContent).toContain(zh("Paused"));
		await page.click(page.container.querySelector(".entry-schedules"));
		await page.click(query("Resume {title}"));
		expect(page.container.textContent).toContain(next);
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
		expect(query("Pause {title}")).toBeNull();
	} finally {
		mock.mockRestore();
		await page.render(null);
	}
});

for (const [status, text] of [
	["ran", "Completed"],
	["running", "Running"],
	["skipped: unknown", "Skipped"],
	["failed: error", "Run failed"],
	["skipped by precheck", "Skipped after the precheck"],
	["skipped by precheck (note)", "Skipped after the precheck"],
	["skipped: missed while offline", "Skipped while offline"],
	["skipped: the host stopped before its run", "Stopped before the run"],
	[
		"skipped: the host stopped during its precheck",
		"Stopped during the precheck",
	],
	[
		"skipped: precheck approval scope not verified",
		"Skipped because precheck approval could not be verified",
	],
	[
		"skipped: the scheduled approval could not be verified",
		"Skipped because schedule approval could not be verified",
	],
	["failed: schedule could not be dispatched", "Could not start the run"],
	["precheck failed (truncated", "Precheck failed. Run requested."],
	["unknown_code", "The run result is unavailable."],
] as const)
	test(`localized ${status}`, () => {
		expect(scheduleStatus(status)).toBe(zh(text));
		expect(scheduleStatus(status)).not.toMatch(/[a-z]/i);
	});
for (const [prefix, label] of [
	["woken by precheck; ", "Precheck requested a run: {result}"],
	[
		"precheck failed (error), woke; ",
		"Precheck failed. Run requested: {result}",
	],
] as const)
	for (const [status, text] of [
		["ran", "Completed"],
		["skipped: reason", "Skipped"],
		["failed: reason", "Run failed"],
	] as const)
		test(`${prefix}${status}`, () =>
			expect(scheduleStatus(prefix + status)).toBe(
				zh(label).replace("{result}", zh(text)),
			));

test("only the system placeholder is translated", async () => {
	const { workAuthor } = await import("./components/work-detail.tsx");
	expect(workAuthor({ kind: "system", author: "Knight" })).toBe(zh("Knight"));
	expect(workAuthor({ kind: "agent", author: "Knight" })).toBe("Knight");
	expect(workAuthor({ kind: "system", author: "Other" })).toBe("Other");
});
test("task, room and archive previews flatten markup, not stored content", async () => {
	const { conversationPreview } = await import("./lib/task-board-model.ts");
	const { previewOf } = await import("./pages/rooms.tsx");
	const source =
		"# **Report**\n| Day | Result |\n|---|:---:|\n| `Today` | [Pass](https://example.org/a(b)) |";
	const message = { text: source };
	for (const preview of [
		conversationPreview(message.text),
		previewOf(message.text, 0),
		listPreview(message.text),
	])
		expect(preview).toBe("Report Day Result Today Pass");
	expect(listPreview("|---|\n- [x] **done** `file_name` #12")).toBe(
		"done file_name #12",
	);
	expect(conversationPreview("secret", "Feed")).not.toContain("secret");
	expect(message.text).toBe(source);
});
