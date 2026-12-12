const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

export const GEAR_ICONS = {
  spur: svg('<circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.8"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1"/>'),
  rack: svg('<path d="M3 15h18v4H3z"/><path d="M4 15v-3h2v3M8 15v-3h2v3M12 15v-3h2v3M16 15v-3h2v3"/>'),
  bevel: svg('<path d="M4 9l8-4 8 4v6l-8 4-8-4z"/><path d="M12 5v14M4 9l8 4 8-4" stroke-dasharray="2 1.5"/>'),
};
