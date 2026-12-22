/** Excerpts can start or stop inside a Markdown block. Never rewrite the message itself. */
export function listPreview(text: string): string {
	return text
		.split(/\r?\n/)
		.map((line) => {
			let value = line.trim();
			if (
				/^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/.test(value) ||
				/^\|\s*:?-+:?\s*\|?$/.test(value) ||
				/^(```|~~~)/.test(value)
			)
				return "";
			if (value.startsWith("|") || value.endsWith("|") || value.includes(" | "))
				value = value.replaceAll("|", " ");
			return value
				.replace(/!?\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*(?:\)|$)/g, "$1")
				.replace(/^(?:>\s*)+/g, "")
				.replace(/^#{1,6}\s+/, "")
				.replace(/^(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, "")
				.replace(/[*`]|~~|__/g, "")
				.replace(/(^|\s)_([^_]+)_(?=\s|$)/g, "$1$2");
		})
		.join(" ")
		.replace(/\s+/g, " ")
		.trim();
}
