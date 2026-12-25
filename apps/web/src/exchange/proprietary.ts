/**
 * Closed formats: their geometry is in the B-rep of a proprietary kernel (Parasolid for SolidWorks,
 * ShapeManager for Fusion). The kernel does not read them; the external converter may (converter.ts). Without it,
 * the import explains how to get a STEP out of the original application.
 */
export interface ClosedFormat {
  app: "SolidWorks" | "Fusion" | "Solid Edge";
  /** i18n key of the export path in the original application. */
  how: "import.howSolidworks" | "import.howFusion" | "import.howSolidedge";
}

const CLOSED: [RegExp, ClosedFormat][] = [
  [/\.(sldprt|sldasm)$/i, { app: "SolidWorks", how: "import.howSolidworks" }],
  [/\.(f3d|f3z)$/i, { app: "Fusion", how: "import.howFusion" }],
  // Part, sheet metal, assembly, weldment. Parasolid in a compound document: no reader yet, cadmpeg included.
  [/\.(par|psm|asm|pwd)$/i, { app: "Solid Edge", how: "import.howSolidedge" }],
];

export const closedFormat = (name: string): ClosedFormat | undefined => CLOSED.find(([re]) => re.test(name))?.[1];

/**
 * Formats no reader opens, the kernel nor cadmpeg: JT (Siemens visualization format, B-rep in a proprietary
 * compressed segment). i18n key of the message that says what to ask for instead.
 */
export const unreadableFormat = (name: string): "import.jt" | undefined => (/\.jt$/i.test(name) ? "import.jt" : undefined);
