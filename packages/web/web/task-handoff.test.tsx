import {
	afterAll,
	afterEach,
	beforeAll,
	beforeEach,
	expect,
	test,
} from "bun:test";
import { TaskHandoff } from "./components/task-handoff.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";

let page: TestPage;
beforeAll(async () => {
	page = await openPage();
});
beforeEach(() => page.render(null));
afterEach(() => page.render(null));
afterAll(async () => {
	await page.unmount();
	await releaseDom();
});

const show = async (text: string) => {
	await page.render(<TaskHandoff text={text} />);
	return page.container;
};
const due = `## Scheduled task #4: Tide **check**
Ada set this schedule (Daily at 07:30). It is due now, 2026-12-23 07:58 UTC time. Nobody wrote a new message: carry out the task below and write what you would post in this channel. If the task keeps a record for later runs, update it with schedule_update on #4.

Look at the tide table.

Say what changed.`;
const back = `## Delegated task #2: Ferry prices
Its task and report are in the thread #ferries, now archived; link it when useful.
The task handed to the worker model at 2026-12-23 07:58 UTC time has reported back. Nobody wrote a new message: answer Ada with it in your own words, keeping the source links.

### Task
Find the prices.

### Report
Nine euros.`;

test("a due schedule shows its title and its task, and the whole text on request", async () => {
	const { textContent } = await show(due);
	expect(textContent).toStartWith(
		"Scheduled run · Tide **check**Look at the tide table.\n\nSay what changed.",
	);
	expect(page.container.querySelector("strong")).toBeNull();
	expect(page.container.querySelector("details[open]")).toBeNull();
	expect(page.container.querySelector("pre")?.textContent).toBe(due);
});

test("a delegated report shows its title, with or without a thread, and the whole text on request", async () => {
	for (const text of [back, back.replace(/\nIts task and report[^\n]+/, "")]) {
		await show(text);
		expect(page.container.querySelector(".hook-record")?.textContent).toBe(
			"Delegated report · Ferry prices",
		);
		expect(page.container.querySelector("pre")?.textContent).toBe(text);
	}
});

test("a failed task and anything else stay as they were written", async () => {
	for (const text of [
		"## Delegated task #2: Ferry prices\nThe task handed to the worker model at 07:58 failed: no answer. Nobody wrote a new message: tell Ada it failed and what you can do instead.",
		"## Scheduled task #4: Tide check\nLook at the tide table.",
		"Please go on.",
	]) {
		const { textContent } = await show(text);
		expect(textContent).toBe(text);
		expect(page.container.querySelector("details")).toBeNull();
	}
});

test("a long text that repeats the host's words is read at once", async () => {
	const words = " Nobody wrote a new message: carry out the task below ";
	const told = " has reported back. Nobody wrote a new message: ";
	for (const text of [
		`## Scheduled task #4: Tide check\n${words.repeat(18_000)}\n\n `,
		`## Delegated task #2: Ferry prices\n${told.repeat(20_000)}\n\n `,
	]) {
		const start = performance.now();
		await show(text);
		expect(performance.now() - start).toBeLessThan(1000);
		expect(page.container.querySelector("details")).toBeNull();
	}
});
