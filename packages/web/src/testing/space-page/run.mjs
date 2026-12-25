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
const { spaces, litre } = JSON.parse(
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
const middle = (selector) =>
	`(() => { const box = ${selector}?.getBoundingClientRect(); return box && [box.x + box.width / 2, box.y + box.height / 2, box.width]; })()`;
async function open(actor, space) {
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
	return {
		page: inPage,
		session: page.sessionId,
		part: inPart,
		until,
		/** Presses a button in the part, by a pointer on the page. */
		async press(selector) {
			await inPage(
				'document.querySelector("iframe").scrollIntoView({ block: "center" })',
			);
			// The page takes no press for one that was aimed while the part has just moved.
			await sleep(700);
			const [left, top] = await inPage(
				'(() => { const box = document.querySelector("iframe").getBoundingClientRect(); return [box.x, box.y]; })()',
			);
			const [x, y] = await inPart(
				middle(`document.querySelector(${JSON.stringify(selector)})`),
			);
			await click([left + x, top + y]);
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
		focus: () => inPage("document.activeElement?.tagName"),
		close: () => page.close(),
	};
}

const saw = {};
{
	const one = await open("owner", spaces.honest);
	await one.until("the part", () =>
		one.part('document.querySelector("#chosen")?.textContent'),
	);
	const before = await one.rows();
	await sleep(2_500);
	await one.page('document.querySelector("iframe").scrollIntoView({ block: "center" })');
	await sleep(1_000);
	const out = []; const t0 = Date.now();
	const ctx = {};
	for (const { sessionId, id } of contexts.toReversed()) {
		const where = await Promise.race([sleep(1_000), browser.send("Runtime.evaluate", { expression: "location.pathname", contextId: id, returnByValue: true }, sessionId).then((x) => x?.result?.value, () => "")]);
		if (String(where).includes("/frame/")) ctx.part ??= { sessionId, id };
		else if (where === "/console/") ctx.page ??= { sessionId, id };
	}
	const on = (which) => async (expression) => (await browser.send("Runtime.evaluate", { expression, contextId: ctx[which].id, returnByValue: true, awaitPromise: true }, ctx[which].sessionId))?.result?.value;
	const page = on("page"), part = on("part");
	const raw = (type, x, y) => Promise.race([sleep(400).then(() => "noack"), browser.send("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 }, one.session).then(() => "ok")]);
	const watch = (name) => `(() => { globalThis.L = []; for (const type of ["pointerdown", "pointerup", "click"]) window.addEventListener(type, (e) => L.push(["${name}", type, e.target.tagName, document.querySelector(".space-scroll")?.hasAttribute("data-aim")]), true); })()`;
	await page(watch("page")); await part(watch("part"));
	await page(`(() => { globalThis.N = []; new MutationObserver((all) => { for (const { addedNodes } of all) for (const x of addedNodes) if (x.matches?.(".toast")) N.push(x.innerText.slice(0, 24)); }).observe(document.body, { childList: true, subtree: true }); })()`);
	const count = () => page(`fetch("/console/api/spaces/${spaces.honest}/data").then((one) => one.json()).then(({ answers }) => answers.waters.rows.length)`);
	const kinds = [["no move at all", null], ["100 ms into the hold", 100], ["300 ms into the hold", 300], ["450 into, released after", 450], ["at the end", "0"], ["100 after", "100"], ["400 after", "400"], ["1500 after", "1500"]];
	for (let n = 0; n < 3; n++) for (const [name, wait] of kinds) {
		if (Date.now() - t0 > 58_000) break;
		const had = await count();
		await page("L.length = 0; N.length = 0; 0"); await part("L.length = 0; 0");
		const [left, top] = await page('(() => { const box = document.querySelector("iframe").getBoundingClientRect(); return [box.x, box.y]; })()');
		const [x, y] = await part(middle('document.querySelector("#add")'));
		await raw("mouseMoved", left + x, top + y);
		if (wait !== null) {
			await part(`(() => { const d = document.getElementById("padpad") ?? document.body.appendChild(Object.assign(document.createElement("div"), { id: "padpad" })); d.style.height = d.style.height === "60px" ? "0px" : "60px"; })()`);
			const began = await page('new Promise((done) => { const root = document.querySelector(".space-scroll"), until = performance.now() + 1500; const go = () => root.hasAttribute("data-aim") ? done(true) : performance.now() > until ? done(false) : setTimeout(go, 2); go(); })');
			if (!began) { out.push([name, "NO HOLD"]); continue; }
			if (typeof wait === "string") { await page('new Promise((done) => { const root = document.querySelector(".space-scroll"); const go = () => root.hasAttribute("data-aim") ? setTimeout(go, 2) : done(1); go(); })'); await sleep(Number(wait)); }
			else await sleep(wait);
		}
		const p1 = raw("mousePressed", left + x, top + y);
		await sleep(80);
		const p2 = await raw("mouseReleased", left + x, top + y);
		await sleep(700);
		out.push([name, "| saved", (await count()) - had, "|", await p1, p2, "|", await page("JSON.stringify(L)"), await part("JSON.stringify(L)"), "| toasts", await page('N.join(" / ")')]);
		await sleep(250);
	}
	throw new Error("TRACE " + out.map((x) => x.join(" ")).join("\nTRACE "));
	await one.press("#add");
	const notice = await one.until("the notice", one.notice);
	await sleep(1_000);
	const added = await one.rows();
	await one.until("the new row in the part", async () =>
		(await one.part('document.querySelector("#chosen").textContent')).includes(
			litre,
		),
	);
	await one.page(`new MutationObserver(() => {
		if (document.querySelector("dialog.space-ask")) globalThis.askedAt ??= performance.now();
		else globalThis.askedAt = undefined;
	}).observe(document.body, { childList: true })`);
	const early = {};
	// A machine that was busy for the whole half second shows nothing: once more then.
	for (let n = 0; n < 5 && !(early.ms < 450); n++) {
		await one.press("#twice");
		await one.until("the question", one.asked);
		await one.button("Leave it as it is");
		early.ms = await one.page("performance.now() - globalThis.askedAt");
		await sleep(50);
		early.asked = await one.asked();
	}
	const question = await one.page(
		'document.querySelector("dialog.space-ask")?.innerText',
	);
	await sleep(700);
	await one.button("Leave it as it is");
	await one.until("the page without it", async () => !(await one.asked()));
	await sleep(500);
	const left = { rows: await one.rows(), focus: await one.focus() };
	await one.press("#twice");
	await one.until("the question again", one.asked);
	await sleep(700);
	await one.button("Change it");
	await one.until("the page after it", async () => !(await one.asked()));
	await sleep(1_000);
	const changed = await one.rows();
	saw.owner = { before, notice, added, question, early, left, changed };
	saw.owner.focus = await one.focus();
	await one.close();
}
{
	const one = await open("guest", spaces.eager);
	await one.until("the part", () => one.part('document.querySelector("#try")'));
	const before = await one.rows();
	const can = await one.part('document.querySelector("#can").textContent');
	await one.press("#try");
	const said = await one.until("the answer", () =>
		one.part('document.querySelector("#said").textContent'),
	);
	const asked = await one.asked();
	const after = await one.rows();
	await one.press("#add");
	await one.until("the notice", one.notice);
	await sleep(500);
	saw.guest = { can, said, asked, before, after, added: await one.rows() };
	await one.close();
}
{
	const one = await open("owner", spaces.leaky);
	await one.until("the end of the part", () =>
		one.page('document.querySelector(".space-custom-shut")?.innerText'),
	);
	saw.leaky = {
		words: await one.page(
			'document.querySelector(".space-custom-shut").innerText',
		),
		frames: await one.page('document.querySelectorAll("iframe").length'),
		at: await one.page("location.pathname + location.hash"),
		kept: await one.page('document.querySelector("[data-el=log]").innerText'),
	};
	await sleep(1_000);
	await one.close();
}
const arrived = [...world.arrived];
// Nothing came: so that this says something, a page that nobody holds goes to the same place.
await openPage(browser, "http://control.free.out.example/", attached);
await sleep(1_500);
const control = world.arrived.slice(arrived.length);
await browser.close();

process.stdout.write(
	JSON.stringify({
		product,
		saw,
		told,
		arrived,
		control,
		lookups: lookupsIn(NET_LOG, /[a-z0-9.-]+\.example/g),
	}),
	() => process.exit(0),
);
