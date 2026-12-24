import type { Field, SpaceDef } from "../types.ts";
import type { Bad, Loose } from "./bad.ts";

type OldChange = Omit<Bad, "change"> & {
	change: (def: SpaceDef & Loose) => void;
	past?: (def: SpaceDef & Loose) => void;
};
const field = (def: Loose, id: string): Field & Loose =>
	def.kinds[0].fields.find((field: Field) => field.id === id);

/** What a new definition may not do to the records of the one before it. */
export const forgetful: Record<string, OldChange> = {
	"a kind taken away": {
		code: "kind_gone",
		path: "/kinds",
		change: (def) => {
			def.kinds.pop();
		},
	},
	"a field taken away": {
		code: "field_gone",
		path: "/kinds/0/fields",
		change: (def) => {
			def.kinds[0].fields.pop();
		},
	},
	"a field of another type": {
		code: "field_type",
		path: "/kinds/0/fields/4/type",
		change: (def) => {
			def.kinds[0].fields[4] = {
				id: "mood",
				name: "Liked it",
				type: "text",
				optional: true,
			};
		},
	},
	"a new field that old records lack": {
		code: "field_required",
		path: "/kinds/0/fields/6",
		change: (def) => {
			def.kinds[0].fields.push({ id: "isbn", name: "ISBN", type: "text" });
			delete def.pages[0].els.list.props.add;
		},
	},
	"a lower limit": {
		code: "field_narrowed",
		path: "/kinds/0/fields/2",
		change: (def) => {
			field(def, "pages").max = 2000;
		},
	},
	"minutes that become plain numbers": {
		code: "field_unit",
		path: "/kinds/0/fields/3",
		change: (def) => {
			delete field(def, "minutes").as;
		},
	},
	"an id an older version used for something else": {
		code: "id_reused",
		path: "/kinds/0/fields/6",
		change: (def) => {
			def.kinds[0].fields.push({
				id: "isbn",
				name: "ISBN",
				type: "text",
				optional: true,
			});
		},
		past: (def) => {
			def.kinds[0].fields.push({
				id: "isbn",
				name: "ISBN",
				type: "number",
				optional: true,
			});
		},
	},
};
