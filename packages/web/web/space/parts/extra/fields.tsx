import {
	type ChangeEvent,
	type CompositionEvent,
	useState,
	useSyncExternalStore,
} from "react";
import { readersOf } from "../../../../src/space/parts.ts";
import type { Literal, UiPath } from "../../../../src/space/types.ts";
import { FieldNote, Select, TextField } from "../../../components/fields.tsx";
import { Segmented } from "../../../components/segmented.tsx";
import { Switch } from "../../../components/switch.tsx";
import { translate as t } from "../../../lib/messages.ts";
import type { OpenSpace } from "../../open-space.ts";
import { useSpace } from "../../space-context.ts";
import type { PartView } from "../registry.tsx";

/**
 * The fields that say what a page shows. They write to `/ui`, which is the page's own: nothing of
 * it is sent, kept on the device or counted as words that are not saved.
 */

/** What stands at a place of the page, and how to write there. */
function usePlace({ store }: OpenSpace, at: UiPath) {
	const value = useSyncExternalStore(
		store.subscribe,
		() => store.get(at) as Literal | undefined,
	);
	return [value, (next: Literal | undefined) => store.set(at, next)] as const;
}

/**
 * A line he types in. The page gets its value with every key, but of words that are being composed
 * only once they are whole. His own way of writing it stays as long as it means what the page holds.
 */
function useTyped<T extends string | number>(
	stored: T | undefined,
	put: (value: T | undefined) => void,
	read: (words: string) => T | undefined,
) {
	const [own, keep] = useState<string>();
	const [composing, compose] = useState(false);
	const words =
		own !== undefined && (composing || read(own) === stored)
			? own
			: `${stored ?? ""}`;
	return {
		words,
		put: (value: T | undefined) => {
			keep(undefined);
			put(value);
		},
		handlers: {
			onChange: (event: ChangeEvent<HTMLInputElement>) => {
				keep(event.target.value);
				if (!composing) put(read(event.target.value));
			},
			onCompositionStart: () => compose(true),
			onCompositionEnd: (event: CompositionEvent<HTMLInputElement>) => {
				compose(false);
				keep(event.currentTarget.value);
				put(read(event.currentTarget.value));
			},
		},
	};
}

export function TextFieldPart({ el, label, at, hint }: PartView<"TextField">) {
	const space = useSpace();
	const [value, put] = usePlace(space, at);
	const { words, handlers } = useTyped(
		typeof value === "string" ? value : undefined,
		put,
		(words) => words || undefined,
	);
	const id = `${space.id}-${el}`;
	return (
		<div className="space-field">
			<label htmlFor={id}>{label}</label>
			<TextField
				id={id}
				value={words}
				placeholder={hint}
				autoComplete="off"
				{...handlers}
			/>
		</div>
	);
}

/** A number as people type it, with digits of any width; none while it is empty or is no number. */
function numberOf(words: string): number | undefined {
	const plain = words.normalize("NFKC").trim().replaceAll(",", "");
	return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(plain) ? Number(plain) : undefined;
}

