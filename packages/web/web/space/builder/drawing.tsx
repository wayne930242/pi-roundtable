import { useState } from "react";
import type { PlanDrawing } from "../../../src/api-types.ts";
import { Sheet } from "../../components/sheet.tsx";
import { translate as t } from "../../lib/messages.ts";
import { drawingText } from "./wording.ts";

/** What will be built, drawn. It is an image and nothing else: what stands in it cannot run or be pressed. */
export function Drawing({ drawing }: { drawing: PlanDrawing }) {
	const [large, setLarge] = useState(false);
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
				onClick={() => setLarge(true)}
			>
				{image}
				<span className="visually-hidden">{t("Make it larger")}</span>
			</button>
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
