// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Bridge between the bodies of cad-core and Manifold (third_party/manifold, Apache-2.0): booleans, plane cuts and
// simplification of triangle meshes. A B-rep body is meshed finely on a copy (the cached body keeps its own display
// triangulation), a mesh body gives its triangles as they are.
#pragma once

#include "part/meshbody.hpp"

#include <manifold/manifold.h>

#include <TopoDS_Shape.hxx>

namespace cad {

/// Triangles of any body: the triangulation of its mesh faces, and its B-rep faces meshed on a copy with `deflection`
/// (<= 0: a tenth of the display deflection). Nodes shared by adjacent faces are merged.
TriMesh trianglesOf(const TopoDS_Shape& shape, double deflection = 0);

/// Manifold of a closed, oriented mesh; FeatureError if the mesh is open or not manifold.
manifold::Manifold toManifold(const TriMesh& mesh);

TriMesh fromManifold(const manifold::Manifold& m);

}  // namespace cad
