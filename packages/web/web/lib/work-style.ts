import css from "../styles/work-index.css" with { type: "text" };
import { installStyle } from "./lazy-style.ts";

/** The rows of the task lists. The board draws them, and the steady shell puts its own look after them. */
export const installWorkStyle = () => installStyle("work-index", css);
