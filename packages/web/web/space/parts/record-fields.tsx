import { Fragment, type ReactNode, useState } from "react";
import type { Field, Id, Kind } from "../../../src/space/types.ts";
import {
	Checkbox,
	FieldNote,
	Select,
	TextArea,
	TextField,
} from "../../components/fields.tsx";
import { Segmented } from "../../components/segmented.tsx";
import { composingKey } from "../../lib/ime.ts";
import { translate as t } from "../../lib/messages.ts";
import { liveFields, type Typed } from "../typed.ts";

/** So many choices stand beside each other; more go into a drop-down. */
const BESIDE = 4;

/** A text longer than this at first has several lines to stand in. */
const ONE_LINE = 32;

interface FieldsProps {
	kind: Kind;
	/** Begins the ids and names of the controls, which are the page's alone. */
	prefix: string;
	typed: Typed;
	faults: Readonly<Record<Id, string>>;
	/** The words stand and cannot change: a request with them is out. */
	locked: boolean;
	/** A text that is long already stands whole, in several lines. */
	whole?: boolean;
	write(field: Id, value: string | boolean): void;
}

/** The fields of one record: numbers beside each other, everything else in a row of its own. */
export function RecordFields(props: FieldsProps) {
	const fields = liveFields(props.kind);
	const numbers = fields.filter(({ type }) => type === "number");
	const others = fields.filter(({ type }) => type !== "number");
	const unit = pairUnit(props.kind, numbers);
	const unitId = `${props.prefix}-unit`;
	return (
		<div className="space-fields">
			{unit ? (
				<div className="space-figures" data-pair="">
					{numbers.map((field, index) => (
						<Fragment key={field.id}>
							{index ? <i aria-hidden="true">/</i> : null}
							<OneField {...props} field={field} unitId={unitId} />
						</Fragment>
					))}
					<span id={unitId}>{unit}</span>
				</div>
			) : numbers.length ? (
				<div className="space-figures">
					{numbers.map((field) => (
						<OneField key={field.id} {...props} field={field} />
					))}
				</div>
			) : null}
			{others.map((field) => (
				<OneField key={field.id} {...props} field={field} />
			))}
		</div>
	);
}

/** The one unit of two numbers that are told as `{a}/{b}`, such as a blood pressure. */
function pairUnit({ show }: Kind, numbers: readonly Field[]) {
	const [a, b, more] = numbers;
	if (!a || !b || more || a.as || b.as) return undefined;
	if (!show.includes(`{${a.id}}/{${b.id}}`)) return undefined;
	const units = new Set([a.unit, b.unit].filter((unit) => unit !== undefined));
	return units.size === 1 ? [...units][0] : undefined;
}

function OneField({
	field,
	unitId,
	prefix,
	typed,
	faults,
	locked,
	whole,
	write,
}: FieldsProps & {
	field: Field;
	/** The element that tells its unit, when that stands apart from it. */
	unitId?: string;
}) {
	const id = `${prefix}-${field.id}`;
	const fault = faults[field.id];
	const value = typed[field.id];
	const words = typeof value === "string" ? value : "";
	// It does not change under his hands.
	const [long] = useState(words.length > ONE_LINE || words.includes("\n"));
	const told = {
		"aria-invalid": fault !== undefined || undefined,
		"aria-describedby":
			[unitId, fault === undefined ? undefined : `${id}-note`]
				.filter(Boolean)
				.join(" ") || undefined,
	};
	const unit = unitId
		? undefined
		: (field.unit ?? (field.as === "minutes" ? t("minutes") : undefined));
	const named = unit ? `${field.name} ${unit}` : field.name;
	const name = field.optional ? t("{name}, optional", { name: named }) : named;
	const around = (control: ReactNode) => (
		<div className="space-field" data-type={field.type}>
			<label htmlFor={id}>{name}</label>
			{control}
			<Fault id={id} fault={fault} />
		</div>
	);
	switch (field.type) {
		case "check":
			return (
				<label className="space-tick">
					<Checkbox
						name={field.id}
						checked={value === true}
						disabled={locked}
						onChange={(event) => write(field.id, event.target.checked)}
					/>
					{name}
				</label>
			);
		case "choice":
			return (field.choices ?? []).length <= BESIDE ? (
				<div className="space-field" data-type="choice">
					<span aria-hidden="true">{name}</span>
					<fieldset className="space-locks" disabled={locked}>
						<Segmented
							wide
							legend={name}
							name={id}
							value={value === undefined && !field.optional ? undefined : words}
							options={[
								...(field.choices ?? []).map((one) => ({
									value: one,
									label: one,
								})),
								...(field.optional ? [{ value: "", label: t("None") }] : []),
							]}
							onChange={(one) => write(field.id, one)}
						/>
					</fieldset>
					<Fault id={id} fault={fault} />
				</div>
			) : (
				around(
					<Select
						id={id}
						name={field.id}
						value={words}
						disabled={locked}
						{...told}
						onChange={(event) => write(field.id, event.target.value)}
					>
						<option value="">
							{field.optional ? t("None") : t("Choose…")}
						</option>
						{(field.choices ?? []).map((one) => (
							<option key={one} value={one}>
								{one}
							</option>
						))}
					</Select>,
				)
			);
		default:
			if (whole && field.type === "text" && long)
				return around(
					<TextArea
						id={id}
						name={field.id}
						rows={Math.min(8, Math.ceil(words.length / ONE_LINE) + 1)}
						value={words}
						readOnly={locked}
						autoComplete="off"
						{...told}
						onChange={(event) => write(field.id, event.target.value)}
						onKeyDown={(event) => {
							// It saves, as in every other field.
							if (event.key !== "Enter" || composingKey(event.nativeEvent))
								return;
							event.preventDefault();
							event.currentTarget.form?.requestSubmit();
						}}
					/>,
				);
			return around(
				<TextField
					id={id}
					name={field.id}
					value={words}
					readOnly={locked}
					autoComplete="off"
					inputMode={
						field.type === "number" && (field.min ?? 0) >= 0
							? "decimal"
							: undefined
					}
					{...told}
					onChange={(event) => write(field.id, event.target.value)}
				/>,
			);
	}
}

const Fault = ({ id, fault }: { id: string; fault: string | undefined }) =>
	fault === undefined ? null : (
		<FieldNote id={`${id}-note`} tone="danger">
			{fault}
		</FieldNote>
	);
