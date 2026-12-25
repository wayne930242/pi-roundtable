import { afterEach, beforeEach, expect, test } from "bun:test";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginError } from "pi-roundtable";
import {
	browserImageBuildCommand,
	DEFAULT_BROWSER_IMAGE,
} from "./agent-browser-driver.ts";
import {
	SealedBrowserError,
	type SealedBrowserOptions,
	type SealedJob,
	sealedBrowser,
	sealedContainerArgs,
} from "./sealed.ts";

const spec = {
	name: "pi-roundtable-sealed-abc123",
	image: "pi-roundtable-browser:1",
	dir: "/srv/job",
	script: "run.mjs",
	uid: 1000,
	gid: 1000,
	memoryMb: 1024,
	cpus: 1.5,
	pids: 512,
	lifetimeSeconds: 95,
};
const all = (args: string[], flag: string) =>
	args.flatMap((arg, i) => (args[i - 1] === flag ? [arg] : []));

let home = "";
let job = "";
beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "sealed-test-"));
	job = mkdtempSync(join(tmpdir(), "sealed-job-"));
	writeFileSync(join(job, "run.mjs"), "");
});
afterEach(() => {
	rmSync(home, { recursive: true, force: true });
	rmSync(job, { recursive: true, force: true });
});

/** A `docker` that logs its arguments and answers by script, so nothing needs a daemon. */
function fakeDocker(script: string) {
	const log = join(home, "log");
	const binary = join(home, "docker");
	writeFileSync(binary, `#!/bin/sh\necho "$*" >> "${log}"\n${script}\n`);
	chmodSync(binary, 0o755);
	const calls = () =>
		existsSync(log) ? readFileSync(log, "utf8").trim().split("\n") : [];
	return {
		calls,
		browser: (more: SealedBrowserOptions = {}) =>
			sealedBrowser({ binary, user: { uid: 1000, gid: 1000 }, ...more }),
	};
}
const run = (
	browser: ReturnType<typeof sealedBrowser>,
	more: Partial<SealedJob> = {},
) =>
	browser.run({
		dir: job,
		script: "run.mjs",
		signal: new AbortController().signal,
		timeoutMs: 10_000,
		maxBytes: 1_000,
		...more,
	});
const reasonOf = (work: Promise<unknown>) =>
	work.then(
		() => "none",
		(error: unknown) =>
			error instanceof SealedBrowserError ? error.reason : String(error),
	);

test("two owner slots, one per owner, releasing a slot serves the next owner first", async () => {
	const docker = fakeDocker(`if [ "$1" = run ]; then sleep 0.1; fi`);
	const browser = docker.browser();
	const events: string[] = [];
	const works = ["a1", "a2", "a3", "b1", "c1", "b2"].map((name) =>
		run(browser, {
			owner: `private-${name[0]}`,
			onQueue: (waiting: boolean) =>
				events.push(name + (waiting ? " waits" : " starts")),
		}).then(() => events.push(name + " ends")),
	);
	await Promise.all(works);
	expect(events.filter((x) => x.endsWith(" waits"))).toEqual([
		"a2 waits",
		"a3 waits",
		"c1 waits",
		"b2 waits",
	]);
	const order = events
		.filter((x) => x.endsWith(" starts"))
		.map((x) => x.slice(0, 2));
	expect(order[0]).toBe("c1");
	expect(order.indexOf("a2")).toBeLessThan(order.indexOf("a3"));
	expect(events.indexOf("a1 ends")).toBeLessThan(events.indexOf("a2 starts"));
	expect(docker.calls().join(" ")).not.toContain("private-");
});

