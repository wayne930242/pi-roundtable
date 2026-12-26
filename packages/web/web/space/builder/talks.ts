import type {
	PlanTurn,
	TalkTurn,
	VersionUsed,
} from "../../../src/api-types.ts";
import { translate as t } from "../../lib/messages.ts";
import { currentRoute, navigate } from "../../lib/router.ts";
import { signal } from "../../lib/signal.ts";
import { toast } from "../../lib/toast.ts";
import type { SpacesBook } from "../book.ts";
import { tell } from "../notice.ts";
import { newId } from "../writes.ts";
import { askOnce } from "./asks.ts";
import { Talk, type TalkHost } from "./talk.ts";
import { faultText, unheard, versionRefused, wentBackOne } from "./wording.ts";

/** How often a talk at work is read while the server cannot tell of a change. */
const POLL_MS = 4000;
const NEW = "new";

/** How a talk that stands open is seen: beside the page, or over it on a phone. */
export type Seen = "beside" | "over";
export interface OpenTalk {
	talk: Talk;
	/** Where it stands: at this Space, or at the shelf. */
	at: string | null;
}

/** He is writing on the page, which is then not turned under his hands. */
const typing = (): boolean => {
	const field = document.activeElement;
	return (
		(field instanceof HTMLInputElement ||
			field instanceof HTMLTextAreaElement) &&
		!field.closest(".space-helper") &&
		field.value !== ""
	);
};

