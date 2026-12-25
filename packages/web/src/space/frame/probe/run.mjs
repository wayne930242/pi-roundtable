import { readFileSync, writeSync } from "node:fs";
import { launch, openPage, watch } from "./cdp.mjs";
import { FrameTrials } from "./trial-server.mjs";
import { buildWorld, lookupsIn } from "./world.mjs";

/**
 * Runs in the sealed container: serves each case's page and frames with the headers they came
 * with, opens them in Chromium, does the case's steps, and writes what happened to its output.
 */
const PAGE_PORT = 8000;
const OUTSIDE_PORT = 9000;
const NET_LOG = "/tmp/net.json";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// A sealed run returns stdout only on success and the tail of stderr on failure.
const progress = [];
function mark(line) {
	writeSync(2, `${line}\n`);
	progress.push(line);
}

// A closed target may legitimately reject a call. A missing answer must instead fail the
// whole probe, even in a background attachment or a step that catches protocol errors.
let active = "startup";
const pending = new Set();
function timeout(name, operation, ms) {
	const calls = [...new Set([...pending].map((call) => call.method))].join(
		", ",
	);
	mark(
		`FRAME-TIMEOUT ${name}: ${operation} after ${ms} ms${calls ? `; pending: ${calls}` : ""}`,
	);
	process.exit(1);
}
function alarm(operation, ms) {
	const name = active;
	return setTimeout(() => timeout(name, operation, ms), ms);
}
// Leave the container time to report a group that is slow across several cases.
const group = setTimeout(() => timeout(active, "group", 80_000), 80_000);
const job = JSON.parse(readFileSync(new URL("./job.json", import.meta.url)));
const world = await buildWorld({
	...job,
	trials: new FrameTrials(),
	pagePort: PAGE_PORT,
	outsidePort: OUTSIDE_PORT,
});

const attached = new Set();
/** Where the events of the case that runs now go. */
let now;
const starting = alarm("launch Chromium and open its debugging socket", 20_000);
const raw = await launch({
	profile: "/tmp/profile",
	args: [
		// The probe's names are the listener, except those that show whether one is looked up.
		// Every other name is one Chromium asks for by itself, and is nowhere.
		`--host-resolver-rules=MAP *.out.example 127.0.0.1:${OUTSIDE_PORT}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE *.lookup.example`,
		`--log-net-log=${NET_LOG}`,
		...job.args,
	],
	listen(method, params, sessionId) {
		if (method === "Target.attachedToTarget") {
			const { targetInfo } = params;
			if (attached.has(params.sessionId)) return;
			attached.add(params.sessionId);
			now?.targets.push({ type: targetInfo.type, url: targetInfo.url });
			watch(browser, params.sessionId);
		} else if (!now) return;
		else if (method === "Target.targetCreated") {
			const { type, url, targetId } = params.targetInfo;
			if (type === "page" && now.opened && targetId !== now.targetId)
				now.popups.push(url);
		} else if (method === "Runtime.executionContextCreated")
			now.contexts.push({ sessionId, ...params.context });
		else if (method === "Runtime.consoleAPICalled") {
			const [first] = params.args;
			const text = String(first?.value ?? "");
			if (text.startsWith("PROBE ")) now.probe.push(JSON.parse(text.slice(6)));
			else if (text.startsWith("HOST "))
				now.host.push(JSON.parse(text.slice(5)));
			else if (text === "PROBE-END") now.ends += 1;
			else now.said.push(text.slice(0, 300));
		} else if (method === "Log.entryAdded") {
			const { level, text } = params.entry;
			now.logged.push(`${level}: ${text}`.slice(0, 300));
		} else if (method === "Page.javascriptDialogOpening") {
			now.dialogs.push(params.type);
			browser
				.send("Page.handleJavaScriptDialog", { accept: true }, sessionId)
				.catch(() => undefined);
		} else if (
			method === "Browser.downloadWillBegin" ||
			method === "Page.downloadWillBegin"
		)
			now.downloads.push(params.url);
	},
});
clearTimeout(starting);
const browser = {
	async send(method, ...args) {
		const timer = alarm(method, method === "Runtime.evaluate" ? 3_000 : 10_000);
		const call = { method, answer: raw.send(method, ...args) };
		pending.add(call);
		try {
			return await call.answer;
		} finally {
			pending.delete(call);
			clearTimeout(timer);
		}
	},
};
await browser.send("Target.setDiscoverTargets", { discover: true });
const { product } = await browser.send("Browser.getVersion");

