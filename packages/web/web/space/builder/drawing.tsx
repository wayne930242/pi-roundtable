import { useId, useState } from "react";
import type { PlanDrawing } from "../../../src/api-types.ts";
import { Sheet } from "../../components/sheet.tsx";
import { plural, translate as t } from "../../lib/messages.ts";
import { drawingText } from "./wording.ts";

interface DrawingProps {
	drawing: PlanDrawing;
	/** What it does not show, a sentence for each. */
	here: readonly string[];
}

/** What will be built, drawn. It is an image and nothing else: what stands in it cannot run or be pressed. */
export function Drawing({ drawing, here }: DrawingProps) {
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
			{here.length ? <Here id={told} texts={here} /> : null}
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

function Here({ id, texts }: { id: string; texts: readonly string[] }) {
	const more = texts.slice(AT_ONCE);
	return (
		<div id={id} className="space-here">
			<Lines texts={texts.slice(0, AT_ONCE)} />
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
			<li key={text}>{text}</li>
		))}
	</ul>
);
