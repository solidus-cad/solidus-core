// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#pragma once

#include "part/builder.hpp"

#include <TopoDS_Shape.hxx>

#include <string>

namespace cad {

/// STEP AP242 of `shape` with semantic PMI: the 3D dimensions of the application (PmiNote), as AP242 dimensional
/// characteristics on the faces they measure (written without XCAF, from the entities of the STEP writer).
///
/// `dims`: [{ kind: "distance" | "diameter" | "radius" | "angle", points: [[x, y, z], …] (coordinates of the shape),
///            value (mm or degrees), dir?: [x, y, z] (measured direction of a distance), elements?: ["face" | "edge" |
///            "axis", …] (angle), tol?: { plus, minus } (signed deviations, mm or degrees) | { fit: "H7" },
///            presentation?: { segments: [[p, q], …], polylines: [[p, …], …], label: p, text } (graphic presentation:
///            the lines of the 3D view and the label, written as polylines in an annotation plane) }]
///
/// Each anchor point designates the closest face (an edge for an "edge" element of an angle; a cylinder, sphere,
/// cone or torus of the right radius for a diameter). Returns { step: text of the file, written: count, presented: count with a presentation, skipped:
/// [{ index, reason }] } with reason "noFace" (no face near a point) or "sameFace" (both points on the same face).
Json exportStepPmi(const TopoDS_Shape& shape, const Json& dims);

}  // namespace cad
