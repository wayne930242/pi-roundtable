import { DeviceCopies } from "../lib/pocket-copies.ts";
import { local, SPACES } from "../lib/pocket-device.ts";

/**
 * What one login keeps of its Spaces on this device: words not saved yet, and the page it was at.
 * The rules are the notebook's (`lib/pocket-device.ts`): another login, or none, drops all of it, and
 * a page that outlives its login neither reads nor writes any more. Each page keeps a copy of its own.
 */
export class Device extends DeviceCopies<unknown> {
	constructor(owner: string, storage = local()) {
		super(owner, storage, SPACES);
	}
	/** The names that begin so and have words kept, whichever page wrote them. */
	override names(start = ""): string[] {
		return super.names().filter((name) => name.startsWith(start));
	}
}

interface Words<T> {
	/** What stands here once the copies of several pages were found, and when there are none. */
	join(copies: readonly NonNullable<T>[]): T;
	/** Whether there is anything to keep. */
	held(words: T): boolean;
}

/**
 * The words that stand in one place of this page. The device has a copy of them for as long as there
 * are any, and other pages of this login have copies of their own: none is lost by what is typed,
 * sent or let go in another one. A page that is loaded finds all of them.
 */
export class KeptWords<T> {
	now: T;
	/** He typed or sent something here since the page loaded. If not, this is what the device has. */
	#own = false;
	constructor(
		private readonly device: Device,
		private readonly name: string,
		private readonly how: Words<T>,
	) {
		this.now = this.#found();
	}
	#found(): T {
		return this.how.join(
			this.device
				.read(this.name)
				.filter((copy) => typeof copy === "object" && copy !== null) as [],
		);
	}

	/** What stands here from now on, by something he did. A full device keeps nothing, and the page still does. */
	take(next: T): void {
		this.now = next;
		this.#own = this.how.held(next);
		if (this.#own) this.device.keep(this.name, next);
		else this.device.drop(this.name);
	}
	/** The same words, told of otherwise. */
	turn(next: T): void {
		if (this.#own) this.take(next);
		else this.now = next;
	}
	/**
	 * Follows what other pages did. What he typed here is kept again if one of them wrote over it or
	 * let it go. A copy that nobody touched here becomes what the device has now: then this is true.
	 */
	follow(): boolean {
		if (this.#own) {
			if (!this.device.stands(this.name)) this.take(this.now);
			return false;
		}
		if (!this.device.lost(this.name)) return false;
		this.now = this.#found();
		return true;
	}
}
