import {
	evaluateStaticSpec,
	type ResolvedNode,
	type Spec,
	validateSpec,
} from "@json-render/core";
import { RENDER_LIMITS, spaceCatalog, toRender } from "../render-spec.ts";
import { sampleState } from "../sample.ts";
import type { Id, SourceInfo, SpaceDef, SpaceState } from "../types.ts";
import type { Reader } from "./reader.ts";

/** What the renderer has against one page in one state; nothing when it draws every element. */
export function renderFaults(spec: Spec, state: SpaceState): string[] {
	const parsed = spaceCatalog.validate(spec);
	if (!parsed.success)
		return (parsed.error?.issues ?? []).map(
			(issue) => `${issue.path.join("/")}: ${issue.message}`,
		);
	const { valid, issues } = validateSpec(spec);
	if (!valid) return issues.map((issue) => issue.message);
	const drawn = evaluateStaticSpec(spec, {
		state: { ...state },
		catalog: spaceCatalog,
		clientFeatures: "strip",
		...RENDER_LIMITS,
	});
	if (drawn.status === "fatal") return [drawn.issue.message];
	return drawn.root ? nodeFaults(drawn.root) : ["the page draws nothing"];
}

const nodeFaults = (node: ResolvedNode): string[] =>
	node.status === "error"
		? [`${node.issue.elementKey}: ${node.issue.message}`]
		: [
				...(node.children ?? []),
				...Object.values(node.slots ?? {}).flat(),
			].flatMap(nodeFaults);

/** Draws every page without a record and with samples, as the last check of a definition. */
export function render(
	r: Reader,
	def: SpaceDef,
	sources?: Readonly<Record<Id, SourceInfo>>,
): void {
	const states = [
		{
			how: "without records",
			state: sampleState(def, { empty: true, sources }),
		},
		{ how: "with records", state: sampleState(def, { sources }) },
	];
	for (const [index, page] of def.pages.entries()) {
		const spec = toRender(def, page.id);
		for (const { how, state } of states) {
			const [said] = renderFaults(spec, state);
			if (said === undefined) continue;
			r.add(
				"render",
				`/pages/${index}`,
				`cannot be drawn ${how}: ${said.slice(0, 300)}`,
			);
			break;
		}
	}
}
