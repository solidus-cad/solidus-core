import type { Plugin } from "vite";
export declare function routeRequest(url: string, method: string, origin: string, mode?: string): "skip" | "asset" | "page";
export declare const CACHE_PREFIX: string;
export declare function swSource(o: { version: string; precache: string[] }): string;
export declare function precacheList(bundle: Record<string, unknown>): string[];
export declare function buildVersion(fileNames: string[], core: string): string;
export declare function viewerPwa(core: string): Plugin;
