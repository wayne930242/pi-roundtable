import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * What every sealed Chromium starts with. Not `--disable-background-networking`: it would also
 * switch off the preconnects and lookups that a page asks for, and hide a way out.
 */
const QUIET = [
	"--headless=new",
	// The container is the sandbox: it has no capability with which Chromium could build its own.
	"--no-sandbox",
	"--disable-gpu",
	"--no-first-run",
	"--no-default-browser-check",
	"--disable-component-update",
	"--disable-default-apps",
	"--disable-domain-reliability",
	"--disable-extensions",
	"--disable-sync",
	"--metrics-recording-only",
	"--mute-audio",
	"--password-store=basic",
	"--remote-debugging-port=0",
];

/**
 * Chromium, driven through its debugging protocol with Node's own WebSocket. `listen` gets every
 * event with the session it came from.
 */
export async function launch({ profile, args = [], listen }) {
	// As a person's own browser has it: connects ahead where a page asks for it. An image may not.
	mkdirSync(join(profile, "Default"), { recursive: true });
	writeFileSync(
		join(profile, "Default/Preferences"),
		JSON.stringify({ net: { network_prediction_options: 0 } }),
	);
	const child = spawn(
		"/usr/bin/chromium",
		[...QUIET, `--user-data-dir=${profile}`, ...args, "about:blank"],
		{ stdio: ["ignore", "ignore", "pipe"] },
	);
	let complaint = "";
	child.stderr.on("data", (chunk) => {
		complaint = (complaint + chunk).slice(-4_000);
	});
	const gone = new Promise((resolve) => child.once("exit", resolve));
	const portFile = join(profile, "DevToolsActivePort");
	for (
		let n = 0;
		!existsSync(portFile) || !readFileSync(portFile, "utf8");
		n++
	) {
		if (n > 300 || child.exitCode !== null)
			throw new Error(`Chromium did not start: ${complaint}`);
		await sleep(50);
	}
	const [port, path] = readFileSync(portFile, "utf8").trim().split("\n");
	const socket = new WebSocket(`ws://127.0.0.1:${port}${path}`);
	await new Promise((resolve, reject) => {
		socket.onopen = resolve;
		socket.onerror = () => reject(new Error("no debugging socket"));
	});
	const open = new Map();
	let ids = 0;
	socket.onmessage = ({ data }) => {
		const message = JSON.parse(data);
		const call = open.get(message.id);
		if (!call) {
			listen(message.method, message.params, message.sessionId);
			return;
		}
		open.delete(message.id);
		if (message.error)
			call.reject(new Error(`${call.method}: ${message.error.message}`));
		else call.resolve(message.result);
	};
	const send = (method, params = {}, sessionId = undefined) =>
		new Promise((resolve, reject) => {
			ids += 1;
			open.set(ids, { method, resolve, reject });
			socket.send(JSON.stringify({ id: ids, method, params, sessionId }));
		});
	return {
		send,
		/** Lets Chromium end by itself, so that its log is whole. */
		async close() {
			send("Browser.close").catch(() => undefined);
			await Promise.race([gone, sleep(5_000)]);
			child.kill("SIGKILL");
		},
	};
}

/** Attaches to a page and to every frame it gets, those with a process of their own included. */
export async function openPage(browser, url, attached) {
	const { browserContextId } = await browser.send(
		"Target.createBrowserContext",
	);
	const { targetId } = await browser.send("Target.createTarget", {
		url: "about:blank",
		browserContextId,
		width: 1280,
		height: 900,
	});
	const { sessionId } = await browser.send("Target.attachToTarget", {
		targetId,
		flatten: true,
	});
	attached.add(sessionId);
	await watch(browser, sessionId);
	await browser.send("Page.navigate", { url }, sessionId);
	return {
		sessionId,
		targetId,
		close: () =>
			browser.send("Target.disposeBrowserContext", { browserContextId }),
	};
}

/** Called for the page, and again for every session a `Target.attachedToTarget` brings. */
export async function watch(browser, sessionId) {
	const send = (method, params) =>
		browser.send(method, params, sessionId).catch(() => undefined);
	await Promise.all([
		send("Runtime.enable"),
		send("Page.enable"),
		send("Log.enable"),
		send("Target.setAutoAttach", {
			autoAttach: true,
			waitForDebuggerOnStart: true,
			flatten: true,
		}),
	]);
	await send("Runtime.runIfWaitingForDebugger");
}
