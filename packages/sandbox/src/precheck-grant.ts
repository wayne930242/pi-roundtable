import { createHash } from "node:crypto";
import type { PrecheckScriptContext } from "pi-roundtable";
import type {
	PrecheckMcpServer,
	PrecheckScriptRunnerOptions,
} from "./precheck-runner.ts";

export function grantProvider(
	options: PrecheckScriptRunnerOptions,
	maxCalls: number,
) {
	return (server: PrecheckMcpServer, tool: string) => {
		if (!server.approvalGeneration?.trim() || !server.tools.includes(tool))
			return;
		return createHash("sha256")
			.update(
				JSON.stringify([
					server.name,
					tool,
					server.url,
					server.approvalGeneration,
					options.image,
					options.entrypoint,
					maxCalls,
				]),
			)
			.digest("hex");
	};
}

/** The worker can swallow a broker refusal. Report it directly to the scheduler, even
 * if the worker finishes or times out before the host finishes checking the grant. */
export async function runGrant(
	context: PrecheckScriptContext,
	live: () => Promise<readonly PrecheckMcpServer[]>,
	provider: ReturnType<typeof grantProvider>,
) {
	const { scope, signal, tools } = context;
	const deny = () => scope?.deny();
	let checking = true;
	const stop = () => {
		if (checking) deny();
	};
	signal.addEventListener("abort", stop, { once: true });
	const servers = (
		await live().catch((error) => {
			deny();
			throw error;
		})
	).flatMap((server) => {
		const granted = server.tools.filter((name) =>
			tools.some((t) => t.server === server.name && t.tool === name),
		);
		return granted.length ? [{ ...server, tools: granted }] : [];
	});
	if (
		signal.aborted ||
		(scope &&
			tools.some(
				(t) =>
					!servers.some((s) => s.name === t.server && s.tools.includes(t.tool)),
			))
	) {
		deny();
		return;
	}
	checking = false;
	let finished = false;
	return {
		servers,
		finish() {
			finished = true;
			stop();
			signal.removeEventListener("abort", stop);
		},
		scope: {
			deny,
			async allow(name: string, tool: string, input: Record<string, unknown>) {
				checking = true;
				try {
					const selected = servers.find((s) => s.name === name);
					const fresh = (await live()).find((s) => s.name === name);
					if (
						finished ||
						signal.aborted ||
						!scope ||
						!selected ||
						!fresh?.tools.includes(tool) ||
						selected.url !== fresh.url ||
						selected.approvalGeneration !== fresh.approvalGeneration
					)
						return false;
					const allowed = await scope.allow(
						name,
						tool,
						input,
						provider(selected, tool),
					);
					return !finished && !signal.aborted && allowed;
				} finally {
					checking = false;
				}
			},
		},
	};
}
