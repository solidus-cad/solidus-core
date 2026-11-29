// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Feature recognition on a B-rep solid imported from STEP (a "dumb" solid without history): the features of a feature
// tree that rebuild it, for the "Rebuild the tree" assistant of ext/mesh. Version 1: prismatic and turned parts.
//
// Steps, each one on the result of the previous one:
//  1. fillets (cylindrical or toroidal faces of less than half a turn, tangent to their neighbours) and equal-distance
//     chamfers (narrow planar faces making the same angle with their two neighbours) are recognized, then removed
//     (BRepAlgoAPI_Defeaturing); the sharp edges they leave are their references;
//  2. holes (concave cylinders of a full turn, with the annular faces and bottoms of the same axis) likewise;
//  3. the remaining core is either a prism along a direction (all its faces caps perpendicular to it or walls parallel
//     to it): the base is its silhouette extruded over its height, the pockets are what is missing from each slab
//     between two cap levels, merged over consecutive slabs; or a solid of revolution: its half-section revolved.
// The decomposition is computed once, deterministically: no enumeration of alternative trees or orders.
//
// Output (JSON):
//  { kind: "prism" | "revolve" | "none", volume,
//    features: [
//      { type: "base", method: "extrude", plane: { p, n }, depth, profile }   or
//      { type: "base", method: "revolve", plane: { p, n }, axis: { p, d }, profile },
//      { type: "pocket", plane, depth, profile },
//      { type: "hole", plane, depth, diameter, center },
//      { type: "chamfer", distance, edges: [{ p, d, size }] },
//      { type: "fillet", radius, edges: [{ p, d, size }] } ],
//    unrecognized: [{ what, faces }] }
// `profile`: curves in 3D, read in the sketch plane by projection: { type: "line", a, b }, { type: "circle", c, r, n },
// { type: "arc", c, r, n, a, b } (counterclockwise around n from a to b); other curves are cut into lines
// (`approximate`: true on the feature).
#pragma once

#include "part/builder.hpp"

#include <TopoDS_Shape.hxx>

namespace cad {

Json recognizeFeatures(const TopoDS_Shape& solid);

}  // namespace cad
