import type { SQL } from "bun";
import type { CompletionImage } from "pi-roundtable";
import type { SpaceChecker } from "../../options-types.ts";
import type { PageLook } from "../../page-colors.ts";
import type { BuildStep } from "../api-types.ts";
import { CheckerBroken, checkPage } from "../check/check-page.ts";
import type { CheckFailure, CheckReport, CheckStep } from "../check/types.ts";
import { hashOfCode } from "../code.ts";
import type { FrameCode } from "../frame/document.ts";
import { partInput } from "../part-input.ts";
import type { Id, SpaceDef } from "../types.ts";
import { askModel, type ModelHost } from "./ask-model.ts";
import { changesOf } from "./changes.ts";
import { readCode, type Written } from "./code.ts";
import {
	CODE_INSTRUCTIONS,
	type CodeRetry,
	codeMessageOf,
} from "./code-prompt.ts";
import { elementsOf } from "./fitness.ts";
import { BUILDER } from "./limits.ts";
import { PlanError, type Planned, type Scope } from "./plan.ts";
import { UNWRITTEN } from "./reply.ts";
import { type CustomPart, customIn, untried } from "./untried.ts";
import type { World } from "./world.ts";

/** A custom part that passed the check in the sealed browser, just as it will stand. */
export interface TriedPart extends Written {
	el: Id;
	hash: string;
}
/** Only a passed check puts a part here, so nothing else can claim that it was tried. */
const passed = new WeakMap<TriedPart, string>();
export const wasTried = (part: TriedPart, def: SpaceDef): boolean =>
	passed.has(part) && passed.get(part) === partInput(def, part.el);

/** The definition with the code that each of these parts got. */
export function withCode(
	def: SpaceDef,
	parts: readonly Pick<TriedPart, "el" | "hash">[],
): SpaceDef {
	const hashes = new Map(parts.map(({ el, hash }) => [el, hash]));
	return {
		...def,
		pages: def.pages.map((page) => ({
			...page,
			els: Object.fromEntries(
				Object.entries(page.els).map(([id, el]) => {
					const code = hashes.get(id);
					return [id, code ? { ...el, props: { ...el.props, code } } : el];
				}),
			),
		})),
	};
}

interface CodeHost extends ModelHost {
	sql: SQL;
	scope: Scope;
	onQueue(waiting: boolean): void;
	check: { browser: SpaceChecker; built: string; look: PageLook };
	locale: string | undefined;
	/** Says which step it is at, once it is at another one. */
	at(step: BuildStep): Promise<void>;
	/** What became of the check of a page. It holds no word that a model or a part wrote. */
	told(
		page: Id,
		of: {
			failed?: string[];
			parts?: Id[];
			skipped?: "slow";
			loads?: number;
			ms?: number;
			broken?: true;
			/** What the browser itself says is missing. */
			fix?: string;
		},
	): void;
}

/**
 * The custom parts of one build: writes their code, tries every page the plan touches, and has
 * repaired what failed. Nothing of it is kept anywhere before the swap, and what it hands to the
 * swap has passed.
 */
export class CustomBuild {
	/** The code of each part that is not live as it stands, by its element. */
	readonly #written = new Map<Id, Written & { hash: string }>();
	/** How often an answer for a part may still be no such part. */
	readonly #left = new Map<Id, number>();
	readonly #parts: CustomPart[];
	readonly tried: TriedPart[] = [];

	constructor(
		private readonly plan: Planned,
		private readonly live: SpaceDef | undefined,
		private readonly world: World,
		private readonly request: string,
		private readonly host: CodeHost,
	) {
		this.#parts = untried(plan.def, live);
	}

	/** Every part that has words of the plan about it, one call each. */
	async write(): Promise<void> {
		// Before anything is spent on code that nothing could try.
		try {
			await this.host.check.browser.check();
		} catch (error) {
			this.host.told(this.plan.show, {
				broken: true,
				fix: error instanceof Error ? error.message : `${error}`,
			});
			throw new PlanError("no_tester");
		}
		for (const part of this.#parts)
			if (this.#brief(part.el)) await this.#write(part);
	}
	#brief(el: Id) {
		const { custom = {} } = this.plan;
		return Object.hasOwn(custom, el) ? custom[el] : undefined;
	}

	/** Asks until the answer is a part, and takes that for its code. */
	async #write(
		part: CustomPart,
		failed?: { failures: CheckFailure[]; picture: string | undefined },
	): Promise<void> {
		const { plan, world, request, host } = this;
		const { el } = part;
		const brief = this.#brief(el);
		if (!brief) throw new Error("nothing says what this part is to do");
		const was = this.#written.get(el);
		const live = this.live && elementsOf(this.live).get(el);
		const known =
			live?.type === "Custom"
				? await this.#kept(`${live.props.code}`)
				: undefined;
		let retry: CodeRetry | undefined =
			failed && was ? { written: was, failures: failed.failures } : undefined;
		const image: CompletionImage | undefined = failed?.picture
			? { mimeType: "image/png", data: Buffer.from(failed.picture, "base64") }
			: undefined;
		for (;;) {
			const text = codeMessageOf(
				{
					request,
					part,
					brief,
					def: plan.def,
					sources: world.sources,
					locale: host.locale,
					live: known?.code,
				},
				retry,
			);
			const answer = await askModel(
				{ system: CODE_INSTRUCTIONS, text, image },
				host,
			);
			const read = readCode(answer, part.props, plan.def);
			if (read.ok) {
				const { written } = read;
				this.#written.set(el, { ...written, hash: hashOfCode(written.code) });
				return;
			}
			const left = this.#left.get(el) ?? BUILDER.reshapes;
			if (!left) throw new PlanError("no_idea");
			this.#left.set(el, left - 1);
			retry = { answer, wrong: read.wrong };
		}
	}