test("the container has no network and no way out: one read-only folder, no proxy, no privileges", () => {
	const args = sealedContainerArgs(spec);
	expect(all(args, "--network")).toEqual(["none"]);
	expect(all(args, "--mount")).toEqual([
		"type=bind,src=/srv/job,dst=/job,readonly,bind-propagation=rprivate",
	]);
	expect(args).toContain("--rm");
	expect(args).toContain("--read-only");
	expect(all(args, "--cap-drop")).toEqual(["ALL"]);
	expect(all(args, "--security-opt")).toEqual(["no-new-privileges:true"]);
	expect(all(args, "--user")).toEqual(["1000:1000"]);
	expect(all(args, "--memory")).toEqual(["1024m"]);
	expect(all(args, "--memory-swap")).toEqual(["1024m"]);
	expect(all(args, "--cpus")).toEqual(["1.5"]);
	expect(all(args, "--pids-limit")).toEqual(["512"]);
	expect(all(args, "--pull")).toEqual(["never"]);
	// Docker's client adds the proxies of its own settings, at times with a password in them, to
	// every container that does not name the variable itself.
	const { HOME, ...proxies } = Object.fromEntries(
		all(args, "--env").map((one) => one.split("=")),
	);
	expect(HOME).toBe("/tmp");
	expect(Object.keys(proxies).toSorted()).toEqual(
		["ALL", "FTP", "HTTP", "HTTPS", "NO"]
			.flatMap((name) => [`${name}_PROXY`, `${name}_proxy`.toLowerCase()])
			.toSorted(),
	);
	expect(new Set(Object.values(proxies))).toEqual(new Set([""]));
	expect(
		args.filter((arg) => !/^[A-Z]+_PROXY=$/i.test(arg)).join(" "),
	).not.toMatch(
		/egress|proxy|--detach|--publish|--volume|--privileged|--cap-add|--device|--add-host/i,
	);
});

test("only the job's own script runs, and it ends by itself even when the host is gone", () => {
	const args = sealedContainerArgs(spec);
	const image = args.indexOf(spec.image);
	expect(all(args, "--entrypoint")).toEqual(["timeout"]);
	expect(args.slice(image + 1)).toEqual([
		"--signal=KILL",
		"95",
		"node",
		"/job/run.mjs",
	]);
});

test("a root user, a bad image, folder or script name are refused", () => {
	for (const bad of [
		{ uid: 0 },
		{ gid: 0 },
		{ image: "--privileged" },
		{ image: "a b" },
		{ dir: "relative" },
		{ dir: "/srv/a,dst=/etc" },
		{ script: "../run.mjs" },
		{ script: "-e" },
		{ script: "a b.mjs" },
		{ name: "Bad Name" },
	])
		expect(() => sealedContainerArgs({ ...spec, ...bad })).toThrow(PluginError);
});

test("the check names the fix when Docker is missing or down, or the image is not built", async () => {
	await expect(
		sealedBrowser({ binary: "/nonexistent/docker" }).check(),
	).rejects.toThrow(
		/the sealed browser needs Docker.*Install Docker and start its daemon.*sealedBrowser\(\{ binary \}\)/s,
	);
	const down = fakeDocker(
		'echo "Cannot connect to the Docker daemon" >&2; exit 1',
	);
	await expect(down.browser().check()).rejects.toThrow(
		/the daemon did not answer/,
	);
	const noImage = fakeDocker('case "$1" in image) exit 1;; esac');
	await expect(noImage.browser().check()).rejects.toThrow(
		`the browser image ${DEFAULT_BROWSER_IMAGE} is not built on this machine. Build it once with: ${browserImageBuildCommand()}`,
	);
	const fine = fakeDocker("exit 0");
	await fine.browser().check();
	await expect(
		fine.browser({ user: { uid: 0, gid: 0 } }).check(),
	).rejects.toThrow(/non-root/);
});

test("a run answers with what the script wrote, and removes the container", async () => {
	const docker = fakeDocker(`case "$1" in run) printf 'the answer';; esac`);
	const bytes = await run(docker.browser());
	expect(new TextDecoder().decode(bytes)).toBe("the answer");
	const [started, removed] = docker.calls();
	const name = started?.match(/--name (\S+)/)?.[1];
	expect(name).toMatch(/^pi-roundtable-sealed-[0-9a-f]{12}$/);
	expect(removed).toBe(`rm --force ${name}`);
});

