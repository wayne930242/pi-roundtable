import { AGENTS } from "pi-roundtable";
import { builderHost } from "./builder-host.ts";

/** A second process gets a real independent knight cache, queue and helper registry. */
export async function peerHost(team: string, bare: boolean) {
	const host = await builderHost({ team, ...(bare ? { spaces: null } : {}) });
	const { team: agents } = host.services.get(AGENTS);
	const done = Promise.withResolvers<void>();
	const reply = () =>
		process.send?.(
			host.turns.filter((t) => t.text.startsWith("(Report of")).length,
		);
	const command = async (message: unknown) => {
		if (message === "stop") {
			done.resolve();
			return;
		}
		if (message === "sweep") {
			if (
				!("sweepHelperJobs" in agents) ||
				typeof agents.sweepHelperJobs !== "function"
			)
				throw new Error("Missing job sweep");
			await agents.sweepHelperJobs();
		}
		reply();
	};
	process.on("message", command);
	process.once("disconnect", done.resolve);
	reply();
	try {
		await done.promise;
	} finally {
		process.off("message", command);
		await host.stop();
	}
}

export async function startPeer(file: string, team: string, bare = false) {
	let response = Promise.withResolvers<number>();
	const p = Bun.spawn(
		[process.execPath, "test", file, "-t", "a peer watching helper jobs"],
		{
			env: {
				...process.env,
				ROUNDTABLE_HELPER_PEER: JSON.stringify({ team, bare }),
			},
			ipc(n) {
				if (typeof n === "number") response.resolve(n);
			},
			stderr: "inherit",
			stdout: "ignore",
		},
	);
	const send = (message: string) => {
		response = Promise.withResolvers<number>();
		p.send(message);
		return response.promise;
	};
	void p.exited.then(() =>
		response.reject(new Error("Peer exited before replying")),
	);
	try {
		await response.promise;
	} catch (error) {
		p.kill();
		await p.exited;
		throw error;
	}
	return {
		sweep: () => send("sweep"),
		reports: () => send("reports"),
		async stop() {
			p.send("stop");
			if ((await p.exited) !== 0) throw new Error("Peer failed");
		},
	};
}
