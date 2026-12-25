// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Analyses of a triangle mesh for reverse engineering (ext/mesh, queries of core/document/query.cpp):
//  - segmentation into smooth regions (separated by edges sharper than an angle);
//  - region of a primitive grown from a picked triangle (fitted, then extended to the neighbouring triangles that lie
//    on it, fitted again);
//  - section by a plane (closed or open polylines);
//  - signed distance of points to a reference mesh (deviation map), through a tree of bounding boxes.
#pragma once

#include "analysis/fit.hpp"
#include "part/meshbody.hpp"

#include <gp_Dir.hxx>
#include <gp_Pnt.hxx>

#include <array>
#include <memory>
#include <optional>
#include <vector>

namespace cad {

/// Neighbourhood of the triangles of a mesh: unit normals, areas, and the neighbour across each edge (k: edge from
/// corner k to corner k + 1; -1: boundary or non-manifold edge).
struct MeshTopology {
  std::vector<gp_XYZ> normals;
  std::vector<double> areas;
  std::vector<std::array<int32_t, 3>> neighbors;
};
MeshTopology meshTopology(const TriMesh& mesh);

/// Smooth regions: triangles joined across edges whose dihedral angle is below `angleDeg`. Region of each triangle,
/// numbered from 0 by decreasing area.
std::vector<int32_t> segmentMesh(const TriMesh& mesh, const MeshTopology& topo, double angleDeg);

/// Triangle closest to `p` (-1 for an empty mesh).
int32_t nearestTriangle(const TriMesh& mesh, const gp_Pnt& p);

struct RegionFit {
  Primitive primitive;
  std::vector<int32_t> triangles;
};
/// Primitive of `kind` on the region around triangle `seed`: fitted on the smooth neighbourhood of the seed, then grown
/// to the adjacent triangles within `tolerance` of it (<= 0: automatic) and whose normal is within `angleDeg` of its own,
/// and fitted again. nullopt if the region does not define the primitive.
std::optional<RegionFit> fitRegion(const TriMesh& mesh, const MeshTopology& topo, int32_t seed, PrimitiveKind kind, double angleDeg, double tolerance);

struct SectionCurve {
  std::vector<gp_Pnt> points;
  bool closed = false;
};
/// Intersection of the mesh with the plane (`origin`, `normal`): chained polylines.
std::vector<SectionCurve> sectionMesh(const TriMesh& mesh, const gp_Pnt& origin, const gp_Dir& normal);

/// Tree of bounding boxes over the triangles of a reference mesh: closest point and signed distance (positive on the
/// side the triangles face, outside a closed body).
class TriangleTree {
public:
  explicit TriangleTree(TriMesh mesh);
  ~TriangleTree();
  TriangleTree(const TriangleTree&) = delete;
  TriangleTree& operator=(const TriangleTree&) = delete;
  bool empty() const;
  double signedDistance(const gp_Pnt& p) const;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

}  // namespace cad
