import { createSignal } from "solid-js";

/** Tab open in the bottom bar of the viewer mode (null: view only). */
const [openTab, setOpenTab] = createSignal<string | null>(null);
export { openTab as viewerTab };
export const openViewerTab = (id: string | null): void => void setOpenTab(id);
