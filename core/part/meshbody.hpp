// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh bodies (BodyKind::Mesh): triangles imported from STL, OBJ or 3MF, kept as triangles.
//
// Shape: a compound of
//  - one TopoDS_Face per region, without a surface, carrying a Poly_Triangulation (OCCT supports such faces: bounding
//    box, mass properties through the triangulation, StlAPI_Writer, Location);
//  - edges without a curve, carrying a Poly_Polygon3D: chains of sharp edges (dihedral angle above kSharpAngle) and of
//    boundary edges (a single triangle), shown in the view and named.
// Names: face "<id>/mesh", edges "e(<id>/sharp(k))" and "e(<id>/border(k))", k in a deterministic order.
//
// Such a body never goes through a B-rep algorithm of OCCT (boolean, fillet, offset, BRepCheck): BRepBuilderAPI_Transform
// with a copy loses the transformation of these faces, so a mesh is moved with `transformMeshBody`.
#pragma once

#include "part/builder.hpp"

#include <gp_Pnt.hxx>
#include <gp_Trsf.hxx>

#include <array>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace cad {

/// Indexed triangle mesh, 0-based indices, triangles oriented outwards (counter-clockwise seen from outside).
struct TriMesh {
  std::vector<gp_Pnt> nodes;
  std::vector<std::array<int32_t, 3>> tris;
};

/// Limits of an imported mesh (memory of the WASM kernel).
constexpr size_t kMaxMeshTriangles = 10'000'000;
/// Dihedral angle above which an edge between two triangles is drawn (degrees).
constexpr double kSharpAngle = 30;

/// Decodes the mesh format of `ImportedBody.data` (base64, packages/sdk/src/mesh.ts): "SMSH", u32 version (1),
/// u32 node count, u32 triangle count, float32 xyz per node, uint32 abc per triangle, little-endian.
TriMesh decodeMesh(const std::string& base64);

/// Merges the nodes closer than `tol` (grid of cells of size `tol`), then drops degenerate and duplicate triangles and
/// unused nodes. Returns the number of triangles dropped.
size_t weldMesh(TriMesh& mesh, double tol);

/// Signed volume enclosed by the triangles (positive when they are oriented outwards).
double signedVolume(const TriMesh& mesh);

/// Mesh body of feature `id`: one face, its sharp and boundary edges, names. `kind` = Mesh, `created` = true.
Body makeMeshBody(const TriMesh& mesh, const std::string& id);

/// Triangles of a mesh body, in the part frame (locations applied), faces put end to end.
TriMesh meshOf(const TopoDS_Shape& shape);

/// The face carries a triangulation and no surface.
bool isMeshFace(const TopoDS_Shape& face);
/// The shape has at least one face without a surface.
bool hasMeshFaces(const TopoDS_Shape& shape);

/// Copy of a mesh body moved by `trsf` (any transformation, scale included): the nodes are rewritten, the names follow
/// (renamed by `rename` when given, for a copy).
Body transformMeshBody(const Body& body, const gp_Trsf& trsf, const std::function<std::string(const std::string&)>& rename = {});

}  // namespace cad
