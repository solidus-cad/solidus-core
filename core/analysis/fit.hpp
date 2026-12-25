// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Fitting of primitives (plane, cylinder, cone, sphere) on points sampled on a surface, with their normals:
// least squares, then the points far from the first fit are dropped and the primitive is fitted again (trimmed least
// squares, robust to the edges of a region that overflow onto a fillet or a neighbouring face).
//
// The primitive is a value computed once (reverse engineering, ext/mesh): it is never linked back to the data it comes
// from (see "Patent design constraints", ext/account/docs/ARCHITECTURE-official.md).
#pragma once

#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>

#include <optional>
#include <string_view>
#include <vector>

namespace cad {

enum class PrimitiveKind { Plane, Cylinder, Cone, Sphere };

/// Fitted primitive.
///  - plane: `origin` on the plane, `axis` its normal (side of the given normals);
///  - cylinder: `origin` on the axis, `axis` its direction, `radius`;
///  - cone: `origin` = apex, `axis` from the apex into the cone, `angle` = half-angle (radians);
///  - sphere: `origin` = center, `radius`.
struct Primitive {
  PrimitiveKind kind = PrimitiveKind::Plane;
  gp_Pnt origin;
  gp_Dir axis;
  double radius = 0;
  double angle = 0;
};

std::optional<PrimitiveKind> primitiveKind(std::string_view name);
const char* primitiveName(PrimitiveKind kind);

/// Unsigned distance from `p` to the surface of the primitive.
double distanceTo(const Primitive& s, const gp_Pnt& p);
/// Normal of the primitive at the point of its surface closest to `p` (outward for a cylinder, cone and sphere, the
/// fitted side for a plane).
gp_Dir normalAt(const Primitive& s, const gp_Pnt& p);

/// Fits a primitive of `kind` on `points` (with their `normals`, same size, used to find the axis of a cylinder or a
/// cone and to orient a plane). nullopt when the points do not define it (too few, aligned, cylinder axis undefined…).
std::optional<Primitive> fitPrimitive(PrimitiveKind kind, const std::vector<gp_Pnt>& points, const std::vector<gp_Dir>& normals);

}  // namespace cad
