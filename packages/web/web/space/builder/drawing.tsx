import { useId, useLayoutEffect, useRef, useState } from "react";
import type { PlanDrawing } from "../../../src/api-types.ts";
import { Sheet } from "../../components/sheet.tsx";
import { plural, translate as t } from "../../lib/messages.ts";
import { drawingText } from "./wording.ts";

interface DrawingProps {
	drawing: PlanDrawing;
	/** What it does not show, a sentence for each. */
	here: readonly string[];
	disclosures?: number | undefined;
}

/** What will be built, drawn. It is an image and nothing else: what stands in it cannot run or be pressed. */
export function Drawing({ drawing, here, disclosures = 0 }: DrawingProps) {
	const [large, setLarge] = useState(false);
	const told = useId();
	const image = (
		<img
			src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(drawing.svg)}`}
			width={drawing.width}
			height={drawing.height}
			alt={drawingText(drawing)}
		/>
	);
	return (
		<>
			<button
				type="button"
				className="space-drawing"
				aria-haspopup="dialog"
				aria-describedby={here.length ? told : undefined}
				onClick={() => setLarge(true)}
			>
				{image}
				<span className="visually-hidden">{t("Make it larger")}</span>
			</button>
			{here.length ? (
				<Here id={told} texts={here} disclosures={disclosures} />
			) : null}
			<Sheet
				open={large}
				size="wide"
				title={t("The drawing")}
				onClose={() => setLarge(false)}
			>
				<div className="space-drawing" data-large="">
					{image}
				</div>
			</Sheet>
		</>
	);
}

/** So many are there at once; the rest is a press away. */
const AT_ONCE = 5;
export const foldedOf = (texts: readonly string[], disclosures = 0): number =>
	Math.max(0, texts.length - disclosures - AT_ONCE);

function Here({
	id,
	texts,
	disclosures,
}: {
	id: string;
	texts: readonly string[];
	disclosures: number;
}) {
	const more = texts.slice(disclosures + AT_ONCE);
	return (
		<div id={id} className="space-here">
			{disclosures > 0 && (
				<ul>
					{texts.slice(0, disclosures).map((text) => (
						<li key={text}>{text}</li>
					))}
				</ul>
			)}
			<Lines texts={texts.slice(disclosures, disclosures + AT_ONCE)} />
			{more.length ? (
				<details>
					<summary>
						{plural(more.length, "{count} more change", "{count} more changes")}
					</summary>
					<Lines texts={more} />
				</details>
			) : null}
		</div>
	);
}
const Lines = ({ texts }: { texts: readonly string[] }) => (
	<ul>
		{texts.map((text) => (
			<Line key={text} text={text} />
		))}
	</ul>
);

/** Of a longer sentence so many characters are in view; what a button sends can be a page of words. */
const LONG = 160;
function Line({ text }: { text: string }) {
	const [open, setOpen] = useState(false);
	const line = useRef<HTMLLIElement>(null);
	// The button goes as he presses it.
	useLayoutEffect(() => {
		if (open) line.current?.focus({ preventScroll: true });
	}, [open]);
	const letters = [...text];
	if (open || letters.length <= LONG)
		return (
			<li ref={line} tabIndex={open ? -1 : undefined}>
				{text}
			</li>
		);
	return (
		<li ref={line}>
			{letters.slice(0, LONG).join("").trimEnd()}…
			<button
				type="button"
				className="space-all"
				aria-expanded="false"
				onClick={() => setOpen(true)}
			>
				{t("Show all")}
			</button>
		</li>
	);
}
