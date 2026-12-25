import { createHash } from "node:crypto";
import type { FrameCode } from "./frame/document.ts";

/** What a definition names the code of a custom part by, and what the host keeps it under. */
export const hashOfCode = ({ html, css, js }: FrameCode): string =>
	createHash("sha256")
		.update(JSON.stringify([html, css, js]), "utf8")
		.digest("hex");
