const svg = (body: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

/** 3D printer: frame, gantry, nozzle above a part on the plate. */
export const PRINT_ICON = svg('<path d="M4 21V4h16v17"/><path d="M4 8h16"/><path d="M11 8v3h2V8"/><path d="M12 11v1.5"/><path d="M8 18h8l-1.5-4h-5z"/><path d="M3 21h18"/>');
