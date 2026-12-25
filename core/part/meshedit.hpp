// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh editing (part/meshedit.cpp).
#pragma once

#include "part/builder.hpp"

namespace cad {

/// Hybrid combination: the tool of a feature (B-rep or mesh) added to, removed from or intersected with a mesh target,
/// by Manifold. The result is the target mesh body (same identifier and names).
Body combineMesh(const BuildContext& ctx, const Body& target, const TopoDS_Shape& tool, bool cut, bool common);

}  // namespace cad
