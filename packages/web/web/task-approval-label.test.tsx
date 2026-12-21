import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { partial } from "pi-roundtable/testing";
import type { ContextType } from "react";
import {
	APP_PROTOCOL_VERSION,
	type ManagedApprovalView,
	type TaskStatusCardView,
} from "../src/api-types.ts";
import { TaskWaiting } from "./components/task-waiting.tsx";
import { WaitingSheetHost } from "./components/waiting-sheet.tsx";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { approvalSource } from "./lib/approval-presentation.ts";
import { ConfigContext } from "./lib/config.ts";
import { closeWaitingList } from "./lib/waiting.ts";
import { HandoffContext } from "./lib/work-handoff.ts";

const target = {
	taskId: "internal",
	conversationId: "here",
	assignmentVersion: 3,
};
const origin = {
	...target,
	kind: "task" as const,
	owner: "owner",
	team: "team",
	agent: "a",
	turnId: "turn",
};
const at = new Date().toISOString();
const task: TaskStatusCardView = {
	...target,
	agent: "a",
	title: "Check the map",
	conversationNumber: 4,
	readOnly: false,
	placement: 1,
	placedAt: at,
	updatedAt: at,
	revision: 1,
	status: "waiting",
};
const operation = (message: string): ManagedApprovalView => ({
	kind: "managed",
	ref: crypto.randomUUID(),
	generation: crypto.randomUUID(),
	target: crypto.randomUUID(),
	phase: "open",
	presenter: "Knight",
	requester: "Reader",
	message,
	at,
	expiresAt: new Date(Date.now() + 60000).toISOString(),
	origin,
});
const first = operation("Inspect");
const second = operation("Send");
let page: TestPage;
let restore: () => void;
beforeAll(async () => {
	page = await openPage();
	const fetch = spyOn(globalThis, "fetch").mockImplementation((async (url) => {
		if (String(url) === "api/approvals")
			return Response.json({ cards: [first, second], native: [] });
		return new Response(null, { status: 404 });
	}) as typeof globalThis.fetch);
	restore = () => fetch.mockRestore();
	await page.act(() =>
		store.dispatch({
			type: "ready",
			principal: "owner",
			protocol: APP_PROTOCOL_VERSION,
			name: "Reader",
			approvals: true,
			uploads: { perMessage: 0, maxBytes: 0 },
		}),
	);
});
afterAll(async () => {
	await page.act(() => closeWaitingList());
	await page.unmount();
	restore();
	await releaseDom();
});
const find = (selector: string) =>
	page.container.querySelector<HTMLElement>(selector);
function render(cards?: TaskStatusCardView[]) {
	return page.render(
		<ConfigContext.Provider
			value={{ title: "Console", panes: ["rooms"], timeZone: "Asia/Taipei" }}
		>
			{cards && (
				<HandoffContext.Provider
					value={partial<NonNullable<ContextType<typeof HandoffContext>>>({
						cards,
					})}
				>
					<TaskWaiting target={target} />
				</HandoffContext.Provider>
			)}
			<WaitingSheetHost />
		</ConfigContext.Provider>,
	);
}
const label = "Knight · Check the map · Conversation 4";
test("the task picker and exact sheet follow only the mounted assignment", async () => {
	await render([task]);
	await page.click(find(".task-waiting"));
	const picker = find(".waiting-list .meta")?.textContent;
	await page.click(find(".waiting-list button"));
	const source = () => find(".approval-source strong")?.textContent;
	expect(picker).toContain(label);
	expect(source()).toBe(label);
	for (const diff of [
		{ assignmentVersion: 4 },
		{ conversationId: "other" },
		{ taskId: "other" },
		{ agent: "other" },
	]) {
		await render([{ ...task, ...diff }]);
		expect(source()).toBe("Knight · Task internal");
	}
	await render([]);
	expect(source()).toBe("Knight · Task internal");
	await render([task]);
	expect(source()).toBe(label);
	await render();
	expect(source()).toBe("Knight · Task internal");
});

for (const title of ["", "  \t "]) {
	test(`a matching task with title ${JSON.stringify(title)} keeps its conversation number`, () => {
		const source = approvalSource(first, {}, [{ ...task, title }], "owner");
		expect(source?.label).toBe("Knight · Untitled task · Conversation 4");
	});
}

test("the source portrait belongs to the exact requester agent", () => {
	const character = partial<NonNullable<TaskStatusCardView["character"]>>({});
	const cards = [{ ...task, character }];
	expect(approvalSource(first, {}, cards, "owner")?.character).toBe(character);
	for (const diff of [
		{ owner: "else" },
		{ agent: "other" },
		{ assignmentVersion: 4 },
	]) {
		const source = approvalSource(
			{ ...first, origin: { ...origin, ...diff } },
			{},
			cards,
			"owner",
		);
		expect(source?.character).toBeUndefined();
		expect(source?.label).toBe("Knight · Task internal");
	}
});
