import { PartHead } from "./bits.tsx";
import type { PartView } from "./registry.tsx";

export function TextPart({ title, text }: PartView<"Text">) {
	return (
		<>
			<PartHead title={title} />
			<p className="space-prose">{text ?? "—"}</p>
		</>
	);
}
