/**
 * Which program this surface fronts (Claude Code or claude-pi), and the surface it opens for it.
 */
import { profile } from "./paths.js";

export const PROFILE = profile();

/** The surface: inline like a program's output, and styled by Tern as an agent session. */
export const SURFACE = { id: PROFILE.id, mode: "inline", title: PROFILE.name, role: "omp.session", font: "sans" } as const;
