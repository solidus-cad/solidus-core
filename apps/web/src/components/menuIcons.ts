/** Icons of the frequent actions shown in the row at the top of the part context menus (24×24, stroke `currentColor`). */
const svg = (body: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round">${body}</svg>`;

export const EDIT_ICON = svg('<path d="m14 4 6 6-10 10H4v-6z"/><path d="m12 6 6 6"/>');
export const DIMS_ICON = svg('<path d="M4 7v10M20 7v10M4 12h16"/><path d="m7 9-3 3 3 3M17 9l3 3-3 3"/>');
