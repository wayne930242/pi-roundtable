import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { launch, openPage, watch } from "./cdp.mjs";
import { buildWorld, lookupsIn } from "./world.mjs";

/**
 * Runs in the sealed container: brings the browser to the real host behind a socket in the job's
 * folder, uses the custom parts of its Spaces as a person would, and writes what came of it. One
 * listener stands for the whole rest of the world.
 */
const PORT = 8000;
const OUTSIDE_PORT = 9000;
const NET_LOG = "/tmp/net.json";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { spaces, litre, lag = 0 } = JSON.parse(
	readFileSync(new URL("./job.json", import.meta.url), "utf8"),
);
const world = await buildWorld({
	cases: [],
	assets: {},
	trials: {},
	pagePort: 8001,
	outsidePort: OUTSIDE_PORT,
});
const socketPath = fileURLToPath(new URL("./app.sock", import.meta.url));
const relay = createServer((near) => {
	const far = connect(socketPath);
	near.pipe(far).pipe(near);
	near.on("error", () => far.destroy());
	far.on("error", () => near.destroy());
});
await new Promise((resolve) => relay.listen(PORT, "127.0.0.1", resolve));

const attached = new Set();
let contexts = [];
const told = [];
const browser = await launch({
	profile: "/tmp/profile",
	args: [
		`--host-resolver-rules=MAP *.out.example 127.0.0.1:${OUTSIDE_PORT}, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE *.lookup.example`,
		`--log-net-log=${NET_LOG}`,
	],
	listen(method, params, sessionId) {
		if (method === "Target.attachedToTarget") {
			if (attached.has(params.sessionId)) return;
			attached.add(params.sessionId);
			watch(browser, params.sessionId);
		} else if (method === "Runtime.executionContextCreated")
			contexts.push({ sessionId, ...params.context });
		else if (method === "Runtime.exceptionThrown")
			told.push(
				params.exceptionDetails.exception?.description?.slice(0, 300) ?? "",
			);
	},
});
const { product } = await browser.send("Browser.getVersion");

/** A Space as this person has it open, in the page itself. */
async function open(actor, space, slow = 1) {
	contexts = [];
	await browser.send("Storage.setCookies", {
		cookies: [{ name: "actor", value: actor, domain: "127.0.0.1", path: "/" }],
	});
	const page = await openPage(
		browser,
		`http://127.0.0.1:${PORT}/console/#/space/${space}`,
		attached,
	);
	/** The value of this in the page, or in the frame of the part. */
	async function evaluate(expression, inFrame) {
		for (const { sessionId, id } of contexts.toReversed()) {
			const run = (expression) =>
				Promise.race([
					sleep(5_000),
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
						.catch(() => undefined),
				]);
			const where = String((await run("location.pathname"))?.result.value);
			// Neither a page that is gone, nor the frames of the test, nor one that led nowhere.
			if (inFrame ? !where.includes("/frame/") : where !== "/console/")
				continue;
			return (await run(expression))?.result.value;
		}
		return undefined;
	}
	const inPage = (js) => evaluate(js, false);
	const inPart = (js) => evaluate(js, true);
	async function until(what, ask) {
		for (let n = 0; n < 150; n++) {
			const value = await ask();
			if (value) return value;
			await sleep(100);
		}
		throw new Error(
			`${what} never came: ${await inPage("document.body.innerText.slice(0, 1500)")} / ${await inPart("document.body.innerText")} / ${told.join("; ")}`,
		);
	}
	const middle = (selector) =>
		`(() => { const box = ${selector}?.getBoundingClientRect(); return box && [box.x + box.width / 2, box.y + box.height / 2, box.width]; })()`;
	async function click([x, y]) {
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
			await browser.send(
				"Input.dispatchMouseEvent",
				{ type, x, y, button: "left", clickCount: 1 },
				page.sessionId,
			);
	}
	if (slow > 1) await browser.send("Emulation.setCPUThrottlingRate", { rate: slow }, page.sessionId);
	return {
		page: inPage,
		part: inPart,
		until,
		/** Presses a button in the part, by a pointer on the page. */
		async press(selector) {
			await inPage(
				'document.querySelector("iframe").scrollIntoView({ block: "center" })',
			);
			// The compositor can still hit the outer box after the hold ended in the DOM.
			// Move the pointer first and wait for the actual control in the frame to own it.
			const target = `document.querySelector(${JSON.stringify(selector)})`;
			// The part tells its height 250 ms after its words changed, and the page then takes no
			// press for a while: like a person, press only what has stood still for longer than that.
			let stood = "",
				since = 0;
			const point = await until(`pointer over ${selector}`, async () => {
				const frame = await inPage(`(() => {
					const frame = document.querySelector(".space-custom iframe");
					if (!frame || frame.closest("[data-aim]")) return;
					const { x, y, height } = frame.getBoundingClientRect();
					return [x, y, height];
				})()`);
				const inside = frame && (await inPart(middle(target)));
				if (!inside) return;
				const height = await inPart(
					"document.body.getBoundingClientRect().height",
				);
				const stands = JSON.stringify([frame, inside, height]);
				if (stands !== stood) {
					stood = stands;
					since = performance.now();
				}
				if (performance.now() - since < 500) return;
				const x = frame[0] + inside[0],
					y = frame[1] + inside[1];
				await browser.send(
					"Input.dispatchMouseEvent",
					{ type: "mouseMoved", x, y },
					page.sessionId,
				);
				if (await inPart(`${target}?.matches(":hover")`)) return [x, y];
			});
			await click(point);
		},
		/** Presses a button of the page by its words. */
		async button(words) {
			await click(
				await inPage(
					middle(
						`[...document.querySelectorAll("dialog[open] button, .toast button")].find((one) => one.textContent.trim() === ${JSON.stringify(words)})`,
					),
				),
			);
		},
		rows: () =>
			inPage(
				`fetch("/console/api/spaces/${space}/data").then((one) => one.json()).then(({ answers }) => answers.waters.rows.map(({ id, version, vals }) => ({ id, version, ...vals })))`,
			),
		notice: () =>
			inPage(
				'[...document.querySelectorAll(".toast")].map((one) => one.innerText).join("\\n")',
			),
		asked: () => inPage('!!document.querySelector("dialog.space-ask[open]")'),
		canAnswer: () =>
			until("the end of the question's hold", () =>
				inPage("performance.now() - globalThis.askedAt >= 500"),
			),
		focus: () => inPage("document.activeElement?.tagName"),
		close: () => page.close(),
	};
}

