import type { RecordAdd, SpaceRecord } from "../../../src/api-types.ts";
import type {
	FrameWrite,
	WriteAnswer,
} from "../../../src/space/frame/writes.ts";
import type { Kind } from "../../../src/space/types.ts";
import { translate as t } from "../../lib/messages.ts";
import type { Wording } from "../custom-place.tsx";
import type { OpenSpace } from "../open-space.ts";
import type { Ask, Refused } from "../writes.ts";
import { cutTo } from "./cut.ts";

const TOLD = 80;

/** What a custom part saves, as any form of the page would. */
export class PartWrites {
	/** An add whose answer is not known. */
	#doubt: RecordAdd | undefined;
	/** The desk calls added with this same receipt, even if the frame has since closed. */
	readonly #repeated = new WeakSet<SpaceRecord>();
	constructor(
		private readonly space: OpenSpace,
		private readonly wording: Wording,
	) {}

	readonly write = async (write: FrameWrite): Promise<WriteAnswer> => {
		if (this.space.preview)
			return { ok: false, say: t("This is a preview. Nothing is recorded.") };
		if (
			Object.values(write.vals).some(
				(value) => typeof value === "string" && invisible(value),
			)
		)
			return {
				ok: false,
				say: t("Remove invisible characters before saving."),
			};
		return write.do === "add" ? this.#add(write) : this.#change(write);
	};

	async #add({
		kind,
		vals,
	}: Extract<FrameWrite, { do: "add" }>): Promise<WriteAnswer> {
		const known = this.#doubt;
		// The part only learns that it went wrong, and he presses again: it is still the same record.
		const isSame =
			known?.kind === kind &&
			JSON.stringify(known.vals) === JSON.stringify(vals);
		const body = isSame
			? known
			: {
					requestId: crypto.randomUUID(),
					kind,
					at: new Date().toISOString(),
					vals,
				};
		const ask: Ask = {
			method: "POST",
			path: `spaces/${this.space.id}/records`,
			body,
		};
		const outcome = await this.space.send(ask);
		if (outcome.is === "lost") {
			this.#doubt = body;
			const say = t("Not sure whether it was saved.");
			this.space.unsure(say, () => void this.#again(ask));
			return { ok: false, say };
		}
		this.#doubt = undefined;
		if (outcome.is === "saved") {
			if (isSame) this.#repeated.add(outcome.record);
			return { ok: true, saved: outcome.record };
		}
		return { ok: false, say: this.#refused(outcome, kind) };
	}
	async #again(ask: Ask): Promise<void> {
		const outcome = await this.space.send(ask);
		if (outcome.is === "lost") {
			this.space.unsure(
				t("Not sure whether it was saved."),
				() => void this.#again(ask),
			);
			return;
		}
		if (this.#doubt?.requestId === ask.body.requestId) this.#doubt = undefined;
		if (outcome.is === "saved") this.added(outcome.record, true);
		else this.space.say(this.wording.refusalText(outcome));
	}
	async #change({
		record,
		version,
		vals,
	}: Extract<FrameWrite, { do: "change" }>): Promise<WriteAnswer> {
		const { space } = this;
		const ask = space.change({ id: record, version }, vals);
		let outcome = await space.send(ask);
		if (outcome.is === "saved")
			space.done(
				t("Changed: {text}", { text: this.#text(outcome.record).all }),
			);
		else if (outcome.is === "lost")
			outcome = await space.settle(ask, t("It was saved after all."));
		if (outcome.is === "saved") return { ok: true, saved: outcome.record };
		return {
			ok: false,
			say:
				outcome.is === "lost"
					? t("Not sure whether it was saved.")
					: this.wording.refusalText(outcome),
		};
	}

	/** Tells what the server saved, whatever the part shows of it. */
	readonly added = (
		record: SpaceRecord,
		again = this.#repeated.has(record),
	): void => {
		this.space.added(record, again, this.#text(record));
	};
	/** Use the saved values, not the rounded numbers of a table or chart. */
	#text({ kind: id, text, vals }: SpaceRecord) {
		const kind = this.space.kind(id);
		const line =
			kind?.show.replace(/\{([^{}]+)\}/g, (_, key: string) =>
				String(vals[key] ?? "—"),
			) ?? text;
		const pieces = [line];
		for (const [key, raw] of Object.entries(vals)) {
			if (kind && inLine(kind, key)) continue;
			const field = kind?.fields.find((f) => f.id === key);
			const value =
				typeof raw === "number" || !field
					? [raw, field?.unit].filter((v) => v !== undefined).join(" ")
					: this.wording.toldValue(field, raw);
			pieces.push(`${field?.name ?? key} ${value}`);
		}
		const short = pieces
			.map((piece) => {
				const cut = cutTo(piece, TOLD);
				return cut.left
					? `${cut.text} (${t("{count} more characters", { count: cut.left })})`
					: piece;
			})
			.join(" · ");
		return { short, all: pieces.join(" · ") };
	}
	#refused(outcome: Refused, id: string): string {
		const { faultsOf, refusalText } = this.wording;
		const kind = this.space.kind(id);
		return [
			refusalText(outcome),
			...Object.values(kind ? faultsOf(kind, outcome.fields ?? {}) : {}),
		].join(" ");
	}
}
const inLine = ({ show }: Kind, field: string) => show.includes(`{${field}}`);

// Validate without changing what gets saved. A family can combine skin tones even
// where the recommended emoji list has no single glyph for that combination.
const joined =
	/\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?(?:\u200d\p{Extended_Pictographic}\ufe0f?\p{Emoji_Modifier}?)+/gu;
// ECMAScript has no Canonical_Combining_Class escape. In canonical order
// only Virama (9) moves both before a class-10 mark and after a class-8 mark.
function virama(mark: string): boolean {
	return (
		mark !== "\u05b0" &&
		mark !== "\u3099" &&
		`\u05b0${mark}`.normalize("NFD") === `${mark}\u05b0` &&
		`${mark}\u3099`.normalize("NFD") === `\u3099${mark}`
	);
}
const joiningLetter =
	/[\p{Letter}&&[\p{scx=Arabic}\p{scx=Syriac}\p{scx=Mongolian}]]/v;
// Check the original neighbours before stripping any emoji or whitespace.
const scriptJoin =
	/(\p{Letter})(\p{Mark}*)[\u200c\u200d](?=(\p{Mark}*)(\p{Letter}))/gu;
function contextual(
	whole: string,
	left: string,
	before: string,
	after: string,
	right: string,
) {
	return (joiningLetter.test(left) && joiningLetter.test(right)) ||
		[...before, ...after].some(virama)
		? left + before
		: whole;
}
const invisible = (text: string) =>
	!text.isWellFormed() ||
	/[\u2800\p{Cc}\p{Cf}\p{Cn}\p{Default_Ignorable_Code_Point}]/u.test(
		text
			.replace(scriptJoin, contextual)
			.replace(joined, "")
			.replace(
				/\p{RGI_Emoji}|\p{Unified_Ideograph}[\u{e0100}-\u{e01ef}]|\p{Emoji}\ufe0e|[\r\n\t]/gv,
				"",
			),
	);
