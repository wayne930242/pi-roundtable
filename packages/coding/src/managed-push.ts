import { createHash, randomUUID } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { ManagedTool } from "pi-roundtable";
import type { CodingOptions } from "./coding-options.ts";
import type { RepoShelf } from "./repo-shelf.ts";
import type { ChangeReport } from "./repo-types.ts";

type Provider = NonNullable<CodingOptions["managedPush"]>;
const digest = (...parts: string[]) =>
	createHash("sha256").update(JSON.stringify(parts)).digest("hex");

// No Git subprocess, credential helper or remote lookup during resolution.
// File identity also distinguishes a replacement clone at the same path.
function directory(path: string) {
	const stat = lstatSync(path, { bigint: true });
	if (!stat.isDirectory()) throw new Error("Not a directory");
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}
function file(path: string) {
	const stat = lstatSync(path, { bigint: true });
	if (!stat.isFile()) throw new Error("Not a file");
	return `${stat.dev}:${stat.ino}:${stat.ctimeNs}:${stat.size}`;
}
function localState(dir: string, report: ChangeReport) {
	const { target, repo, branch, sha } = report;
	if (!/^[0-9a-f]{40}$/.test(sha) || !/^[a-zA-Z0-9_./-]+$/.test(branch)) return;
	const git = join(dir, ".git");
	const head = join(git, "HEAD");
	const state = [
		dir,
		directory(dir),
		directory(git),
		file(join(git, "config")),
		file(head),
	];
	const value = readFileSync(head, "utf8").trim();
	if (value !== sha) {
		const ref = /^ref: (refs\/heads\/[a-zA-Z0-9_./-]+)$/.exec(value)?.[1];
		if (!ref || ref.includes("..")) return;
		const path = join(git, ref);
		// Unknown layouts (including packed-only heads) need a fresh supported report.
		state.push(file(path));
		if (readFileSync(path, "utf8").trim() !== sha) return;
	}
	if (isAbsolute(target)) {
		const remote = realpathSync(target);
		const path = join(remote, "HEAD");
		state.push(remote, directory(remote), file(path));
		if (readFileSync(path, "utf8").trim() !== `ref: refs/heads/${branch}`)
			return;
	} else if (
		target !== `https://github.com/${repo}.git` &&
		target !== `https://github.com/${repo}`
	)
		return;
	return digest(...state);
}

/** A different report, even of the same head, cannot revive an old operation.
 * Neither the configured destination nor filesystem paths leave the shelf. */
export class PushPlans {
	readonly #provider: Provider;
	readonly #shelf = randomUUID();
	readonly #plans = new WeakMap<
		ChangeReport,
		{
			id: string;
			generation: string;
			state: string;
			facts: Pick<ChangeReport, "repo" | "sha" | "branch" | "target">;
		}
	>();
	constructor(provider: Provider) {
		this.#provider = provider;
	}

	remember(dir: string, report: ChangeReport) {
		try {
			const { repo, branch, sha, target } = report;
			const provider = this.#provider(repo);
			if (
				provider?.destination !== target ||
				typeof provider.generation !== "string" ||
				!provider.generation.trim()
			)
				return;
			const state = localState(dir, report);
			if (state)
				this.#plans.set(report, {
					id: randomUUID(),
					generation: provider.generation,
					state,
					facts: { repo, branch, sha, target },
				});
		} catch {
			// A legacy report does not require managed proof.
		}
	}

	resolve(dir: string, repo: string, sha: string, report?: ChangeReport) {
		if (!report || !/^[0-9a-f]{7,40}$/.test(sha)) return;
		const plan = this.#plans.get(report);
		if (!plan) return;
		const { facts } = plan;
		if (
			facts.repo !== repo ||
			report.repo !== repo ||
			!facts.sha.startsWith(sha) ||
			report.sha !== facts.sha ||
			report.target !== facts.target ||
			report.branch !== facts.branch
		)
			return;
		const proof = this.#provider(repo);
		if (
			proof?.destination !== facts.target ||
			proof.generation !== plan.generation ||
			localState(dir, report) !== plan.state
		)
			return;
		return {
			target: digest(plan.id, repo, facts.sha, facts.branch),
			provider: digest(this.#shelf, plan.generation),
		};
	}
}

export function managedPushTool(
	options: CodingOptions,
	shelf: RepoShelf,
	owned: (repo: string) => boolean,
): ManagedTool | undefined {
	const { managedPush, isOwnerRepo } = options;
	if (!managedPush) return;
	return {
		version: 1,
		bind({ input }) {
			const { repo, sha } = input;
			if (
				typeof repo !== "string" ||
				typeof sha !== "string" ||
				Object.keys(input).length !== 2 ||
				options.managedPush !== managedPush ||
				options.isOwnerRepo !== isOwnerRepo ||
				owned(repo)
			)
				return;
			return shelf.pushBinding(repo, sha);
		},
	};
}
