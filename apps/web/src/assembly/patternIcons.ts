import type { ComponentPatternKind } from "@solidus-cad/sdk";
import { partBench } from "@solidus-cad/bench-part";

/** Icons of the assembly patterns: those of the matching part features. */
const icon = (type: string) => partBench.features.find((f) => f.type === type)?.icon ?? "";

export const PATTERN_ICONS: Record<ComponentPatternKind, string> = {
  linear: icon("linearPattern"),
  circular: icon("circularPattern"),
  points: icon("sketchPattern"),
  curve: icon("curvePattern"),
  mirror: icon("mirror"),
};
