import { afterAll, beforeAll, expect, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import type { StandingView, TaskSummaryView } from "../src/api-types.ts";
import { OverviewRoute } from "./components/standing-overview.tsx";
import { WorkIndex } from "./components/work-index.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadKit } from "./lib/kit.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { taskView } from "./lib/task-view.ts";
import { HandoffContext } from "./lib/work-handoff.ts";
import { config } from "./workspace-fixture.tsx";

const timeZone = "Asia/Taipei";
const at = "2026-12-01T10:00:00.000Z";
const task: TaskSummaryView = {
	id: "numbers",
	title: "Review numbers",
	sessions: [],
	version: 3,
	standing: true,
	assignee: "scout",
	assignmentVersion: 1,
	status: "open",
	createdAt: at,
	updatedAt: at,
	progress: "",
	handoff: "",
	description: "",
};
let page: TestPage;
beforeAll(async () => {
	page = await openPage();
	await loadKit();
	await loadBuiltInMessages("zh-TW");
});
afterAll(async () => {
	await page.unmount();
	await releaseDom();
	await loadBuiltInMessages(undefined);
});
const text = (selector: string) =>
	page.container.querySelector(selector)?.textContent;
const noop = () => {};

test("the index uses the standing zone and outstanding count, including a real zero; no detail reads", async () => {
	const rows = [
		{
			...task,
			nextRun: at,
			standingSummary: { scheduleCount: 3, outstandingCount: 4, timeZone },
		},
		{
			...task,
			id: "empty",
			nextRun: null,
			standingSummary: { scheduleCount: 0, outstandingCount: 0, timeZone },
		},
		{ ...task, id: "older", nextRun: null },
	];
	const views = rows.map(({ id, title, assignmentVersion, status }) =>
		taskView(
			{
				id,
				title,
				assignmentVersion,
				status,
				assignee: null,
				conversations: [],
				updated: "",
			},
			"manager",
		),
	);
	await page.render(
		<ConfigContext.Provider value={config}>
			<WorkIndex
				pages={{
					query: "",
					past: false,
					visible: () => true,
					tasks: rows,
					sources: [],
					receivers: [],
					archive: [],
					busy: false,
					more: false,
					failed: false,
					setQuery: noop,
					togglePast: noop,
					refresh: noop,
					advance: noop,
				}}
				views={views}
				mainLabel="Home"
				phone={false}
				open={noop}
				home={noop}
				create={noop}
				retry={noop}
			/>
		</ConfigContext.Provider>,
	);
	const labels = Array.from(
		page.container.querySelectorAll(".task-note"),
		(n) => n.textContent,
	);
	expect(labels[0]).toContain("3 個排程");
	expect(labels[0]).toContain("18:00");
	expect(labels[0]).toContain("待辦 4");
	expect(labels[1]).toContain("沒有下次執行");
	expect(labels[1]).toContain("待辦 0");
	expect(labels[2]).not.toContain("待辦");
});

for (const phone of [false, true]) {
	test(`only admitted one-offs show a campaign number (phone: ${phone})`, async () => {
		const once = { kind: "once", date: "2026-12-01", time: "12:00" } as const;
		const schedules = [once, once, once, once];
		const view: StandingView = {
			settings: {
				id: "confirmed",
				taskId: task.id,
				taskVersion: 2,
				version: 1,
				source: null,
				assignee: "scout",
				document: "Check references",
				timeZone,
				schedules,
			},
			schedules: [1, 2, 3].map((slot) => ({
				slot,
				recurrence: once,
				timeZone,
				paused: slot === 2,
				nextRun: null,
				...(slot === 3 && { campaignNumber: 9 }),
			})),
			nextRun: null,
		};
		const reads: string[] = [];
		await page.render(
			<ConfigContext.Provider value={config}>
				<HandoffContext.Provider
					value={{
						phone,
						rules: [],
						writes: partial({
							busy: new Set<string>(),
							activeStops: [],
							standing: undefined,
						}),
					}}
				>
					<OverviewRoute
						standing
						task={task}
						cause={{}}
						campaigns={false}
						grant={{
							connected: true,
							connects: 1,
							active: () => true,
							async access<T>(path: string) {
								reads.push(path);
								return JSON.parse(JSON.stringify(view)) as T;
							},
						}}
						failed={false}
						retry={noop}
						onMenu={noop}
						action={noop}
					/>
				</HandoffContext.Provider>
			</ConfigContext.Provider>,
		);
		expect(reads).toEqual(["tasks/numbers/standing"]);
		expect(text(".standing-timings header")).toContain("沒有下次執行");
		expect(text('[data-slot="1"]')).not.toContain("已執行");
		expect(text('[data-slot="2"]')).toContain("暫停");
		expect(text('[data-slot="3"]')).toContain("已執行 · 第 9 場");
		expect(text('[data-slot="3"]')).not.toContain("已完成");
	});
}