test("the folder is mounted by its real path, and a missing one or a missing script never starts a container", async () => {
	const docker = fakeDocker("exit 0");
	const link = join(home, "link");
	symlinkSync(job, link);
	await run(docker.browser(), { dir: link });
	expect(docker.calls()[0]).not.toContain(link);
	const before = docker.calls().length;
	expect(
		await reasonOf(run(docker.browser(), { dir: join(home, "gone") })),
	).toContain("gone");
	expect(
		await reasonOf(run(docker.browser(), { script: "gone.mjs" })),
	).toContain("gone.mjs");
	expect(docker.calls()).toHaveLength(before);
});

test("each way to fail has its own reason, and every one removes the container", async () => {
	const cases: [string, string][] = [
		[`echo "TypeError: boom" >&2; exit 1`, "script"],
		[`echo "Unable to find image" >&2; exit 125`, "image"],
		[`echo "Cannot connect to the Docker daemon" >&2; exit 125`, "docker"],
		["exit 137", "timeout"],
		["exec sleep 20", "timeout"],
		["yes | head -c 5000", "output"],
	];
	for (const [script, reason] of cases) {
		const docker = fakeDocker(`case "$1" in run) ${script};; esac`);
		const before = docker.calls().length;
		expect([
			script,
			await reasonOf(run(docker.browser(), { timeoutMs: 1_500 })),
		]).toEqual([script, reason]);
		expect(docker.calls().slice(before).at(-1)).toMatch(
			/^rm --force pi-roundtable-sealed-/,
		);
	}
});

test("a failing script is told by the end of its own complaint", async () => {
	const docker = fakeDocker(
		`case "$1" in run) echo "first line" >&2; echo "TypeError: boom" >&2; exit 1;; esac`,
	);
	await expect(run(docker.browser())).rejects.toThrow(/TypeError: boom/);
});

test("aborting ends the run with the reason given, and removes the container", async () => {
	const docker = fakeDocker('case "$1" in run) exec sleep 20;; esac');
	const stop = new AbortController();
	const running = run(docker.browser(), { signal: stop.signal });
	setTimeout(() => stop.abort(new Error("he pressed stop")), 200);
	await expect(running).rejects.toThrow("he pressed stop");
	expect(docker.calls().at(-1)).toMatch(/^rm --force pi-roundtable-sealed-/);
});

test("a container the daemon made after the run was aborted is removed as well", async () => {
	const docker = fakeDocker(
		`case "$1" in run) exec sleep 20;; rm) mkdir "${home}/asked" 2>/dev/null && { echo "Error: No such container: x" >&2; exit 1; };; esac`,
	);
	const stop = new AbortController();
	const running = run(docker.browser(), { signal: stop.signal });
	setTimeout(() => stop.abort(new Error("stop")), 200);
	await expect(running).rejects.toThrow("stop");
	expect(docker.calls().filter((call) => call.startsWith("rm"))).toHaveLength(
		2,
	);
});

test("one run at a time: the next waits, and one that is aborted while waiting never starts", async () => {
	const docker = fakeDocker(
		`case "$1" in run) mkdir "${home}/busy" || exit 9; sleep 0.3; rmdir "${home}/busy"; printf ok;; esac`,
	);
	const browser = docker.browser();
	const stop = new AbortController();
	const first = run(browser);
	const waiting = run(browser, { signal: stop.signal });
	const last = run(browser);
	stop.abort(new Error("not any more"));
	await expect(waiting).rejects.toThrow("not any more");
	expect((await first).byteLength).toBe(2);
	expect((await last).byteLength).toBe(2);
	expect(docker.calls().filter((call) => call.startsWith("run"))).toHaveLength(
		2,
	);
});

test("a run takes at most the wall limit, whatever the job asks for", async () => {
	const docker = fakeDocker("exit 0");
	await run(docker.browser(), { timeoutMs: 3_600_000 });
	expect(docker.calls()[0]).toContain("timeout");
	expect(docker.calls()[0]).toContain("--signal=KILL 95 node /job/run.mjs");
});

test("a container that could not be removed is told, not hidden", async () => {
	const docker = fakeDocker(
		'case "$1" in run) printf ok;; rm) echo "daemon is gone" >&2; exit 1;; esac',
	);
	await expect(run(docker.browser())).rejects.toThrow(
		/was not removed \(daemon is gone\).*rm --force pi-roundtable-sealed-/,
	);
});
