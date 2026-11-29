import type { MateType } from "@solidus-cad/sdk";

/** Icon (24 × 24, stroke) of the assembly ribbon and tree. */
export const asmSvg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

/** Icons of the constraint types: the ribbon buttons and the rows of the tree. */
export const MATE_ICONS: Record<MateType, string> = {
  coincident: asmSvg('<path d="M3 14h18M3 10h18"/><path d="M8 6v4M16 18v-4"/>'),
  concentric: asmSvg('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/>'),
  distance: asmSvg('<path d="M4 6h16M4 18h16M12 7v10"/><path d="m10 9 2-2 2 2M10 15l2 2 2-2"/>'),
  angle: asmSvg('<path d="M4 20h16M4 20 16 6"/><path d="M10 20a6 6 0 0 0-2-4.5"/>'),
  parallel: asmSvg('<path d="M7 4 4 20M15 4l-3 16"/>'),
  perpendicular: asmSvg('<path d="M4 20h16M12 20V4"/>'),
  gear: asmSvg('<circle cx="8" cy="12" r="4"/><circle cx="17" cy="12" r="3"/><path d="M8 6v-1M8 19v-1M2 12h1M13 9l2-1M13 15l2 1"/>'),
  belt: asmSvg('<circle cx="7" cy="12" r="3.5"/><circle cx="18" cy="12" r="2.5"/><path d="M7 8.5 18 9.5M7 15.5 18 14.5"/>'),
  rackpinion: asmSvg('<circle cx="12" cy="8" r="4"/><path d="M3 16h18v3H3zM5 16v-1.5h2V16M9 16v-1.5h2V16M13 16v-1.5h2V16M17 16v-1.5h2V16"/>'),
};

/** "Fixed" (pin), rotation lock, broken constraint. */
export const FIXED_ICON = asmSvg('<path d="M12 21v-7M8 3h8l-1 5 3 3H6l3-3z"/>');
export const LOCK_ICON = asmSvg('<rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>');
export const BROKEN_ICON = asmSvg('<path d="M12 4 21 20H3z"/><path d="M12 10v4M12 17v.5"/>');
