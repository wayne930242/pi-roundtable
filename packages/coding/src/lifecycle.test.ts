import { afterEach, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HoldCheck } from "pi-roundtable";
import { holdChain, shellHoldRuleFor } from "pi-roundtable/kit";
import type { CodingJob } from "./coding-desk.ts";
import { PiCodingWorker } from "./pi-coding-worker.ts";
import { hostStopping } from "./task-control.ts";
import { until } from "./testing/until.ts";
import { CodingWorkerFailure } from "./worker-failure.ts";

const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "coding-process-"));
	dirs.push(dir);
	const repoDir = join(dir, "repo");
	const agentDir = join(dir, "login");
	mkdirSync(repoDir);
	mkdirSync(agentDir);
	const worker = new PiCodingWorker({
		agentDir,
		packages: [
			fileURLToPath(new URL("./testing/faux-provider.ts", import.meta.url)),
		],
	});
	const job: CodingJob & { dir: string } = {
		id: 1,
		repo: "sample/project",
		task: "Check the process",
		channel: "test:room",
		model: "faux/worker",
		thinking: "off",
		skillFiles: [],
		startedAt: new Date(),
		startHead: "",
		dir: repoDir,
	};
	return { worker, job, repoDir, agentDir };
}
function running(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

test("aborting a real worker during its approval card kills the child process", async () => {
	const { worker, job, repoDir } = fixture();
	const controller = new AbortController();
	let started = () => {};
	const waiting = new Promise<void>((resolve) => {
		started = resolve;
	});
	const result = worker.run(job, controller.signal, async () => {
		started();
		return new Promise(() => {});
	});
	await waiting;
	const pid = Number(readFileSync(join(repoDir, "worker.pid"), "utf8"));
	expect(running(pid)).toBe(true);
	controller.abort();
	await expect(result).rejects.toThrow("stopped");
	expect(running(pid)).toBe(false);
}, 30_000);

test("stopping a real worker for the host's shutdown lets it save its tracked changes in a wip commit before it ends", async () => {
	const { worker, job, repoDir } = fixture();
	const git = (...args: string[]) =>
		Bun.spawnSync(["git", "-C", repoDir, ...args], {
			env: {
				...process.env,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			},
		});
	git("init", "--initial-branch=main");
	git("config", "user.name", "Test User");
	git("config", "user.email", "test@example.invalid");
	writeFileSync(join(repoDir, "work.txt"), "start\n");
	git("add", "work.txt");
	git("commit", "-m", "Start");
	const controller = new AbortController();
	let started = () => {};
	const waiting = new Promise<void>((resolve) => {
		started = resolve;
	});
	const result = worker.run(job, controller.signal, async () => {
		started();
		return new Promise(() => {});
	});
	await waiting;
	writeFileSync(join(repoDir, "work.txt"), "start\npartial\n");
	controller.abort(hostStopping);
	await expect(result).rejects.toThrow("stopped");
	const subjects = git("log", "--format=%s").stdout.toString().trim();
	expect(subjects.split("\n")[0]).toStartWith("wip:");
	expect(git("status", "--porcelain", "-uno").stdout.toString()).toBe("");
	const pid = Number(readFileSync(join(repoDir, "worker.pid"), "utf8"));
	expect(running(pid)).toBe(false);
});

test("a worker that gets SIGTERM from outside the desk reports a stopped failure after its wip commit", async () => {
	const { worker, job, repoDir } = fixture();
	const git = (...args: string[]) =>
		Bun.spawnSync(["git", "-C", repoDir, ...args], {
			env: {
				...process.env,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			},
		});
	git("init", "--initial-branch=main");
	git("config", "user.name", "Test User");
	git("config", "user.email", "test@example.invalid");
	writeFileSync(join(repoDir, "work.txt"), "start\n");
	git("add", "work.txt");
	git("commit", "-m", "Start");
	const controller = new AbortController();
	let started = () => {};
	const waiting = new Promise<void>((resolve) => {
		started = resolve;
	});
	const result = worker.run(job, controller.signal, async () => {
		started();
		return new Promise(() => {});
	});
	const settled = result.then(
		() => undefined,
		(error: unknown) => error,
	);
	await waiting;
	writeFileSync(join(repoDir, "work.txt"), "start\npartial\n");
	process.kill(
		Number(readFileSync(join(repoDir, "worker.pid"), "utf8")),
		"SIGTERM",
	);
	const error = await settled;
	expect(controller.signal.aborted).toBe(false);
	expect(error).toBeInstanceOf(CodingWorkerFailure);
	expect((error as CodingWorkerFailure).category).toBe("stopped");
});

test("a cancel or a timeout kills a real worker at once and leaves no wip commit", async () => {
	const { worker, job, repoDir } = fixture();
	const git = (...args: string[]) =>
		Bun.spawnSync(["git", "-C", repoDir, ...args], {
			env: {
				...process.env,
				GIT_CONFIG_NOSYSTEM: "1",
				GIT_CONFIG_GLOBAL: "/dev/null",
			},
		});
	git("init", "--initial-branch=main");
	git("config", "user.name", "Test User");
	git("config", "user.email", "test@example.invalid");
	writeFileSync(join(repoDir, "work.txt"), "start\n");
	git("add", "work.txt");
	git("commit", "-m", "Start");
	const controller = new AbortController();
	let started = () => {};
	const waiting = new Promise<void>((resolve) => {
		started = resolve;
	});
	const result = worker.run(job, controller.signal, async () => {
		started();
		return new Promise(() => {});
	});
	await waiting;
	writeFileSync(join(repoDir, "work.txt"), "start\npartial\n");
	controller.abort();
	await expect(result).rejects.toThrow("stopped");
	const subjects = git("log", "--format=%s").stdout.toString().trim();
	expect(subjects).toBe("Start");
	expect(git("status", "--porcelain", "-uno").stdout.toString()).toContain(
		"work.txt",
	);
	const pid = Number(readFileSync(join(repoDir, "worker.pid"), "utf8"));
	expect(running(pid)).toBe(false);
});

test("normal worker completion cleans up shell descendants in its process group", async () => {
	const { worker, job, repoDir } = fixture();
	writeFileSync(join(repoDir, "start-descendant"), "start");
	await worker.run(job, AbortSignal.timeout(10_000), async () => "held");
	const pid = Number(readFileSync(join(repoDir, "descendant.pid"), "utf8"));
	await until(() => !running(pid), "the terminated orphan is reaped");
	expect(running(pid)).toBe(false);
}, 30_000);

test("worker configuration failures return a credential-free exit category", async () => {
	const { worker, job, repoDir } = fixture();
	let failure: unknown;
	try {
		await worker.run(
			{ ...job, model: "faux/missing" },
			AbortSignal.timeout(10_000),
			async () => "held",
		);
	} catch (error) {
		failure = error;
	}
	expect(failure).toBeInstanceOf(CodingWorkerFailure);
	if (failure instanceof CodingWorkerFailure) {
		expect(failure.category).toBe("exit");
		expect(failure.exitCode).toBe(1);
		expect(failure.message).not.toContain("auth.json");
		// The worker's own reason reaches the report, not the generic exit text.
		expect(failure.message).toBe(
			"model faux/missing is not available on this host",
		);
	}
	const pid = Number(readFileSync(join(repoDir, "worker.pid"), "utf8"));
	expect(running(pid)).toBe(false);
}, 30_000);

test("worker standing context includes regular repo instructions, not parent or symlinked instructions", async () => {
	const { worker, job, repoDir } = fixture();
	const outside = join(repoDir, "..", "AGENTS.md");
	const inside = join(repoDir, "AGENTS.md");
	writeFileSync(outside, "EXTERNAL_CONTEXT_CANARY");
	symlinkSync(outside, inside);
	const first = await worker.run(
		job,
		AbortSignal.timeout(10_000),
		async () => "held",
	);
	expect(first).toContain("externalContext=false");
	rmSync(inside);
	writeFileSync(inside, "REPO_CONTEXT_CANARY");
	const second = await worker.run(
		job,
		AbortSignal.timeout(10_000),
		async () => "held",
	);
	expect(second).toContain("externalContext=false");
	expect(second).toContain("repoContext=true");
}, 30_000);

test("trusted host prompt and workspace carry into the process without bypassing private hold policy", async () => {
	const { job, repoDir, agentDir } = fixture();
	const workspace = realpathSync(join(repoDir, ".."));
	const seen: string[] = [];
	let reviewed = 0;
	const worker = new PiCodingWorker({
		agentDir,
		workspace,
		prompt: () => "HOST_PROMPT_CANARY: carry the host's approved contract.",
		packages: [
			fileURLToPath(new URL("./testing/faux-provider.ts", import.meta.url)),
		],
		holds: (tool, _input, scope) => {
			seen.push(`${tool}: ${scope.workspace}`);
			return "Host private action";
		},
	});
	const report = await worker.run(
		{
			...job,
			thread: {
				id: "progress",
				channel: "test:thread",
				mention: "#progress",
				post: async () => {
					throw new Error("Host thread handles must stay in the parent");
				},
				close: async () => {
					throw new Error("Host thread handles must stay in the parent");
				},
			},
		},
		AbortSignal.timeout(10_000),
		async (call) => {
			reviewed++;
			expect(call.action).toBe("Host private action");
			return "held";
		},
	);
	expect(seen).toEqual([`write: ${workspace}`]);
	expect(reviewed).toBe(1);
	expect(report).toContain("hostPrompt=true");
	expect(report).toContain("Do not retry");
	const pid = Number(readFileSync(join(repoDir, "worker.pid"), "utf8"));
	expect(running(pid)).toBe(false);
}, 30_000);

test("the worker and linked host classify the same query without dropping a third rule", async () => {
	const { job, agentDir, repoDir } = fixture();
	writeFileSync(join(repoDir, "classify-query"), "");
	const seen: (readonly string[] | undefined)[] = [];
	for (const enrolled of [false, true]) {
		const worker = new PiCodingWorker({
			agentDir,
			...(enrolled ? { bashEffects: true as const } : {}),
			packages: [
				fileURLToPath(new URL("./testing/faux-provider.ts", import.meta.url)),
			],
			holds: holdChain([
				shellHoldRuleFor(),
				{ name: "private", describe: () => "manual", yolo: "never" },
			]),
		});
		await worker.run(job, AbortSignal.timeout(10_000), async (call) => {
			seen.push(call.holdClasses);
			return "held";
		});
	}
	expect(seen).toEqual([
		["shell.disk", "private.yolo-never"],
		["shell.query", "private.yolo-never"],
	]);
});

test("a held call carries the hold classes of every check that holds it", async () => {
	const { job, agentDir } = fixture();
	const seen: (readonly string[] | undefined)[] = [];
	const run = async (holds?: HoldCheck) => {
		const worker = new PiCodingWorker({
			agentDir,
			packages: [
				fileURLToPath(new URL("./testing/faux-provider.ts", import.meta.url)),
			],
			...(holds ? { holds } : {}),
		});
		await worker.run(job, AbortSignal.timeout(10_000), async (call) => {
			seen.push(call.holdClasses);
			return "held";
		});
	};
	// The faux worker writes outside its clone, which the shell rule holds.
	await run();
	const classed: HoldCheck = Object.assign(() => "Host private action", {
		classesOf: () => ["host.private"],
	});
	await run(classed);
	await run(() => "Host action without classes");
	expect(seen).toEqual([
		["shell.write"],
		["shell.write", "host.private"],
		undefined,
	]);
}, 30_000);
