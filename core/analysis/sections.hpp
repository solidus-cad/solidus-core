// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Exact planar sections of a B-rep (query "planarSections" of core/document/query.cpp): the shape is cut by planes
// normal to an axis (BRepAlgoAPI_Section), the section edges are sampled on their exact curves within a chord tolerance
// (GCPnts_QuasiUniformDeflection) and chained into closed loops. Used by the non-circular turning of the CAM module,
// which reads the profile of the part on these sections instead of the facets of its mesh.
#pragma once

#include <TopoDS_Shape.hxx>
#include <gp_Ax3.hxx>

#include <stdexcept>
#include <vector>

namespace cad {

/// Named error: the sections exceed their budget (time, number of levels or of points).
class SectionsBudgetError : public std::runtime_error {
 public:
  using std::runtime_error::runtime_error;
};

struct PlanarSectionsOptions {
  /// Largest distance (mm) between the exact curve and the chords of its sampling.
  double deflection = 0.001;
  /// Time budget (s) of all the sections.
  double seconds = 60;
  /// Most points returned (all levels).
  size_t maxPoints = 20'000'000;
};

struct PlanarSections {
  /// Per level, in order: number of loops, then per loop its number of points and the points (x, y) in the frame of the
  /// plane (origin of `frame` moved by the level along its direction, axes X and Y of `frame`). A closed loop does not
  /// repeat its first point; the orientation of the loops is not significant.
  std::vector<double> data;
  /// Chains of section edges that did not close (left out of `data`).
  int open = 0;
};

/// Most levels of one request.
constexpr size_t MAX_SECTION_LEVELS = 5000;

/// Sections of `shape` by the planes normal to `frame.Direction()` at the heights `levels` (mm, along the direction
/// from `frame.Location()`). Throws SectionsBudgetError beyond the budget, std::runtime_error if a section fails.
PlanarSections planarSections(const TopoDS_Shape& shape, const gp_Ax3& frame, const std::vector<double>& levels, const PlanarSectionsOptions& options = {});

}  // namespace cad
