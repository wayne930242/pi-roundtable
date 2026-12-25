import type { Id } from "../../types.ts";
import type { Measures } from "../measures.ts";
import type { Point, Target } from "../types.ts";
import type { Tab } from "./tab.ts";
import { sleep, until } from "./tab.ts";

/** A node as a reader of the screen has it. */
export interface Heard {
	role: string;
	name: string;
	value: string;
	node: number | undefined;
	disabled: boolean;
}
interface AxNode {
	ignored: boolean;
	role?: { value?: string };
	name?: { value?: string };
	value?: { value?: unknown };
	backendDOMNodeId?: number;
	properties?: { name: string; value: { value?: unknown } }[];
}
/** What a person works with, so that it has to have a name. */
const WORKED: ReadonlySet<string> = new Set([
	"button",
	"checkbox",
	"combobox",
	"listbox",
	"menuitem",
	"radio",
	"searchbox",
	"slider",
	"spinbutton",
	"switch",
	"tab",
	"textbox",
]);
/** The page takes no press for one that was aimed while the part had just moved. */
const STILL_MS = 600;

export const plain = (text: string) => text.replace(/\s+/g, " ").trim();
/** Chromium has names of its own for some roles. */
const roleOf = (role: string) =>
	role
		.toLowerCase()
		.replace(/^popupbutton$/, "combobox")
		.replace(/^togglebutton$/, "button");

/** A custom part on the page, looked at and used from outside. */
export class Part {
	private constructor(
		private readonly tab: Tab,
		readonly el: Id,
		private readonly frame: string,
		private readonly session: string,
		private readonly world: number,
	) {}

	/** None where the part has no frame. */
	static async of(
		tab: Tab,
		el: Id,
		measure: string,
	): Promise<Part | undefined> {
		const frame = await tab.frameOf(el);
		if (!frame) return undefined;
		const { chromium } = tab;
		const found = await until(async () => chromium.contexts.get(frame), 2_000);
		if (!found) return undefined;
		const { session } = found;
		const { executionContextId } = await chromium.send<{
			executionContextId: number;
		}>(
			"Page.createIsolatedWorld",
			{ frameId: frame, worldName: "check" },
			session,
		);
		await chromium.send(
			"Runtime.evaluate",
			{ expression: measure, contextId: executionContextId },
			session,
		);
		return new Part(tab, el, frame, session, executionContextId);
	}

	#send<T>(method: string, params: object): Promise<T> {
		return this.tab.chromium.send<T>(method, params, this.session);
	}
	async ask<K extends Exclude<keyof Measures, "place" | "over">>(
		what: K,
		...given: Parameters<Measures[K]>
	): Promise<ReturnType<Measures[K]>> {
		const { result } = await this.#send<{ result: { value?: unknown } }>(
			"Runtime.evaluate",
			{
				expression: `measures.${what}(${given.map((one) => JSON.stringify(one)).join()})`,
				contextId: this.world,
				returnByValue: true,
			},
		);
		// SAFETY: the script is built from this very interface, and runs in a world of its own.
		return result.value as ReturnType<Measures[K]>;
	}

	async heard(): Promise<Heard[]> {
		const { nodes } = await this.#send<{ nodes: AxNode[] }>(
			"Accessibility.getFullAXTree",
			{ frameId: this.frame },
		);
		return nodes.flatMap((node): Heard[] => {
			const role = node.role?.value;
			if (node.ignored || !role) return [];
			return [
				{
					role: roleOf(role),
					name: plain(node.name?.value ?? ""),
					value: plain(`${node.value?.value ?? ""}`),
					node: node.backendDOMNodeId,
					disabled: (node.properties ?? []).some(
						({ name, value }) => name === "disabled" && value.value === true,
					),
				},
			];
		});
	}
	/** The controls that nothing names, each by its role. */
	async nameless(): Promise<string[]> {
		return (await this.heard()).flatMap(({ role, name }) =>
			WORKED.has(role) && !name ? role : [],
		);
	}
	/** All that can be read in it, by eye or by ear. */
	async words(): Promise<string> {
		const heard = await this.heard();
		return plain(
			[
				await this.ask("text"),
				...heard.flatMap(({ name, value }) => [name, value]),
			].join("\n"),
		);
	}

	readonly #pressed = new Set<number>();
	/** One per DOM control, even when several have the same name. */
	async untouched() {
		return (await this.heard()).filter(
			(one) =>
				WORKED.has(one.role) &&
				!one.disabled &&
				one.node !== undefined &&
				!this.#pressed.has(one.node),
		);
	}

	/** Presses what has this role and name; answers with why not, or with nothing. */
	async press({ role, name }: Target): Promise<string> {
		const wanted = { role: roleOf(role), name: plain(name) };
		const isIt = (one: Heard) =>
			one.role === wanted.role && one.name === wanted.name;
		// What comes of the step before may need a moment.
		const found = await until(
			async () => (await this.heard()).find(isIt),
			2_000,
		);
		if (!found) {
			const there = (await this.heard()).flatMap(({ role, name }) =>
				WORKED.has(role) ? `${role} "${name}"` : [],
			);
			return `there is no ${role} named "${name}"; there are: ${there.join(", ") || "none"}`;
		}
		return this.pressNode(found);
	}
	async pressNode(found: Heard): Promise<string> {
		const { role, name } = found;
		if (found.disabled) return `the ${role} "${name}" is disabled`;
		if (found.node !== undefined) this.#pressed.add(found.node);
		const { object } = await this.#send<{ object: { objectId?: string } }>(
			"DOM.resolveNode",
			{ backendNodeId: found.node, executionContextId: this.world },
		);
		const on = async <T>(call: string, ...given: number[]): Promise<T> => {
			const { result } = await this.#send<{ result: { value?: unknown } }>(
				"Runtime.callFunctionOn",
				{
					functionDeclaration: `function (...given) { return measures.${call}(this, ...given); }`,
					objectId: object.objectId,
					arguments: given.map((value) => ({ value })),
					returnByValue: true,
				},
			);
			return result.value as T;
		};
		const deadline = Date.now() + 5_000;
		for (;;) {
			if (Date.now() >= deadline)
				return `the ${role} "${name}" never stood still`;
			const inside = await on<Point | undefined>("place");
			const frame = inside && (await this.tab.ask("bring", this.el, inside[1]));
			if (!inside || !frame) return `the ${role} "${name}" is not on the page`;
			const still = await this.tab.ask("stillMs");
			if (still < STILL_MS) {
				await sleep(STILL_MS - still + 10);
				continue;
			}
			const over = await on<string>("over", ...inside);
			if (over) return `${over} lies over the ${role} "${name}"`;
			await this.tab.click([frame[0] + inside[0], frame[1] + inside[1]]);
			return "";
		}
	}
}
