import type { CheckOptions, El, FaultCode } from "../types.ts";

/** A definition loose enough to be broken in any way. */
// biome-ignore lint/suspicious/noExplicitAny: a wrong definition has no type
export type Loose = any;

export interface Bad {
	code: FaultCode;
	path: string;
	/** Changes a good definition (`every-part.ts`) into one that is wrong in this one way. */
	change: (def: Loose) => unknown;
	host?: Partial<CheckOptions>;
}

const now = (def: Loose): Record<string, El & Loose> => def.pages[0].els;
const more = (def: Loose): Record<string, El & Loose> => def.pages[1].els;
const NOW = "/pages/0/els";
const MORE = "/pages/1/els";
const nest = (def: Loose, depth: number) => {
	for (let level = 0; level < depth; level++)
		now(def)[`deep${level}`] = {
			type: "Stack",
			props: {},
			children: [level + 1 < depth ? `deep${level + 1}` : "leaf"],
		};
	now(def).leaf = { type: "Divider", props: {} };
	def.pages[0].main.push("deep0");
};

/** One for each row of the table of what a Space takes from json-render, in its order. */
export const refused: Record<string, Bad> = {
	"a definition of another version": {
		code: "bad_version",
		path: "/v",
		change: (def) => {
			def.v = 2;
		},
	},
	"a key the library would strip in silence": {
		code: "unknown_key",
		path: `${NOW}/line/slots`,
		change: (def) => {
			now(def).line.slots = {};
		},
	},
	"an action that runs when a value changes": {
		code: "loop",
		path: `${NOW}/way/watch`,
		change: (def) => {
			now(def).way.watch = { "/data/turned/value": { action: "ask" } };
		},
	},
	"a press that writes an answer": {
		code: "read_only",
		path: `${MORE}/clear/on/press/at`,
		change: (def) => {
			more(def).clear.on.press.at = "/data/turned/value";
		},
	},
	"an action nobody knows": {
		code: "unknown_press",
		path: `${MORE}/ask/on/press/do`,
		change: (def) => {
			more(def).ask.on.press.do = "pushState";
		},
	},
	"a picture from an address": {
		code: "address",
		path: `${NOW}/line/type`,
		change: (def) => {
			now(def).line = {
				type: "Image",
				props: { src: "https://example.com/a" },
			};
		},
	},
	"a field checked by a pattern": {
		code: "pattern",
		path: `${NOW}/word/props/checks`,
		change: (def) => {
			now(def).word.props.checks = [
				{ type: "pattern", args: { pattern: "(a+)+$" } },
			];
		},
	},
	"a value worked out by a function": {
		code: "computed",
		path: `${NOW}/about/props/text/$computed`,
		change: (def) => {
			now(def).about.props.text = { $computed: "total" };
		},
	},
	"a definition over its size": {
		code: "too_large",
		path: "",
		change: (def) => {
			def.pages[0].name = "x".repeat(128 * 1024);
		},
	},
	"a field bound both ways": {
		code: "two_way",
		path: `${NOW}/word/props/at/$bindState`,
		change: (def) => {
			now(def).word.props.at = { $bindState: "/ui/word" };
		},
	},
	"a list of patches": {
		code: "not_a_definition",
		path: "",
		change: () => [{ op: "add", path: "/pages/-", value: {} }],
	},
	"a part of shadcn": {
		code: "unknown_part",
		path: `${NOW}/line/type`,
		change: (def) => {
			now(def).line.type = "Card";
		},
	},
	"a class name": {
		code: "style",
		path: `${NOW}/line/props/className`,
		change: (def) => {
			now(def).line.props.className = "p-4";
		},
	},
	"a directive": {
		code: "directive",
		path: `${NOW}/way/props/value/$math`,
		change: (def) => {
			now(def).way.props.value = { $math: "add", a: 1, b: 2 };
		},
	},
	"a value of the renderer's repeat": {
		code: "unknown_expression",
		path: `${NOW}/card_mood/props/text/$item`,
		change: (def) => {
			now(def).card_mood.props.text = { $item: "vals/mood" };
		},
	},
};

