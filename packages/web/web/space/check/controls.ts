import type { CheckAct, PageControl } from "../../../src/space/check/types.ts";
import { isPart, placed } from "../../../src/space/parts.ts";
import { sampleOf } from "../../../src/space/sample.ts";
import type { El, Id, SpaceDef, Vals } from "../../../src/space/types.ts";
import type { OpenSpace } from "../open-space.ts";
import { typedValue } from "../typed.ts";
import type { CheckServer } from "./server.ts";

interface Control extends PageControl {
	/** Makes it ready to be pressed. */
	ready?(): void;
	/** Below its part. */
	selector: string;
	/** What reaches the server by it. */
	acts?(): CheckAct;
	/** What it does on the page alone; the words of what is missing. */
	done?(): string;
}

const WORD = "Morning walk";
const isSame = (one: unknown, other: unknown): boolean => {
	const sorted = (value: unknown): string =>
		JSON.stringify(value, (_, at: unknown) =>
			at !== null && typeof at === "object" && !Array.isArray(at)
				? Object.fromEntries(
						Object.entries(at).sort(([a], [b]) => (a < b ? -1 : 1)),
					)
				: at,
		);
	return sorted(one) === sorted(other);
};

/**
 * The page's own controls on the page that is open: each form filled and sent, each button, list and
 * schedule pressed, and what the one receiver has to hold after it, as the definition declares it.
 */
export function controlsOf(
	space: OpenSpace,
	server: CheckServer,
	def: SpaceDef,
) {
	const page = () => space.page;
	const start = page()?.id;
	const kindOf = (id: Id | undefined) => def.kinds.find((one) => one.id === id);
	const usual = (id: Id | undefined): Vals => {
		const kind = kindOf(id);
		return (kind && sampleOf(kind)[0]?.vals) ?? {};
	};

	function ofEntry(el: Id, { kinds }: { kinds: Id[] }): Control[] {
		return kinds.map((kind) => {
			const vals = usual(kind);
			return {
				el,
				name: `the form for \`${kind}\``,
				ready() {
					const words = space.words(el);
					words.choose(kind);
					for (const [field, value] of Object.entries(vals))
						words.write(kind, field, typedValue(value));
				},
				selector: ".space-go button",
				acts: () => ({ do: "add", kind, vals }),
			};
		});
	}
	function ofButton(el: Id, { on }: El): Control[] {
		const press = on?.press;
		const button = { el, name: "the button", selector: "button.secondary" };
		switch (press?.do) {
			case "set":
				return [
					{
						...button,
						done: () =>
							space.store.get(press.at) === press.to
								? ""
								: `\`${press.at}\` is not ${JSON.stringify(press.to)} after it`,
					},
				];
			case "page":
				return [
					{
						...button,
						done: () =>
							page()?.id === press.page
								? ""
								: `it does not lead to the page \`${press.page}\``,
					},
				];
			case "refresh":
			case "task":
				return [{ ...button, acts: () => ({ do: "press", el }) }];
			// His words go to the coordinator's room, which is not in here.
			default:
				return [];
		}
	}
	function ofElement(el: Id, element: El): Control[] {
		if (isPart("Entry")(element)) return ofEntry(el, element.props);
		if (isPart("Button")(element)) return ofButton(el, element);
		if (isPart("Schedule")(element))
			return [
				{
					el,
					name: "Run now",
					selector: "button.secondary",
					acts: () => ({ do: "press", el, act: "run" }),
				},
				{
					el,
					name: "the switch",
					selector: "[role=switch]",
					acts: () => ({ do: "press", el, act: "pause" }),
				},
			];
		if (!isPart("List")(element)) return [];
		const { query, text, check, add } = element.props;
		const kind = def.queries[query]?.from ?? "";
		let ticked = false;
		const tick: Control = {
			el,
			name: "the first tick",
			selector: "input[type=checkbox]",
			ready() {
				ticked =
					document.querySelector<HTMLInputElement>(
						`[data-el="${el}"] input[type=checkbox]`,
					)?.checked ?? false;
			},
			acts: () => ({ do: "change", kind, vals: { [check]: !ticked } }),
		};
		// What a kind asks for beside it, the line at the end of a list cannot give.
		const alone = kindOf(kind)?.fields.every(
			({ id, type, optional, retired }) =>
				id === text || optional || retired || type === "check",
		);
		if (!add || !alone) return [tick];
		return [
			tick,
			{
				el,
				name: "the line for a new one",
				ready: () => space.words(el).write(kind, text, WORD),
				selector: ".space-add button",
				acts: () => ({ do: "add", kind, vals: { [text]: WORD } }),
			},
		];
	}

	const now = page();
	const all = now
		? placed(now).flatMap((element) => {
				const [el] =
					Object.entries(now.els).find(([, one]) => one === element) ?? [];
				return el === undefined ? [] : ofElement(el, element);
			})
		: [];
	/** One that is not on the page now, or cannot be pressed there, is no fault of the page. */
	const nodeOf = ({ el, selector }: Control) => {
		const node = document.querySelector<HTMLButtonElement>(
			`[data-el="${el}"] ${selector}`,
		);
		return node && !node.disabled && node.checkVisibility() ? node : undefined;
	};
	return {
		controls: (): PageControl[] =>
			all.map(({ el, name }): PageControl => ({ el, name })),
		node(at: number) {
			const control = all[at];
			if (!control) return undefined;
			if (start !== undefined) space.turn(start);
			control.ready?.();
			return nodeOf(control);
		},
		missing(at: number, before: number): string {
			const control = all[at];
			if (!control) return "";
			const came = server.acts.slice(before);
			if (control.done)
				return came.length
					? `it sent ${JSON.stringify(came)}, and should send nothing`
					: control.done();
			const wanted = control.acts?.();
			return isSame(came, [wanted])
				? ""
				: `it sent ${JSON.stringify(came)}, and should send ${JSON.stringify([wanted])}`;
		},
	};
}
