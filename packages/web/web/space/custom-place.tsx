import { lazy, Suspense } from "react";
import { useSpaces } from "../lib/space-live.ts";
import { toldValue, unread } from "./parts/bits.tsx";
import type { PartView } from "./parts/registry.tsx";
import { useSpace } from "./space-context.ts";
import { faultsOf, refusalText } from "./wording.ts";

/** How the Spaces word a value and a refusal, for a part whose code stands in a chunk of its own. */
const WORDING = { toldValue, faultsOf, refusalText };
export type Wording = typeof WORDING;

// What stands around a custom part is fetched once a Space holds one. It imports nothing of the
// Spaces but types: what both chunks import would be moved to a third.
const fetched = () =>
	lazy(() =>
		import("./custom/custompart.tsx").catch((failure) => {
			// The next try of the part asks for it again.
			Part = fetched();
			throw failure;
		}),
	);
let Part = fetched();

export function CustomPlace(view: PartView<"Custom">) {
	const space = useSpace();
	return (
		<Suspense
			fallback={<div style={{ height: view.height }} aria-busy="true" />}
		>
			<Part
				{...view}
				space={space}
				wording={WORDING}
				talks={useSpaces()?.talks}
				note={unread(space, view.reads).note}
			/>
		</Suspense>
	);
}
