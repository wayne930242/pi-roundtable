import type {
	ComponentRegistry,
	ComponentRenderProps,
} from "@json-render/react";
import { type ComponentType, type JSX, type ReactNode, useRef } from "react";
import type { Id, PartProps, PartType } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import { CustomPlace } from "../custom-place.tsx";
import { ButtonPart } from "./button.tsx";
import { ChartPart } from "./chart.tsx";
import { EntryPart } from "./entry.tsx";
import {
	ChoicePart,
	NumberFieldPart,
	TextFieldPart,
	TogglePart,
} from "./extra/fields.tsx";
import { GridPart, SectionPart, StackPart } from "./extra/layout.tsx";
import {
	BadgePart,
	DividerPart,
	NoticePart,
	ProgressPart,
} from "./extra/marks.tsx";
import { DialogPart, FoldPart, TabsPart } from "./extra/open.tsx";
import { FailedCopies } from "./failed-copies.tsx";
import { KeptFocus } from "./kept-focus.tsx";
import { ListPart } from "./list.tsx";
import { NumbersPart } from "./numbers.tsx";
import { PartBoundary } from "./part-boundary.tsx";
import { SchedulePart } from "./schedule.tsx";
import { TablePart } from "./table.tsx";
import { TextPart } from "./text.tsx";

/** What a part is drawn from: its props with every bound value read, the element it is, its press, and what it holds. */
export type PartView<T extends PartType> = PartProps[T] & {
	el: Id;
	press(): void;
	children?: ReactNode;
};

/** Parts whose controls the server carries out. */
const PRESSED: ReadonlySet<PartType> = new Set([
	"Button",
	"Numbers",
	"Schedule",
]);

/** Puts a part in its frame: what breaks inside it stays inside it. `panel`: it stands on a surface of its own. */
function framed<T extends PartType>(
	type: T,
	Draw: ComponentType<PartView<T>>,
	panel = false,
) {
	return function Part({
		element: { props },
		emit,
		children,
	}: ComponentRenderProps<PartProps[T] & { el: Id }>) {
		const frame = useRef<HTMLElement>(null);
		const view = {
			...props,
			press: () => emit("press"),
			children,
		} as JSX.IntrinsicAttributes & PartView<T>;
		return (
			<section
				ref={frame}
				className="space-part"
				data-el={props.el}
				data-part={type}
				data-panel={panel || undefined}
			>
				<PartBoundary>
					<Draw {...view} />
				</PartBoundary>
				<FailedCopies el={props.el} />
				{PRESSED.has(type) ? <KeptFocus part={frame} /> : null}
			</section>
		);
	};
}

/** `main` and `side` of a page, beside each other where there is room. */
function Page({ slots }: ComponentRenderProps) {
	const { main, side } = (slots ?? {}) as Record<string, ReactNode[]>;
	return (
		<div
			className="space-cols"
			data-one={!main?.length || !side?.length || undefined}
		>
			{main?.length ? <div className="space-main">{main}</div> : null}
			{side?.length ? <div className="space-side">{side}</div> : null}
		</div>
	);
}

export const PARTS: ComponentRegistry = {
	Page,
	Text: framed("Text", TextPart),
	Numbers: framed("Numbers", NumbersPart),
	Chart: framed("Chart", ChartPart),
	Table: framed("Table", TablePart),
	Entry: framed("Entry", EntryPart, true),
	List: framed("List", ListPart),
	Button: framed("Button", ButtonPart, true),
	Schedule: framed("Schedule", SchedulePart, true),
	Custom: framed("Custom", CustomPlace),
	Stack: framed("Stack", StackPart),
	Grid: framed("Grid", GridPart),
	Section: framed("Section", SectionPart),
	Tabs: framed("Tabs", TabsPart),
	Fold: framed("Fold", FoldPart),
	Dialog: framed("Dialog", DialogPart),
	Divider: framed("Divider", DividerPart),
	Progress: framed("Progress", ProgressPart),
	Badge: framed("Badge", BadgePart),
	Notice: framed("Notice", NoticePart),
	TextField: framed("TextField", TextFieldPart),
	NumberField: framed("NumberField", NumberFieldPart),
	Choice: framed("Choice", ChoicePart),
	Toggle: framed("Toggle", TogglePart),
};

/** A part this page has no drawing for: what it holds stands without it, and one that holds nothing says so. */
export function LaterPart({ element, children }: ComponentRenderProps) {
	const { type, props } = element;
	const { el, title, label } = props;
	const name = [title, label].find((one) => typeof one === "string");
	return (
		<div className="space-later" data-el={el as Id} data-part={type}>
			{typeof name === "string" ? <h2>{name}</h2> : null}
			{element.children?.length ? (
				children
			) : (
				<p className="space-small">{t("This part cannot be shown yet.")}</p>
			)}
			<FailedCopies el={el as Id} />
		</div>
	);
}
