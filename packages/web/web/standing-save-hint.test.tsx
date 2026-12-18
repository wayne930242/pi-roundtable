import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { APP_PROTOCOL_VERSION, type TaskDetailView } from "../src/api-types.ts";
import { ZH_TW } from "../src/i18n/zh-tw.ts";
import { openPage, releaseDom, type TestPage } from "./dom.ts";
import { store } from "./lib/app-store.ts";
import { ConfigContext } from "./lib/config.ts";
import { loadKit } from "./lib/kit.ts";
import { loadBuiltInMessages } from "./lib/messages.ts";
import { setRouting, useRoute } from "./lib/router.ts";
import { useWorkNavigation, WorkContext } from "./lib/work-return.ts";
import TaskBoardPage from "./pages/task-board.tsx";
import { draftOverview } from "./standing-draft-fixture.ts";
import { config, viewport } from "./workspace-fixture.tsx";

function Board() {
	const route = useRoute();
	const visit = useWorkNavigation(true, route);
	return (
		<ConfigContext.Provider value={config}>
			<WorkContext.Provider value={visit}>
				<TaskBoardPage routeKey={route.key} />
			</WorkContext.Provider>
		</ConfigContext.Provider>
	);
}
let page: TestPage;
beforeAll(async () => {
	page = await openPage();
	setRouting("/app");
	await loadKit();
	store.dispatch({
		type: "ready",
		principal: "owner",
		name: "Owner",
		protocol: APP_PROTOCOL_VERSION,
		uploads: { perMessage: 3, maxBytes: 100 },
	});
});
afterAll(async () => {
	await loadBuiltInMessages(undefined);
	setRouting(undefined);
	await page.unmount();
	await releaseDom();
});

const notice =
	"Saving does not notify the knight. If the document or knight has changed, you must confirm both before work starts.";
for (const locale of ["en", "zh-TW"]) {
	for (const changed of [false, true]) {
		test(`${locale}: standing draft explains silent saving and required review (changed: ${changed})`, async () => {
			await loadBuiltInMessages(locale);
			viewport(changed ? 390 : 1440);
			window.history.replaceState(null, "", "/app/tasks/task%3Aentry");
			const task: TaskDetailView = {
				id: "entry",
				title: "Draft",
				version: 4,
				assignmentVersion: 3,
				assignee: "scribe",
				status: "open",
				standing: true,
				...(changed && { standingReview: "a".repeat(64) }),
				nextRun: null,
				description: "Document",
				work: {},
				createdAt: "2026-10-12T01:00:00Z",
				updatedAt: "2026-10-12T01:00:00Z",
				history: [],
				sessions: [],
				progress: "",
				handoff: "",
			};
			const fetcher = spyOn(globalThis, "fetch").mockImplementation((async (
				input,
			) => {
				const path = String(input);
				if (path === "api/tasks/entry") return Response.json(task);
				if (path === "api/tasks/entry/standing")
					return Response.json(
						draftOverview(changed ? "Earlier" : task.description),
					);
				if (path.startsWith("api/tasks?"))
					return Response.json({
						tasks: [task],
						rules: [{ name: "scribe", displayName: "Scribe" }],
						more: false,
						standing: true,
					});
				return Response.json({ cards: [], entries: [], more: false });
			}) as typeof fetch);
			try {
				await page.render(<Board />);
				await page.click(
					page.container.querySelector(".standing-footer button"),
				);
				const hint = page.container.querySelector(
					".handoff-editor .task-footer p",
				)?.textContent;
				expect(hint).toBe(locale === "en" ? notice : ZH_TW[notice]);
			} finally {
				await page.render(null);
				fetcher.mockRestore();
			}
		});
	}
}