/** The rest of the format, a code for each rule. */
export const wrong: Record<string, Bad> = {
	"no version": {
		code: "missing",
		path: "/v",
		change: (def) => {
			delete def.v;
		},
	},
	"JSON nested without end": {
		code: "nested_too_deep",
		path: "",
		change: (def) => {
			let deep: Loose = 1;
			for (let level = 0; level < 5_000; level++) deep = [deep];
			def.pages[0].name = deep;
		},
	},
	"a name that is a number": {
		code: "wrong_type",
		path: "/pages/0/name",
		change: (def) => {
			def.pages[0].name = 7;
		},
	},
	"no page": {
		code: "too_few",
		path: "/pages",
		change: (def) => {
			def.pages = [];
		},
	},
	"five small numbers": {
		code: "too_many",
		path: `${NOW}/nums/props/rest`,
		change: (def) => {
			for (const id of ["n1", "n2", "n3", "n4"])
				def.queries[id] = { from: "book", pick: "count" };
			now(def).nums.props.rest.push("n1", "n2", "n3", "n4");
		},
	},
	"a long name": {
		code: "too_long",
		path: "/kinds/0/name",
		change: (def) => {
			def.kinds[0].name = "x".repeat(41);
		},
	},
	"a blank name": {
		code: "empty",
		path: "/pages/1/name",
		change: (def) => {
			def.pages[1].name = "  ";
		},
	},
	"text the database cannot hold": {
		code: "bad_text",
		path: "/pages/1/name",
		change: (def) => {
			def.pages[1].name = "a\u0000b";
		},
	},
	"a part too low": {
		code: "out_of_range",
		path: `${MORE}/wheel/props/height`,
		change: (def) => {
			more(def).wheel.props.height = 79;
		},
	},
	"an id in capitals": {
		code: "bad_id",
		path: "/kinds/0/fields/1/id",
		change: (def) => {
			def.kinds[0].fields[1].id = "Done";
			now(def).list.props.check = "done";
		},
	},
	"a field called like a row's own value": {
		code: "reserved_id",
		path: "/kinds/1/fields/0/id",
		change: (def) => {
			def.kinds[1].fields[0].id = "when";
		},
	},
	"one element id on two pages": {
		code: "duplicate",
		path: `${MORE}/line`,
		change: (def) => {
			more(def).line = { type: "Divider", props: {} };
			def.pages[1].main.push("line");
		},
	},
	"a record that reads as nothing": {
		code: "bad_show",
		path: "/kinds/0/show",
		change: (def) => {
			def.kinds[0].show = "a book";
		},
	},
	"a unit on words": {
		code: "field_key",
		path: "/kinds/0/fields/0/unit",
		change: (def) => {
			def.kinds[0].fields[0].unit = "kg";
		},
	},
	"a choice that is not offered": {
		code: "bad_condition",
		path: "/queries/liked/all/0/v",
		change: (def) => {
			def.queries.liked.all[0].v = "extremely";
		},
	},
	"a query of no kind": {
		code: "unknown_kind",
		path: "/queries/newest/from",
		change: (def) => {
			def.queries.newest.from = "film";
		},
	},
	"a condition on no field": {
		code: "unknown_field",
		path: "/queries/unread/any/0/f",
		change: (def) => {
			def.queries.unread.any[0].f = "finished";
		},
	},
	"a source the host lacks": {
		code: "unknown_source",
		path: "/queries/counted/from",
		change: (def) => {
			def.queries.counted.from = "source:watch.sleep";
		},
	},
	"a query of a retired kind": {
		code: "retired",
		path: "/queries/newest/from",
		change: (def) => {
			def.queries.newest.from = "loan";
		},
	},
	"an average of words": {
		code: "needs_number",
		path: "/queries/turned/of",
		change: (def) => {
			def.queries.turned.of = "title";
		},
	},
	"a count with a limit": {
		code: "rows_only",
		path: "/queries/unread/limit",
		change: (def) => {
			def.queries.unread.limit = 5;
		},
	},
	"a button to no page": {
		code: "unknown_page",
		path: `${MORE}/go/on/press/page`,
		change: (def) => {
			more(def).go.on.press.page = "later";
		},
	},
	"a child that is not there": {
		code: "unknown_element",
		path: `${NOW}/fold/children/1`,
		change: (def) => {
			now(def).fold.children.push("gone");
		},
	},
	"a part of no query": {
		code: "unknown_query",
		path: `${NOW}/chart/props/query`,
		change: (def) => {
			now(def).chart.props.query = "nothing";
		},
	},
	"a task for nobody": {
		code: "unknown_agent",
		path: `${MORE}/start/on/press/agent`,
		change: (def) => {
			more(def).start.on.press.agent = "gardener";
		},
	},
	"a schedule that is not his": {
		code: "unknown_schedule",
		path: `${MORE}/plan/props/schedule`,
		change: (def) => {
			more(def).plan.props.schedule = "yearly";
		},
	},
	"a place nothing writes": {
		code: "unknown_path",
		path: `${NOW}/echo/props/text/$state`,
		change: (def) => {
			now(def).echo.props.text = { $state: "/ui/words" };
		},
	},
	"a number read from rows": {
		code: "wrong_query",
		path: `${NOW}/nums/props/lead`,
		change: (def) => {
			now(def).nums.props.lead = "books";
		},
	},
	"an element in two places": {
		code: "placed_twice",
		path: `${NOW}/fold/children/1`,
		change: (def) => {
			now(def).fold.children.push("line");
		},
	},
	"an element nowhere": {
		code: "not_placed",
		path: `${NOW}/spare`,
		change: (def) => {
			now(def).spare = { type: "Divider", props: {} };
		},
	},
	"an element inside itself": {
		code: "cycle",
		path: `${NOW}/two/children/0`,
		change: (def) => {
			now(def).one = { type: "Stack", props: {}, children: ["two"] };
			now(def).two = { type: "Stack", props: {}, children: ["one"] };
		},
	},
	"seven levels": {
		code: "too_deep",
		path: `${NOW}/deep5/children/0`,
		change: (def) => nest(def, 6),
	},
	"a child of a line": {
		code: "no_children",
		path: `${NOW}/line/children`,
		change: (def) => {
			now(def).line.children = [];
		},
	},
	"a press on words": {
		code: "no_press",
		path: `${NOW}/about/on`,
		change: (def) => {
			now(def).about.on = { press: { do: "ask", text: "Hello" } };
		},
	},
	"a repeat in a repeat": {
		code: "bad_repeat",
		path: `${NOW}/card/repeat`,
		change: (def) => {
			now(def).card.repeat = { query: "books" };
		},
	},
	"a name too many on the tabs": {
		code: "tab_count",
		path: `${NOW}/tabs/props/names`,
		change: (def) => {
			now(def).tabs.props.names.push("Third");
		},
	},
	"one limit for two lines": {
		code: "bad_chart",
		path: `${NOW}/chart/props/limit`,
		change: (def) => {
			now(def).chart.props.limit = [600];
		},
	},
	"a path to nowhere": {
		code: "bad_path",
		path: `${NOW}/way/props/value/$state`,
		change: (def) => {
			now(def).way.props.value = { $state: "/data/turned/rows/0" };
		},
	},
	"a number in the place of words": {
		code: "path_type",
		path: `${NOW}/about/props/text/$state`,
		change: (def) => {
			now(def).about.props.text = { $state: "/data/turned/value" };
		},
	},
	"a title from the state": {
		code: "not_bindable",
		path: `${NOW}/top/props/title`,
		change: (def) => {
			now(def).top.props.title = { $state: "/data/newest/text" };
		},
	},
	"custom code on a host that cannot test it": {
		code: "custom_off",
		path: `${MORE}/wheel`,
		change: () => {},
		host: { runner: false },
	},
};
