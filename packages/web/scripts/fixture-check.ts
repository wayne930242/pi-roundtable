import type { testHost } from "pi-roundtable/testing";
import { HAN } from "./fixture-knight.ts";
import { sleep } from "./fixture-scripts.ts";

// The coordinator that looks over new tasks, in the fixture (FIXTURE_REVIEW=1 with FIXTURE_TASKS=1):
// it answers from the request alone, so every state of a check can be seen with no login. A request
// with "slow" in it is looked at for ten minutes, and one with "fail" ends without findings.

export const reviewOn = process.env.FIXTURE_REVIEW === "1";

type Host = Awaited<ReturnType<typeof testHost>>;
type TurnRequest = Parameters<
	import("pi-roundtable").AgentRuntime["runTurn"]
>[0];

/** How long it seems to read. */
const LOOKS_MS = 1500;
const FOUND = "Read the 63 tasks on the board. None asks for the same.";
/** "Read the 63 tasks on the board; none is the same." */
const FOUND_HAN =
	"\u770b\u904e\u4efb\u52d9\u9801\u4e0a\u7684 63 \u9805\u4efb\u52d9\uff0c\u6c92\u6709\u91cd\u8907\u7684\u3002";
const BRIEF = (request: string) =>
	`${request}\n\nDeliver: one document, with its sources. Do not send it to anyone.`;
/** "Deliver one document with its sources, and do not send it to anyone by yourself." */
const BRIEF_HAN = (request: string) =>
	`${request}\n\n\u4ea4\u4ed8\uff1a\u4e00\u4efd\u6587\u4ef6\uff0c\u9644\u4e0a\u8cc7\u6599\u4f86\u6e90\u3002\u4e0d\u8981\u81ea\u884c\u5bc4\u51fa\u3002`;

/** Acts out the look at one request; undefined for any other turn. */
export async function lookOver(host: Host | undefined, turn: TurnRequest) {
	if (!reviewOn || turn.selection.id !== "task_check" || !host || !turn.agent)
		return undefined;
	const asked = JSON.parse(turn.text.slice(turn.text.lastIndexOf("\n") + 1));
	const words: string = asked.request || asked.title;
	await sleep(/slow/.test(words) ? 600_000 : LOOKS_MS);
	const done = { ok: true as const, text: "Done." };
	if (/fail/.test(words)) return done;
	const session = host.sessionContext(turn.agent);
	session.speaker = () => turn.speaker;
	session.provenance = () => turn.provenance;
	const item = host.context
		.sessions()
		.plan.tools.find(({ name }) => name === "tool:task_check");
	const factory = item?.snapshot().factory(session);
	const han = HAN.test(words);
	// Registering a tool waits for nothing, and the turn must not end before the findings are in.
	let submitted: Promise<unknown> | undefined;
	await factory?.({
		on: () => () => undefined,
		registerTool: (tool: {
			execute(id: string, input: object): Promise<unknown>;
		}) => {
			submitted = tool.execute("fixture", {
				action: "submit",
				duplicateCheck: han ? FOUND_HAN : FOUND,
				document: (han ? BRIEF_HAN : BRIEF)(words),
				assignee: asked.knight ?? "archivist",
				...(asked.schedules && { schedules: asked.schedules }),
			});
		},
	} as never);
	await submitted;
	return done;
}

/** One request in each state, instead of the tasks a host without checks starts with. */
export async function seedChecks(
	book: import("pi-roundtable").TaskLedgerView,
): Promise<void> {
	for (const input of [
		{
			title: "Year-end survey",
			description: "Draft the questions of the year-end survey.",
			assignee: "scout",
		},
		{
			title: "Weekly source check",
			description: "Read the watched sources and report what changed.",
			assignee: "archivist",
			schedules: [
				{
					kind: "weekly" as const,
					time: "09:00",
					weekdays: ["mon" as const],
				},
			],
		},
		{
			title: "Venue comparison",
			description: "slow: three halls, their price and their dates.",
			assignee: "scout",
		},
		{
			title: "Launch page copy",
			description: "fail: three versions of the headline.",
		},
	])
		await book.create(input);
}
