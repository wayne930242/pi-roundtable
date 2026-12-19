import { existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { AgentError, scrubDiagnostic } from "pi-roundtable/kit";
import type { GitRunner } from "./git-run.ts";
import {
	type Integration,
	type RepoState,
	WORKTREES_DIR,
	type WorkerTree,
} from "./repo-types.ts";

const statusArgs = ["status", "--porcelain", "--untracked-files=all"];

function failure(error: unknown): string {
	return error instanceof AgentError
		? error.message
		: "could not verify the worker worktree on the host";
}

/** The worker worktrees under one shelf: cut from a clone, integrated back, removed. */
export class WorkerTrees {
	readonly #shelfDir: string;
	readonly #dirOf: (repo: string) => string;
	readonly #runner: GitRunner;
	/** A later task may reuse both the branch name and the directory. */
	readonly #created = new WeakMap<WorkerTree, bigint>();
	/** The last change to each clone's worktrees, which the next waits for. */
	readonly #changing = new Map<string, Promise<unknown>>();

	constructor(
		shelfDir: string,
		dirOf: (repo: string) => string,
		runner: GitRunner,
	) {
		this.#shelfDir = shelfDir;
		this.#dirOf = dirOf;
		this.#runner = runner;
	}

	/**
	 * Cuts a worktree for coding job `id` from the clone's HEAD, on a fresh branch `worker/<id>`
	 * (with a suffix when an earlier run kept one of that name), under `<shelf>/.worktrees/`.
	 */
	async add(repo: string, id: number): Promise<WorkerTree> {
		const clone = this.#dirOf(repo);
		const base = await this.#runner.git(clone, "rev-parse", "HEAD");
		const parent = join(this.#shelfDir, WORKTREES_DIR, repo);
		mkdirSync(parent, { recursive: true });
		const rel = relative(realpathSync(this.#shelfDir), realpathSync(parent));
		if (rel.startsWith("..") || isAbsolute(rel))
			throw new AgentError("The worktree folder escapes the shelf.");
		for (let attempt = 1; ; attempt++) {
			const name = attempt === 1 ? `${id}` : `${id}-${attempt}`;
			const branch = `worker/${name}`;
			const dir = join(parent, name);
			const taken =
				existsSync(dir) ||
				(
					await this.#runner.run([
						"git",
						"-C",
						clone,
						"rev-parse",
						"--verify",
						"--quiet",
						`refs/heads/${branch}`,
					])
				).code === 0;
			if (taken) continue;
			await this.#alone(clone, () =>
				this.#runner.git(
					clone,
					"worktree",
					"add",
					"--quiet",
					"-b",
					branch,
					dir,
					base,
				),
			);
			const tree = Object.freeze({
				repo,
				dir: realpathSync(dir),
				branch,
				base,
			});
			this.#created.set(tree, statSync(tree.dir, { bigint: true }).ino);
			return tree;
		}
	}

	/**
	 * Rebases the worker's branch onto the clone's current HEAD inside its worktree and
	 * fast-forwards the clone, then removes the worktree and branch. The clone is never left
	 * mid-rebase: a conflict aborts the rebase in the worktree and keeps both. A clone or worktree
	 * with uncommitted changes is not touched. The caller serializes integrations of one clone.
	 */
	async integrate(tree: WorkerTree): Promise<Integration> {
		try {
			return await this.#integrate(tree);
		} catch (error) {
			return {
				status: "refused",
				branch: tree.branch,
				dir: tree.dir,
				reason: failure(error),
			};
		}
	}

	async #integrate(tree: WorkerTree): Promise<Integration> {
		const clone = this.#dirOf(tree.repo);
		const kept = { branch: tree.branch, dir: tree.dir };
		const dirty = await this.#runner.git(clone, ...statusArgs);
		if (dirty)
			return {
				status: "refused",
				...kept,
				reason: `the clone has uncommitted changes, so it was left as it is:\n${dirty}`,
			};
		const tip = await this.#tip(tree);
		const treeDir = tree.dir;
		const treeDirty = await this.#runner.git(treeDir, ...statusArgs);
		if (treeDirty)
			return {
				status: "refused",
				...kept,
				reason: `the worker left uncommitted changes in its worktree:\n${treeDirty}`,
			};
		const head = await this.#runner.git(clone, "rev-parse", "HEAD");
		const ahead = await this.#runner.git(
			clone,
			"rev-list",
			"--count",
			`${head}..${tip}`,
		);
		if (ahead === "0") return this.#finish(tree, tip, { status: "nothing" });
		const rebase = await this.#runner.run([
			"git",
			"-C",
			treeDir,
			"rebase",
			"--quiet",
			head,
		]);
		if (rebase.code !== 0) {
			const conflicted = await this.#runner.run([
				"git",
				"-C",
				treeDir,
				"diff",
				"--name-only",
				"--diff-filter=U",
			]);
			await this.#runner.run(["git", "-C", treeDir, "rebase", "--abort"]);
			return {
				status: "conflict",
				...kept,
				files: conflicted.out ? conflicted.out.split("\n") : [],
			};
		}
		// Merge the inspected commit, not a branch name another writer can advance.
		const rebased = await this.#tip(tree);
		const log = await this.#runner.git(
			clone,
			"log",
			"--format=%h %s",
			"--abbrev=12",
			`${head}..${rebased}`,
		);
		const merge = await this.#runner.run([
			"git",
			"-C",
			clone,
			"merge",
			"--ff-only",
			"--quiet",
			rebased,
		]);
		if (merge.code !== 0)
			return {
				status: "refused",
				...kept,
				reason: `the clone could not fast-forward to the branch: ${scrubDiagnostic(merge.err, this.#runner.diagnosticChars) || `exit ${merge.code}`}`,
			};
		return this.#finish(tree, rebased, {
			status: "merged",
			branch: tree.branch,
			commits: log ? log.split("\n") : [],
		});
	}

	/** A worker worktree's state, as `state` reads a clone's. */
	async state(tree: WorkerTree): Promise<RepoState> {
		const dir = this.#treeDir(tree);
		const status = await this.#runner.git(dir, ...statusArgs);
		return {
			branch: await this.#runner.git(dir, "rev-parse", "--abbrev-ref", "HEAD"),
			head: await this.#runner.git(dir, "rev-parse", "--short=12", "HEAD"),
			uncommitted: status ? status.split("\n") : [],
		};
	}

	/** `<short sha> <subject>` of each commit on the worker's branch after its base, newest first. */
	async commits(tree: WorkerTree): Promise<string[]> {
		const log = await this.#runner.git(
			this.#treeDir(tree),
			"log",
			"--format=%h %s",
			"--abbrev=12",
			`${tree.base}..HEAD`,
		);
		return log ? log.split("\n") : [];
	}

	/** Direct cleanup has no merge receipt: only the original base is disposable. */
	async remove(tree: WorkerTree): Promise<void> {
		if (!existsSync(tree.dir)) return;
		await this.#remove(tree, tree.base);
	}

	async #finish(
		tree: WorkerTree,
		tip: string,
		result: Extract<Integration, { status: "merged" | "nothing" }>,
	): Promise<Integration> {
		try {
			await this.#remove(tree, tip);
			return result;
		} catch (error) {
			const reason = failure(error);
			const dir = existsSync(tree.dir) ? tree.dir : undefined;
			if (dir && result.status === "nothing")
				return { status: "refused", branch: tree.branch, dir, reason };
			// A fast-forward is final even when Git declines the subsequent cleanup.
			return {
				...result,
				cleanup: { branch: tree.branch, ...(dir ? { dir } : {}), reason },
			};
		}
	}

	async #tip(tree: WorkerTree): Promise<string> {
		const dir = this.#treeDir(tree);
		if (this.#created.get(tree) !== statSync(dir, { bigint: true }).ino)
			throw new AgentError(
				"the worker worktree was replaced or belongs to another shelf",
			);
		const ref = await this.#runner.git(dir, "symbolic-ref", "HEAD");
		if (ref !== `refs/heads/${tree.branch}`)
			throw new AgentError(`the worker worktree switched to ${ref}`);
		return this.#runner.git(dir, "rev-parse", "--verify", "HEAD");
	}

	async #remove(tree: WorkerTree, expected: string): Promise<void> {
		const clone = this.#dirOf(tree.repo);
		await this.#alone(clone, async () => {
			if ((await this.#tip(tree)) !== expected)
				throw new AgentError("the worker branch moved before cleanup");
			const dirty = await this.#runner.git(tree.dir, ...statusArgs);
			if (dirty)
				throw new AgentError(`the worktree has uncommitted changes:\n${dirty}`);
			await this.#runner.git(
				clone,
				"merge-base",
				"--is-ancestor",
				expected,
				"HEAD",
			);
			// Worktree remove runs its own final status. Without -c, it can silently
			// discard files created since our check when status hides untracked files.
			const removal = await this.#runner.run([
				"git",
				"-C",
				clone,
				"-c",
				"status.showUntrackedFiles=all",
				"worktree",
				"remove",
				tree.dir,
			]);
			if (removal.code !== 0 || existsSync(tree.dir))
				throw new AgentError(
					`git worktree remove failed: ${scrubDiagnostic(removal.err, this.#runner.diagnosticChars) || `exit ${removal.code}`}`,
				);
			this.#created.delete(tree);
			const ref = `refs/heads/${tree.branch}`;
			const linked = await this.#runner.git(
				clone,
				"worktree",
				"list",
				"--porcelain",
			);
			// Git before 2.36 lacks list -z. Match complete branch lines, never paths.
			if (linked.split("\n").includes(`branch ${ref}`))
				throw new AgentError("the worker branch is checked out elsewhere");
			// Compare and delete atomically: a new commit during removal must survive.
			await this.#runner.git(
				clone,
				"update-ref",
				"--no-deref",
				"-d",
				ref,
				expected,
			);
		});
	}

	/**
	 * Runs a change to a clone's worktrees after the one before it. Git lists every linked
	 * worktree while it adds, removes or prunes one, and fails on a folder another such call is
	 * still writing (`failed to read .git/worktrees/1/commondir`), so two workers starting at
	 * once, or one starting as another's branch is removed, cannot each go ahead alone.
	 */
	async #alone<T>(clone: string, change: () => Promise<T>): Promise<T> {
		const previous = this.#changing.get(clone) ?? Promise.resolve();
		const mine = previous.catch(() => {}).then(change);
		this.#changing.set(clone, mine);
		try {
			return await mine;
		} finally {
			if (this.#changing.get(clone) === mine) this.#changing.delete(clone);
		}
	}

	/** A worktree path, refused unless it lies in this repository's worktree folder. */
	#treeDir(tree: WorkerTree): string {
		const parent = resolve(this.#shelfDir, WORKTREES_DIR, tree.repo);
		const path = realpathSync(tree.dir);
		const root = existsSync(parent) ? realpathSync(parent) : parent;
		const rel = relative(root, path);
		if (!rel || rel.startsWith("..") || isAbsolute(rel) || rel.includes("/"))
			throw new AgentError(
				"The worktree lies outside the shelf's worktree folder.",
			);
		return path;
	}
}