	/** The owner's code under this hash, with its test. */
	async #kept(hash: string): Promise<Written | undefined> {
		const { sql, scope } = this.host;
		const [row]: (FrameCode & { tests: CheckStep[] })[] =
			await sql`SELECT html, css, js, tests FROM web_space_code
			WHERE team_id = ${scope.team} AND owner_id = ${scope.owner} AND hash = ${hash}`;
		if (!row) return undefined;
		const { tests, ...code } = row;
		return { code, tests };
	}

	/** Tries every page the plan touches, those with new parts first, and repairs what it wrote. */
	async try(): Promise<void> {
		const { plan, live, host } = this;
		for (const { el, props } of this.#parts) {
			if (this.#written.has(el)) continue;
			// The same code under another declaration: it has a test already.
			const kept =
				props.code === UNWRITTEN ? undefined : await this.#kept(props.code);
			if (!kept || !kept.tests.length) throw new PlanError("no_tester");
			const read = readCode(
				JSON.stringify({ ...kept.code, tests: kept.tests }),
				props,
				plan.def,
			);
			if (!read.ok) throw new PlanError("unfit");
			this.#written.set(el, { ...read.written, hash: props.code });
		}
		const touched = live
			? changesOf(plan.def, live, plan.show).pages
			: plan.def.pages.map(({ id }) => id);
		const mine = (page: Id) => this.#parts.filter((part) => part.page === page);
		// A definition can change what the code receives without changing the drawing.
		const pages = [
			...new Set([...touched, ...this.#parts.map(({ page }) => page)]),
		].toSorted((a, b) => Number(!mine(a).length) - Number(!mine(b).length));
		let repairs = BUILDER.rounds;
		for (const page of pages) {
			const parts = mine(page);
			for (;;) {
				const report = await this.#tryPage(page, parts);
				if (!report?.failures.length) break;
				const failing = parts.filter(({ el }) =>
					report.failures.some(({ part }) => part === el),
				);
				// Only code can be repaired: the rest is what he said yes to.
				const beyond =
					!failing.every(({ el }) => this.#brief(el)) ||
					report.failures.some(
						({ part }) => !failing.some(({ el }) => el === part),
					);
				if (beyond || !repairs) throw new PlanError("not_working");
				repairs -= 1;
				await host.at("write");
				for (const part of failing)
					await this.#write(part, {
						failures: report.failures.filter((one) => one.part === part.el),
						picture:
							report.failures[0]?.part === part.el ? report.picture : undefined,
					});
				await host.at("try");
			}
			for (const { el } of parts) {
				const written = this.#written.get(el);
				const input = partInput(plan.def, el);
				if (!written || !input)
					throw new Error("a part without code was tried");
				const one = Object.freeze({ ...written, el });
				passed.set(one, input);
				this.tried.push(one);
			}
		}
	}

	/** Undefined for a page of ready parts that could not be tried: those are the host's own. */
	async #tryPage(
		page: Id,
		parts: readonly CustomPart[],
	): Promise<CheckReport | undefined> {
		const { plan, world, host } = this;
		const { check, locale, signal } = host;
		const def = withCode(
			plan.def,
			[...this.#written].map(([el, { hash }]) => ({ el, hash })),
		);
		const codes = new Map<string, FrameCode>();
		for (const { el, props } of customIn(def).filter(
			(one) => one.page === page,
		)) {
			const written = this.#written.get(el) ?? (await this.#kept(props.code));
			if (written) codes.set(props.code, written.code);
		}
		try {
			const report = await checkPage(
				{
					space: {
						id: crypto.randomUUID(),
						name: plan.name,
						cloth: plan.cloth,
						def,
						page,
						sources: world.sources,
						look: check.look,
						...(locale !== undefined && { locale }),
					},
					parts: parts.map(({ el }) => ({
						el,
						steps: this.#written.get(el)?.tests ?? [],
					})),
					codes,
				},
				{
					checker: check.browser,
					built: check.built,
					signal,
					owner: JSON.stringify([host.scope.team, host.scope.owner]),
					onQueue: host.onQueue,
				},
			);
			const { failures, loads, ms } = report;
			if (
				!parts.length &&
				failures.length &&
				failures.every((one) => one.check === "slow")
			) {
				host.told(page, { loads, ms, skipped: "slow" });
				return undefined;
			}
			host.told(page, {
				loads,
				ms,
				...(failures.length && {
					failed: [...new Set(failures.map(({ check }) => check))],
					parts: [...new Set(failures.flatMap(({ part }) => part ?? []))],
				}),
			});
			return report;
		} catch (error) {
			if (!(error instanceof CheckerBroken)) throw error;
			host.told(page, { broken: true });
			if (parts.length) throw new PlanError("no_tester");
			return undefined;
		}
	}
}
