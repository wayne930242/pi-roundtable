/** The words, marks and records the shell lexer shares with the hold rule. */

/** The words the lexer gives a redirection operator. */
export const REDIRECTS: ReadonlySet<string> = new Set(["<", ">", ">>", "dup"]);

/** A line longer than this or a substitution deeper than this is not read. */
export const MAX_LENGTH = 200_000;
export const MAX_DEPTH = 48;

/** Words that can start a command line before the command itself: `then sudo ls` runs `sudo`. */
export const COMMAND_PREFIX_WORDS: ReadonlySet<string> = new Set([
	"if",
	"then",
	"elif",
	"else",
	"do",
	"while",
	"until",
	"!",
	"coproc",
	"function",
]);

/** Words that can come before `case` or `esac` in a command that is still at its start. */
export const KEYWORDS_BEFORE_CASE: ReadonlySet<string> = new Set([
	...COMMAND_PREFIX_WORDS,
	"time",
]);

/**
 * Follows the `$(` or backtick a word keeps in place of a substitution that the shell running the
 * line expands, so a `bash -c` script holding it is built at run time; a `$(` that came from single
 * quotes or an escape has no mark, and the inner shell is the one that runs it.
 */
export const EXPANDED = "\uE000";

/** The commands of a line, or `unreadable` when the lexer could not tell what bash would run. */
export interface Lexed {
	commands: string[][];
	/** Positions of `>` words that also open their targets for input, by simple command. */
	readWrite: ReadonlyMap<string[], ReadonlySet<number>>;
	unreadable: boolean;
	/** Whether the line evaluates arithmetic (`(( ))`, `$(( ))`, `$[ ]`), which runs a `$(` held in a variable's value. */
	arithmetic: boolean;
	/** Whether a `$(` or a backtick stands as text where no shell expands it (single quotes, an escape), which a value can carry into arithmetic. */
	literalSubstitution: boolean;
}

/** A here-document waiting for the end of its line. */
export interface Pending {
	owner: number;
	delimiter: string;
	quoted: boolean;
	stripTabs: boolean;
}

/** What every lexer of one line shares: how deep the substitutions go, and what the line turned out to hold. */
export class Shared {
	depth = 0;
	arithmetic = false;
	literalSubstitution = false;
	readonly readWrite = new Map<string[], Set<number>>();

	/** Keep the write word for existing consumers. A quoted `<>` is an argument, never a redirect. */
	redirect(words: string[], op: string) {
		if (op === "<>") {
			const positions = this.readWrite.get(words) ?? new Set<number>();
			positions.add(words.length);
			this.readWrite.set(words, positions);
			words.push(">");
		} else words.push(op);
	}
}
