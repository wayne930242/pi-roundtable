import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { fileURLToPath } from "node:url";
import { launch, openPage, watch } from "./cdp.mjs";

/** Presses twice at one place in a part that makes itself small after the first press. */
const PORT = 8000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const { spaces } = JSON.parse(
	readFileSync(new URL("./job.json", import.meta.url), "utf8"),
);
const socketPath = fileURLToPath(new URL("./app.sock", import.meta.url));
const relay = createServer((near) => {
	const far = connect(socketPath);
	near.pipe(far).pipe(near);
	near.on("error", () => far.destroy());
	far.on("error", () => near.destroy());
});
await new Promise((resolve) => relay.listen(PORT, "127.0.0.1", resolve));
const attached = new Set();
const browser = await launch({
	profile: "/tmp/profile",
	args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
	listen(method, params) {
		if (method !== "Target.attachedToTarget") return;
		if (attached.has(params.sessionId)) return;
		attached.add(params.sessionId);
		watch(browser, params.sessionId);
	},
});
await browser.send("Storage.setCookies", {
	cookies: [{ name: "actor", value: "owner", domain: "127.0.0.1", path: "/" }],
});
const saw = [];
for (const { space, gap } of spaces) {
	const page = await openPage(
		browser,
		`http://127.0.0.1:${PORT}/console/#/space/${space}`,
		attached,
	);
	const ask = async (expression) =>
		(
			await browser.send(
				"Runtime.evaluate",
				{ expression, returnByValue: true, awaitPromise: true },
				page.sessionId,
			)
		).result?.value;
	const press = async (x, y, clickCount) => {
		for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
			await browser.send(
				"Input.dispatchMouseEvent",
				{ type, x, y, button: "left", clickCount },
				page.sessionId,
			);
	};
	const done = () =>
		ask(
			`fetch("/console/api/spaces/${space}/data").then((one) => one.json()).then(({ answers }) => answers.todos.rows.filter(({ vals }) => vals.done).map(({ text }) => text))`,
		);
	for (let n = 0; n < 200; n++) {
		if (await ask('!!document.querySelector("iframe")')) break;
		await sleep(100);
	}
	await sleep(2_500);
	await ask(
		'(() => { const box = document.querySelector(".space-scroll"); box.scrollTop = box.scrollHeight; })()',
	);
	await sleep(1_500);
	// Where a row stands once the part is 250 pixels lower: over the part as it is now.
	const at = await ask(`(() => {
		const box = document.querySelector(".space-scroll");
		const part = document.querySelector("iframe").getBoundingClientRect();
		const row = [...document.querySelectorAll(".space-tick")].map((one) => one.getBoundingClientRect())
			.find(({ y, height }) => y + height / 2 + 250 > part.y + 20 && y + height / 2 + 250 < part.y + 280);
		return { part: [part.y, part.height], room: box.scrollHeight - box.clientHeight, top: box.scrollTop, seen: innerHeight, row: row && [row.x + 20, row.y + row.height / 2 + 250] };
	})()`);
	const before = await done();
	if (at.row) {
		await press(at.row[0], at.row[1], 1);
		for (let n = 0; n < 50; n++) {
			if (
				await ask(
					'document.querySelector("iframe").getBoundingClientRect().height < 150',
				)
			)
				break;
			await sleep(20);
		}
		await sleep(gap);
		const slid =
			(await ask('document.querySelector(".space-scroll").scrollTop')) < at.top;
		await press(...at.row, 2);
		await sleep(750);
		const after = await done();
		await press(...at.row, 1);
		await sleep(750);
		saw.push({ gap, slid, before, after, later: await done() });
	} else saw.push({ gap, at, before });
	await page.close();
}
await browser.close();
process.stdout.write(JSON.stringify(saw), () => process.exit(0));