export function NumberFieldPart({
	el,
	label,
	at,
	min = Number.NEGATIVE_INFINITY,
	max = Number.POSITIVE_INFINITY,
	step = 1,
	unit,
}: PartView<"NumberField">) {
	const space = useSpace();
	const [value, put] = usePlace(space, at);
	const stored = typeof value === "number" ? value : undefined;
	const typed = useTyped(stored, put, numberOf);
	const [left, leave] = useState(false);
	const wrong =
		left && stored === undefined && typed.words.trim() !== ""
			? t("{name} has to be a number.", { name: label })
			: undefined;
	const id = `${space.id}-${el}`;
	const within = (number: number) => Math.min(max, Math.max(min, number));
	/** The first press begins at the bound it comes from. */
	const next = (by: number) => {
		if (stored !== undefined)
			// Tenths add up to a little more or less than they should.
			return within(Number((stored + by).toFixed(10)));
		const [first = 0] = (by < 0 ? [max, min] : [min]).filter(Number.isFinite);
		return first;
	};
	const button = (by: number, sign: string, name: string) => (
		<button
			type="button"
			className="secondary"
			aria-label={name}
			// One that is disabled would lose the focus with the press that got there.
			aria-disabled={next(by) === stored || undefined}
			onClick={() => typed.put(next(by))}
		>
			<span aria-hidden="true">{sign}</span>
		</button>
	);
	const count = unit ? `${step} ${unit}` : `${step}`;
	return (
		<div className="space-field">
			<label htmlFor={id}>{unit ? `${label} ${unit}` : label}</label>
			<div className="space-stepper">
				{button(-step, "−", t("{count} less", { count }))}
				<TextField
					id={id}
					value={typed.words}
					inputMode={min >= 0 ? "decimal" : undefined}
					autoComplete="off"
					aria-invalid={wrong !== undefined || undefined}
					aria-describedby={wrong ? `${id}-note` : undefined}
					onFocus={() => leave(false)}
					onBlur={() => {
						leave(true);
						if (stored !== undefined) typed.put(within(stored));
					}}
					{...typed.handlers}
				/>
				{button(step, "+", t("{count} more", { count }))}
			</div>
			{wrong ? (
				<FieldNote id={`${id}-note`} tone="danger">
					{wrong}
				</FieldNote>
			) : null}
		</div>
	);
}

/** Whether names stand beside each other on a phone: 14 px for a Chinese character, 8 for a letter, and room for a finger. */
function fits(names: readonly string[]): boolean {
	const widths = names.map((name) =>
		[...name].reduce((sum, one) => sum + (one > "\u2e80" ? 14 : 8), 8),
	);
	return names.length * Math.max(44, ...widths) <= 300;
}

export function ChoicePart({ el, label, at, choices }: PartView<"Choice">) {
	const space = useSpace();
	const [value, put] = usePlace(space, at);
	const where = readersOf(space.view?.def.pages ?? [], at);
	const all = where.find(({ any }) => typeof any === "string")?.any;
	const options = [
		// Conditions that name no choice for all would have no way back to it.
		...(where.length && all === undefined
			? [{ value: "", label: t("All") }]
			: []),
		...choices.map((one) => ({ value: one, label: one })),
	];
	const [first] = options;
	const chosen =
		typeof value === "string"
			? value
			: typeof all === "string"
				? all
				: first?.value === ""
					? ""
					: undefined;
	const id = `${space.id}-${el}`;
	const choose = (one: string) => put(one || undefined);
	if (fits(options.map((one) => one.label)))
		return (
			<Segmented
				wide
				legend={label}
				name={id}
				value={chosen}
				options={options}
				onChange={choose}
			/>
		);
	return (
		<div className="space-field">
			<label htmlFor={id}>{label}</label>
			<Select
				id={id}
				value={chosen ?? ""}
				onChange={(event) => choose(event.target.value)}
			>
				{chosen === undefined ? <option value="">{t("Choose…")}</option> : null}
				{options.map((one) => (
					<option key={one.value} value={one.value}>
						{one.label}
					</option>
				))}
			</Select>
		</div>
	);
}

export function TogglePart({ el, label, at }: PartView<"Toggle">) {
	const space = useSpace();
	const [value, put] = usePlace(space, at);
	// Until he turns it, it stands on the side on which it leaves nothing out.
	const all = readersOf(space.view?.def.pages ?? [], at).some(
		({ any }) => any === true,
	);
	const id = `${space.id}-${el}`;
	return (
		<div className="space-toggle">
			<label htmlFor={id}>{label}</label>
			<Switch
				id={id}
				label={label}
				checked={typeof value === "boolean" ? value : all}
				onChange={put}
			/>
		</div>
	);
}