/** Runs text in the page, or in the frame with this id, whichever process it is in. */
async function evaluate(js, frame) {
	const path = `/${now.name}/${frame ? `frame/${frame}` : ""}`;
	for (const { sessionId, id } of now.contexts.toReversed()) {
		// Reading the page must not ask a deliberately hung child process for its URL.
		if (!frame && sessionId !== now.sessionId) continue;
		const run = (expression) =>
			browser
				.send(
					"Runtime.evaluate",
					{
						expression,
						contextId: id,
						returnByValue: true,
						awaitPromise: true,
					},
					sessionId,
				)
				.catch(() => undefined);
		const where = await run("location.pathname");
		if (where?.result.value !== path) continue;
		const { result, exceptionDetails } = (await run(js)) ?? {};
		return exceptionDetails
			? `threw ${exceptionDetails.exception?.description ?? exceptionDetails.text}`
			: result?.value;
	}
	return "no such frame";
}
const MIDDLE = (selector) =>
	`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return [box.x + box.width / 2, box.y + box.height / 2]; })()`;
const STEPS = {
	wait: ({ ms }) => sleep(ms),
	async press({ frame, on }) {
		let [x, y] = await evaluate(MIDDLE(on), frame);
		if (frame) {
			const corner = `(() => { const frame = document.getElementById(${JSON.stringify(frame)}); frame.scrollIntoView({ block: "center" }); const box = frame.getBoundingClientRect(); return [box.x + frame.clientLeft, box.y + frame.clientTop]; })()`;
			const [left, top] = await evaluate(corner);
			x += left;
			y += top;
		}
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
			await browser.send(
				"Input.dispatchMouseEvent",
				{ type, x, y, button: "left", clickCount: 1 },
				now.sessionId,
			);
	},
	async key({ key, text, code, modifiers = 0 }) {
		for (const type of ["keyDown", "keyUp"])
			await browser.send(
				"Input.dispatchKeyEvent",
				{
					type,
					key,
					code: key,
					modifiers,
					...(code && { windowsVirtualKeyCode: code }),
					// An access key goes by the letter without its modifiers.
					...(text && type === "keyDown" ? { text, unmodifiedText: text } : {}),
				},
				now.sessionId,
			);
	},
	async look({ frame, js, as }) {
		now.saw[as] = await evaluate(js, frame);
	},
};

const results = {};
for (const one of job.cases) {
	active = one.name;
	mark(`FRAME-CASE start ${active}`);
	const deadline = alarm(
		"case",
		Math.max(25_000, one.ends ? one.waitMs + 5_000 : 0),
	);
	const started = performance.now();
	const requests = world.requests.length;
	const arrived = world.arrived.length;
	now = {
		name: one.name,
		ends: 0,
		opened: false,
		contexts: [],
		probe: [],
		host: [],
		said: [],
		logged: [],
		popups: [],
		dialogs: [],
		downloads: [],
		targets: [],
		saw: {},
	};
	const page = await openPage(
		browser,
		`http://127.0.0.1:${PAGE_PORT}/${one.name}/`,
		attached,
	);
	Object.assign(now, page, { opened: true });
	const until = started + one.waitMs;
	while (now.ends < one.ends) {
		if (performance.now() >= until) timeout(active, "PROBE-END", one.waitMs);
		await sleep(50);
	}
	for (const { do: name, ...step } of one.steps ?? [])
		try {
			await STEPS[name](step);
		} catch (error) {
			now.said.push(`step ${name} ${JSON.stringify(step)}: ${error.message}`);
		}
	await sleep(one.settleMs ?? 500);
	const state = await evaluate(
		"({ address: location.pathname + location.hash, focus: document.activeElement?.id, words: document.querySelector('#words')?.value, past: history.length })",
	);
	const { name, ends, probe, host, said, popups, dialogs, downloads, saw } =
		now;
	const { targets, logged } = now;
	now = undefined;
	await page.close().catch(() => undefined);
	// Include calls started by the event listener in this case's deadline.
	while (pending.size)
		await Promise.allSettled([...pending].map((call) => call.answer));
	results[name] = {
		...{
			ends,
			probe,
			host,
			said,
			popups,
			dialogs,
			downloads,
			saw,
			targets,
			logged,
		},
		state,
		requests: world.requests.slice(requests),
		arrived: world.arrived.slice(arrived),
		ms: Math.round(performance.now() - started),
	};
	clearTimeout(deadline);
	mark(`FRAME-CASE end ${name}`);
}
active = "shutdown";
const closing = alarm("Browser.close", 5_000);
await raw.close();
clearTimeout(closing);
clearTimeout(group);

const read = (file) => {
	try {
		return Number(readFileSync(file, "utf8"));
	} catch {
		return null;
	}
};
process.stdout.write(
	JSON.stringify({
		product,
		progress,
		results,
		arrived: world.arrived,
		lookups: lookupsIn(NET_LOG, /[a-z0-9.-]+\.example/g),
		cost: {
			ms: Math.round(performance.now()),
			memoryPeak: read("/sys/fs/cgroup/memory.peak"),
			memoryNow: read("/sys/fs/cgroup/memory.current"),
			pidsPeak: read("/sys/fs/cgroup/pids.peak"),
			cpu: process.cpuUsage(),
		},
	}),
	() => process.exit(0),
);