const out = [];
const began = performance.now();
for (let n = 0; performance.now() - began < 66_000; n++) {
	const slow = [1, 4, 8][(n + lag) % 3];
	try {
		const one = await open("guest", spaces.eager, slow);
		await one.until("the part", () => one.part('document.querySelector("#try")'));
		const before = await one.rows();
		await one.page(`globalThis.log = []; (() => { const t0 = performance.now(); const say = (what) => log.push(Math.round(performance.now() - t0) + " " + what);
			new MutationObserver(() => { for (const one of document.querySelectorAll(".toast")) if (!one.seen) { one.seen = 1; say("toast " + one.innerText); } }).observe(document.body, { childList: true, subtree: true });
			let was = ""; const look = () => { const f = document.querySelector(".space-custom iframe"); const b = f?.getBoundingClientRect(); const now = f ? Math.round(b.top) + "/" + Math.round(b.height) + (f.closest("[data-aim]") ? " aim" : "") + " " + document.activeElement?.tagName : "none"; if (now !== was) { was = now; say(now); } requestAnimationFrame(look); }; look();
			for (const type of ["pointerdown", "click"]) document.addEventListener(type, (e) => say(type + " on page " + e.target.tagName), true); })()`);
		await one.part(`globalThis.log = []; for (const type of ["pointerdown", "pointerup", "click"]) document.addEventListener(type, (e) => log.push(type + ":" + e.target.id), true)`);
		await one.press("#try");
		await one.until("the answer", () => one.part('document.querySelector("#said").textContent'));
		await one.asked();
		await one.rows();
		await one.press("#add");
		await sleep(700 + slow * 50);
		const added = (await one.rows()).length - before.length;
		out.push(added === 1 ? [slow, 1] : [slow, added, await one.part("document.body.dataset.added ?? 'no answer'"), await one.part("log.join(' ')"), await one.page("log.join(' ; ')")]);
		await one.close();
	} catch (error) {
		out.push([slow, "error", String(error).slice(0, 300)]);
	}
}
await browser.close();
process.stdout.write(JSON.stringify({ out }), () => process.exit(0));