/** The talks of one login with the Builder, which of them stands open, and what becomes of its plans. */
export class Talks implements TalkHost {
	readonly #changed = signal();
	readonly subscribe = this.#changed.subscribe;
	revision = 0;
	/** The server has a Builder for this person. */
	on = false;
	open: OpenTalk | undefined;
	/** An overtaken return needs the current sheet, not an automatic retry. */
	versions: string | undefined;
	readonly stamps = new Map<string, number>();
	/** The last change of the open talk, for a screen reader. */
	news = "";
	readonly #all = new Map<string, Talk>();
	#seen: { how: Seen } | undefined;
	#away = false;
	#poll: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly book: SpacesBook) {
		book.ended.addEventListener("abort", () => clearTimeout(this.#poll));
	}
	get server() {
		return this.book.server;
	}
	get device() {
		return this.book.device;
	}
	get ended() {
		return this.book.ended;
	}

	/** The talk about a Space, or the one not made yet; read when it is first asked for. */
	of(space: string | null): Talk {
		const name = space ?? NEW;
		let talk = this.#all.get(name);
		if (!talk) {
			talk = new Talk(space, this);
			this.#all.set(name, talk);
			void talk.load();
		}
		return talk;
	}
	/** What the Space of a talk is called; none while it is not made. */
	nameOf({ space }: Talk): string | undefined {
		if (space === null || space.startsWith("new:")) return undefined;
		const card = this.book.cards?.find(({ id }) => id === space);
		return card?.name ?? this.book.space(space).view?.name ?? "";
	}
	/** Opens the talk about a Space in it, or the one about a new Space at the shelf. */
	show(space: string | null): void {
		this.news = "";
		const talk = this.of(space);
		this.open = { talk, at: space };
		if (talk.state === "gone") void talk.load();
		this.#emit();
	}
	hide(): void {
		if (!this.open) return;
		this.open = undefined;
		this.#emit();
	}
	/** The open talk is in view, until what this returns is called. */
	watch(how: Seen): () => void {
		const seen = { how };
		this.#seen = seen;
		return () => {
			if (this.#seen === seen) this.#seen = undefined;
		};
	}

	// ── What the server tells ──

	/** These talks changed, by the names a frame gives them. */
	changed(names: readonly string[]): void {
		for (const name of names) {
			this.stamps.set(name, (this.stamps.get(name) ?? 0) + 1);
			const talk = this.#all.get(name);
			const read = talk?.load();
			// A frame names the talk, not the change. A draft or an unopened book can change the shelf.
			if (name === NEW) continue;
			if (
				!talk ||
				name.startsWith("new:") ||
				this.book.cards?.find((card) => card.id === name)?.waiting
			)
				this.book.changed([]);
			else
				void read?.then(() => {
					if (
						!this.ended.aborted &&
						talk.drawn &&
						talk.turns.some((turn) => turn.kind === "me" && turn.from)
					)
						this.book.changed([]);
				});
		}
		this.#emit();
	}
	again(): void {
		for (const talk of this.#all.values()) void talk.load();
	}
	/** Whether the server cannot tell of changes: then what is at work is asked after. */
	set away(away: boolean) {
		this.#away = away;
		this.#follow();
	}
	#follow(): void {
		if (!this.#away || this.#poll !== undefined || this.ended.aborted) return;
		const busy = [...this.#all.values()].filter((talk) => talk.working);
		if (!busy.length) return;
		this.#poll = setTimeout(async () => {
			await Promise.all(busy.map((talk) => talk.load()));
			this.#poll = undefined;
			this.#follow();
		}, POLL_MS);
	}

	/** Where words stand that nobody has taken. */
	held(): string[] {
		return [...this.#all.values()].flatMap((talk) => talk.held ?? []);
	}
	follow(): void {
		for (const talk of this.#all.values()) talk.follow();
	}

	// ── What a talk tells ──

	/** The next change is news again, also when it reads like the last one. */
	began(): void {
		this.news = "";
		this.#emit();
	}
	told(talk: Talk): void {
		if (talk.state === "ready") this.on = true;
		else if (talk.state === "gone" && talk.space === null) this.on = false;
		this.#follow();
		this.#emit();
	}
	made(talk: Talk, { live }: PlanTurn): void {
		if (!live) return;
		if (talk.space?.startsWith("new:") && this.book.last === talk.space)
			this.book.last = live.space;
		const other = this.#all.get(live.space);
		this.#all.delete(talk.space ?? NEW);
		this.#all.set(live.space, talk);
		talk.moveTo(live.space, other);
		if (other && this.open?.talk === other) this.open = { ...this.open, talk };
		void this.book.load();
		this.#emit();
	}
	turned(talk: Talk, turn: TalkTurn, was: PlanTurn): void {
		const seen = this.open?.talk === talk ? this.#seen?.how : undefined;
		if (turn.kind === "plan" && turn.live && turn.state === "live") {
			this.#live(talk, turn, seen);
			return;
		}
		const news = newsOf(turn, was);
		if (!news) return;
		if (seen) this.#tell(news.text);
		else if (news.calls)
			toast(
				news.text,
				turn.kind === "plan" && turn.why ? "danger" : "info",
				{ label: t("Show"), run: () => this.#visit(talk) },
				this.ended,
			);
	}
	#tell(news: string): void {
		this.news = news;
		this.#emit();
	}
	/** Goes to where a talk is held, and opens it. */
	#visit(talk: Talk): void {
		const { space } = talk;
		const route = currentRoute();
		if (route.pane !== "space" || (route.key ?? null) !== space)
			navigate("space", space ?? undefined);
		this.show(space);
	}

	// ── What went live ──

	#live(talk: Talk, turn: PlanTurn, seen: Seen | undefined): void {
		const fresh = turn.live?.before === null;
		// A new Space opens on a page of its own, which would take the box from under his words.
		if (seen && this.open?.at?.startsWith("new:") && !talk.text) {
			void this.look(turn, true);
			return;
		}
		if (seen === "beside" && !typing() && !(fresh && talk.text)) {
			void this.look(turn, true);
			return;
		}
		if (turn.live) void this.book.space(turn.live.space).load();
		const text = t("Done. The new look is up.");
		if (seen) this.#tell(text);
		else
			toast(
				text,
				"info",
				{ label: t("Have a look"), run: () => void this.look(turn, true) },
				this.ended,
			);
	}
	/** Shows the page a plan made and what is new on it. `told`: with a notice that takes it back. */
	async look({ live }: PlanTurn, told = false): Promise<void> {
		if (!live) return;
		const over = this.#seen?.how === "over";
		if (over) this.hide();
		else if (this.open?.talk.space === live.space)
			this.open = { ...this.open, at: live.space };
		const route = currentRoute();
		if (route.pane !== "space" || route.key !== live.space)
			navigate("space", live.space, {
				replace: route.pane === "space" && !!route.key?.startsWith("new:"),
			});
		this.#emit();
		const space = this.book.space(live.space);
		await space.load();
		if (this.ended.aborted || space.view?.version !== live.version) return;
		space.point(live.page, live.fresh);
		if (!told && !over) return;
		const { before, version } = live;
		tell(
			before === null
				? t("{name} is ready", { name: space.view.name })
				: withUndo(t("Done. The new look is up."), live.undoDisclosure),
			before === null
				? undefined
				: () =>
						void this.back(
							live.space,
							before,
							version,
							wentBackOne(),
							live.undoMark,
						),
			this.ended,
		);
	}

	/** Makes an earlier version live again; `from` is the one he saw. The notice of it takes it back. */
	async back(
		id: string,
		n: number,
		from: number,
		said: string,
		mark?: string,
	): Promise<void> {
		const body = { requestId: newId(), from, ...(mark && { mark }) };
		const ask = async (): Promise<void> => {
			const outcome = await askOnce<VersionUsed>(
				this.server,
				`spaces/${id}/versions/${n}/use`,
				body,
			);
			if (this.ended.aborted) return;
			const danger = (text: string, action?: Parameters<typeof toast>[2]) =>
				toast(text, "danger", action, this.ended);
			if (outcome.is === "lost") {
				danger(
					outcome.signedOut
						? unheard(outcome)
						: t("Not sure whether that went through."),
					{ label: t("Ask again"), run: () => void ask() },
				);
				return;
			}
			void this.book.load();
			await this.book.space(id).load();
			if (this.ended.aborted) return;
			if (outcome.is === "refused") {
				if (outcome.code === "changed") {
					this.versions = id;
					this.changed([id]);
				}
				danger(versionRefused(outcome.code));
				return;
			}
			const { version, before } = outcome.answer;
			if (this.#seen?.how === "over") this.hide();
			tell(
				withUndo(said, outcome.answer.undoDisclosure),
				() =>
					void this.back(
						id,
						before,
						version,
						t("Taken back. It is as before."),
						outcome.answer.undoMark,
					),
				this.ended,
			);
		};
		await ask();
	}

	#emit(): void {
		this.revision += 1;
		this.#changed.emit();
	}
}

function withUndo(text: string, lines?: string[]) {
	return lines?.length
		? `${text} ${t("If you undo this: {what}", { what: lines.join(" ") })}`
		: text;
}

/** What a change of a plan says in a few words. `calls`: he hears of it wherever he is. */
function newsOf(
	turn: TalkTurn,
	was: PlanTurn,
): { text: string; calls: boolean } | undefined {
	if (turn.kind !== "plan")
		return { text: t("The Helper has a question"), calls: true };
	switch (turn.state) {
		case "open":
			return { text: t("The drawing is ready"), calls: true };
		case "building":
			return { text: t("It is being built"), calls: false };
		case "stopped":
			return { text: t("Stopped. Nothing was put up."), calls: false };
		case "failed":
			return {
				text:
					was.state === "building"
						? t("It did not work out. Nothing was put up.")
						: turn.why
							? faultText(turn.why)
							: t("It did not work out. Nothing was put up."),
				calls: true,
			};
		case "replaced":
			return turn.why ? { text: faultText(turn.why), calls: true } : undefined;
		case "thinking":
		case "live":
			return undefined;
	}
}
