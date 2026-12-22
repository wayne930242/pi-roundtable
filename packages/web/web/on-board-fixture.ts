// What the tests of the board's pages do as a person does: press, read, go back, and open a task.
import { tapFrame } from "./lib/frame-taps.ts";
import { pocketServer } from "./pocket-fixture.ts";
import { desk, guide, type SteadyFixture, scribe } from "./steady-fixture.tsx";
import { settings, type TaskBoard, taskHost } from "./task-page-fixture.ts";

const PAGE = '.steady-pane[data-pane="board"]';
const LEAD = `${PAGE} .page-lead`;
type Boot = NonNullable<Parameters<SteadyFixture["boot"]>[0]>;

export function onBoard(f: () => SteadyFixture) {
	const text = (node: Element | null | undefined) => node?.textContent ?? "";
	const settle = (ms = 40) => f().page.act(() => Bun.sleep(ms));
	const until = async (done: () => unknown, what: string) => {
		const end = Date.now() + 1500;
		while (!done()) {
			if (Date.now() > end)
				throw new Error(
					`never: ${what}\n${text(f().page.container).slice(0, 800)}`,
				);
			await settle(10);
		}
	};
	const press = async (selector: string, label = "") =>
		f().page.click(await f().shown(selector, label));
	const words = async (selector: string) =>
		((await f().shown(selector)) as HTMLInputElement).value;
	const back = () =>
		f().page.act(async () => {
			window.history.back();
			await Bun.sleep(30);
		});
	const close = async () => {
		await press('dialog[open] [aria-label="Close"]');
		await until(() => !f().find("dialog[open]"), "closed");
	};
	const changed = () => f().page.act(() => tapFrame({ type: "changed" }));
	const lost = (status = 502) => Response.json({}, { status });
	/** An item of the menu of the open page. */
	const menu = async (item: string) => {
		await press(`${LEAD} [aria-label="Task actions"]`);
		await press("dialog[open] .page-menu button", item);
	};
	const row = (title: string) => press(".task-row", title);
	const open = async (key: string) => {
		await f().go("tasks", key);
		await f().shown(`${PAGE} .bubble`, "Did");
	};

	async function boot(
		board: TaskBoard,
		{ note = false, answer, ...options }: Boot & { note?: boolean } = {},
	) {
		const host = taskHost(board);
		const [first] = board.tasks ?? [];
		const notes = pocketServer(note && first ? [{ tasks: [first] }] : []);
		await f().boot({
			width: 390,
			path: "/app/tasks",
			rooms: [guide, desk, scribe],
			settings: {
				...settings,
				...(settings.app && { app: { ...settings.app, pocket: true } }),
			},
			...options,
			answer: async (path, query, init) =>
				(await answer?.(path, query, init)) ??
				(path.startsWith("api/pocket")
					? notes.answer(path, query, init)
					: host.answer(path, query, init)),
		});
		return host;
	}

	return {
		text,
		settle,
		until,
		press,
		words,
		back,
		close,
		changed,
		lost,
		menu,
		row,
		open,
		boot,
	};
}
