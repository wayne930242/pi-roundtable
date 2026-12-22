// The answer to a start comes when the knight's turn ends, which a proxy or a sleeping phone may not
// wait for. Only a start that did not reach the knight is told of.
import { afterEach, beforeEach, expect, test } from "bun:test";
import { startTask } from "./lib/pocket-start.ts";
import { aTask, started } from "./task-column-fixture.ts";

const fetched = globalThis.fetch;
let asked: string[] = [];
beforeEach(() => {
	asked = [];
});
afterEach(() => {
	globalThis.fetch = fetched;
});

/** Starts a task on a host whose turn ends as `end`, with the handoff in its conversation if it `has` it. */
async function begin(end: () => Response, has: boolean) {
	const task = aTask("Maps", 0);
	const [session] = started("Maps", 0).sessions;
	globalThis.fetch = (async (url: string | URL | Request) => {
		const path = String(url);
		asked.push(path);
		if (path.endsWith("/start")) return end();
		if (path.includes("/history"))
			return Response.json({
				session,
				messages: has ? [{ id: "h", role: "handoff", text: "Maps" }] : [],
			});
		if (path.endsWith("/sessions"))
			return Response.json({ version: 2, session });
		return Response.json({ ...task, history: [] });
	}) as typeof fetch;
	let told = 0;
	await startTask("me", "Maps", () => told++);
	await Bun.sleep(20);
	expect(asked.some((path) => path.endsWith("/start"))).toBe(true);
	return told;
}
const lost = () => {
	throw new TypeError("lost");
};

for (const [name, end] of [
	["outlasts the proxy", () => new Response("", { status: 524 })],
	["loses its answer", lost],
] as const) {
	test(`a start that ${name} while the knight works says nothing`, async () => {
		expect(await begin(end, true)).toBe(0);
	});
	test(`a start that ${name} and did not arrive says so`, async () => {
		expect(await begin(end, false)).toBe(1);
	});
}

test("a start that was turned away says so, whatever the conversation holds", async () => {
	expect(await begin(() => Response.json({}, { status: 409 }), true)).toBe(1);
});
