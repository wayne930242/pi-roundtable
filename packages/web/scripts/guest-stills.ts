import { mkdirSync, writeFileSync } from "node:fs";
const out = process.env.PICTURES ?? "/tmp/pictures";
mkdirSync(out, { recursive: true });
const chrome = Bun.spawn(["google-chrome", "--headless=new", "--remote-debugging-port=9333", "--user-data-dir=/tmp/stills-profile", "--no-first-run", "--hide-scrollbars", "about:blank"], { stdout: "ignore", stderr: "ignore" });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let target: { webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 60 && !target; i++) {
	await sleep(500);
	target = await fetch("http://127.0.0.1:9333/json/new?about:blank", { method: "PUT" }).then((r) => r.json()).catch(() => undefined);
}
if (!target) throw new Error("no chrome");
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r));
let id = 0;
const waits = new Map<number, (v: any) => void>();
const problems: string[] = [];
ws.addEventListener("message", ({ data }) => {
	const m = JSON.parse(String(data));
	if (m.id) waits.get(m.id)?.(m);
	else if (m.method === "Runtime.exceptionThrown") problems.push(`exception ${m.params.exceptionDetails.exception?.description?.slice(0, 200)}`);
	else if (m.method === "Log.entryAdded" && m.params.entry.level === "error") problems.push(`${m.params.entry.text} ${m.params.entry.url ?? ""}`.slice(0, 200));
});
const cdp = (method: string, params: object = {}) => new Promise<any>((resolve, reject) => {
	waits.set(++id, (m) => (m.error ? reject(new Error(`${method}: ${m.error.message}`)) : resolve(m.result)));
	ws.send(JSON.stringify({ id, method, params }));
});
for (const d of ["Page", "Runtime", "Log"]) await cdp(`${d}.enable`);
const measure = `(()=>{const vis=e=>{const b=e.getBoundingClientRect(),c=getComputedStyle(e);return c.visibility==="visible"&&b.width>1&&b.height>1};
const o={over:document.documentElement.scrollWidth-innerWidth,small:[],text:document.body.innerText.slice(0,1200)};
for(const e of document.querySelectorAll("button,a,input:not([type=radio]):not([type=checkbox]),select")){if(!vis(e))continue;const b=e.getBoundingClientRect();if(Math.min(b.width,b.height)<43.5)o.small.push([(e.getAttribute("aria-label")||e.textContent||e.name||"").trim().slice(0,16),Math.round(b.width),Math.round(b.height)])}
return JSON.stringify(o)})()`;
const report: object[] = [];
for (const [form, width, height] of [["phone", 390, 844], ["desk", 1280, 826]] as const) {
	await cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1.5, mobile: false });
	for (const state of (process.env.STATES ?? "").split(" "))
		for (const light of ["night", "day"]) {
			await cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }, { name: "prefers-color-scheme", value: light === "night" ? "dark" : "light" }] });
			problems.length = 0;
			await cdp("Page.navigate", { url: `http://127.0.0.1:4180/?state=${state}` });
			await sleep(1800);
			const { result } = await cdp("Runtime.evaluate", { expression: measure });
			report.push({ state, form, light, ...JSON.parse(result.value), problems: [...problems] });
			const { data } = await cdp("Page.captureScreenshot", { format: "png" });
			writeFileSync(`${out}/${state}-${form}-${light}.png`, Buffer.from(data, "base64"));
		}
}
writeFileSync(`${out}/report.json`, JSON.stringify(report, null, 1));
console.log("stills done", report.length);
chrome.kill();
process.exit(0);
