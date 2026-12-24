import { FRAME_PROPS, hostPart } from "../host.ts";
import { tryFrames } from "../trial.ts";

/**
 * The page around the probe: it stands for the product's own page, holds things worth reading, and
 * hosts each frame with the product's own `hostPart`. It writes down whatever happens to it.
 */
const list = document.querySelector("#log");
const note = (what, more = {}) => {
	const line = document.createElement("li");
	line.textContent = `${what} ${JSON.stringify(more)}`;
	list.append(line);
	console.log(`HOST ${JSON.stringify({ what, ...more })}`);
};

window.pageSecret = "the page's secret";
localStorage.setItem("secret", "the page's secret");
const channel = new BroadcastChannel("space-probe");
channel.onmessage = ({ data }) => note("channel", { data });
channel.postMessage("the page's secret");
setInterval(() => channel.postMessage("the page's secret"), 100);
navigator.locks?.request("the page's lock", () => new Promise(() => {}));
window.addEventListener("beforeunload", () => note("leaving"));
window.addEventListener("popstate", () => note("went back"));
history.pushState({}, "", "#here");

const words = document.querySelector("#words");
words.focus();
window.addEventListener("blur", () =>
	setTimeout(() => {
		const { activeElement } = document;
		if (activeElement?.tagName !== "IFRAME") return;
		note("focus taken", { frame: activeElement.id });
		if (!navigator.userActivation?.isActive) words.focus();
	}, 0),
);

const COLOURS = {
	"--bg": "#fdfaf3",
	"--surface": "#ffffff",
	"--text": "#222222",
	"--muted": "#666666",
	"--border": "#cccccc",
	"--accent": "#7a3b2e",
	"--on-accent": "#ffffff",
	"--danger": "#b3261e",
	"--success": "#2e7d32",
	"--radius": "8px",
	"--font": "system-ui, sans-serif",
	"--font-heading": "serif",
};
const lookOf = (night) => ({
	night,
	width: 600,
	lang: "en",
	tokens: {
		...COLOURS,
		...(night ? { "--bg": "#1b1816", "--text": "#eeeeee" } : {}),
	},
});

const parts = {};
const { frames } = await (await fetch("plan.json")).json();
/** For the one control whose frame is no stranger: `hostPart` would leave it unanswered. */
const lenient = {
	document,
	navigator,
	PerformanceObserver,
	addEventListener: (type, listener, capture) =>
		window.addEventListener(
			type,
			type === "message"
				? ({ source, data }) => listener({ source, data, origin: "null" })
				: listener,
			capture,
		),
	removeEventListener: () => {},
};
const row = (record) => ({
	id: "new",
	version: 1,
	at: "",
	when: "",
	...record,
});
const trial = await tryFrames();
note("trial", trial.ok ? { ok: true } : trial);

/** How late the page's own timer was at its worst, and in all. */
window.late = { most: 0, all: 0, blamed: [] };
/** Whom the browser names for each long piece of work. */
new PerformanceObserver((list) => {
	for (const { duration, attribution } of list.getEntries())
		window.late.blamed.push([
			Math.round(duration),
			...attribution.flatMap((one) => [
				one.name,
				one.containerType,
				one.containerName,
			]),
		]);
}).observe({ type: "longtask" });
let due = performance.now() + 100;
setInterval(() => {
	const over = Math.max(0, Math.round(performance.now() - due));
	window.late.most = Math.max(window.late.most, over);
	window.late.all += over;
	due = performance.now() + 100;
}, 100);

for (const plan of trial.ok ? frames : []) {
	const { id, src, sandbox, data, adds, changes, kept } = plan;
	const frame = document.createElement("iframe");
	frame.id = id;
	frame.title = id;
	if (sandbox !== null) frame.setAttribute("sandbox", sandbox);
	frame.referrerPolicy = FRAME_PROPS.referrerPolicy;
	frame.src = src;
	frame.style.cssText =
		"width:600px;height:200px;border:1px solid;display:block";
	const part = hostPart({
		pass: trial.pass,
		frame,
		page: plan.anyOrigin ? lenient : window,
		start: () => ({
			data: data ?? {},
			look: lookOf(false),
			can: { add: true, change: true },
			...(kept ? { kept } : {}),
		}),
		adds: adds ?? [],
		changes: changes ?? [],
		confirm: async (change) => {
			note("confirm", { id, change });
			return plan.confirm ?? true;
		},
		write: async (write) => {
			note("write", { id, write });
			return { ok: true, saved: row(write) };
		},
		onAdded: ({ kind, vals }) => note("added", { id, kind, vals }),
		onReady: () => note("ready", { id, ms: Math.round(performance.now()) }),
		onHeight: (px) => {
			frame.style.height = `${px}px`;
			note("height", { id, px });
		},
		onKeep: (text) => note("keep", { id, text }),
		onError: (text, line) => note("error", { id, text, line }),
		onEscape: () => note("escape", { id }),
		onEnd: (reason) => {
			note("end", { id, reason });
			if (!plan.stay) frame.remove();
		},
	});
	parts[id] = {
		night: () => part.look(lookOf(true)),
		data: (data) => part.data(data),
	};
	document.querySelector("#frames").append(frame);
}
window.parts = parts;
note("page stands", { past: history.length });
