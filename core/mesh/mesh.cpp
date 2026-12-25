// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "mesh/mesh.hpp"

#include "part/meshbody.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepBndLib.hxx>
#include <BRepLib_ToolTriangulatedShape.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_TangentialDeflection.hxx>
#include <Poly_Polygon3D.hxx>
#include <Poly_PolygonOnTriangulation.hxx>
#include <Poly_Triangulation.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <unordered_map>

namespace cad {

void MeshData::clear() {
  positions.clear();
  normals.clear();
  indices.clear();
  faceGroups.clear();
  edges.clear();
  edgeGroups.clear();
}

double defaultDeflection(const TopoDS_Shape& shape) {
  Bnd_Box box;
  // Mesh bodies have no surface: their box comes from their triangles.
  BRepBndLib::Add(shape, box, hasMeshFaces(shape));
  const double diag = box.IsVoid() ? 100 : std::sqrt(box.SquareExtent());
  return std::max(diag * 5e-4, 1e-3);
}

namespace {

void pushPoint(std::vector<float>& v, const gp_Pnt& p) {
  v.push_back(float(p.X()));
  v.push_back(float(p.Y()));
  v.push_back(float(p.Z()));
}

/// Face of a mesh body (triangles only): normals with a crease angle, so that a mechanical part keeps its flat faces
/// and its sharp edges while a scan stays smooth. A corner takes the area-weighted mean of the normals of the
/// triangles around its node that are within kSharpAngle of its own triangle; corners with the same node and the same
/// normal share a vertex.
void meshTriangles(const TopoDS_Face& face, int id, MeshData& out) {
  const TriMesh m = meshOf(face);
  if (m.tris.empty()) return;
  std::vector<gp_XYZ> normals(m.tris.size());
  std::vector<std::vector<int32_t>> around(m.nodes.size());
  for (size_t t = 0; t < m.tris.size(); t++) {
    const auto& tri = m.tris[t];
    normals[t] = (m.nodes[tri[1]].XYZ() - m.nodes[tri[0]].XYZ()).Crossed(m.nodes[tri[2]].XYZ() - m.nodes[tri[0]].XYZ());
    for (const int32_t n : tri) around[n].push_back(int32_t(t));
  }
  const double cosCrease = std::cos(kSharpAngle * std::numbers::pi / 180);
  struct Key {
    int32_t node;
    std::array<int32_t, 3> n;
    bool operator==(const Key&) const = default;
  };
  struct Hash {
    size_t operator()(const Key& k) const { return size_t(k.node) * 2654435761u ^ size_t(k.n[0] * 73856093) ^ size_t(k.n[1] * 19349663) ^ size_t(k.n[2]); }
  };
  std::unordered_map<Key, uint32_t, Hash> vertices;
  vertices.reserve(m.tris.size() * 2);
  const int32_t start = int32_t(out.indices.size());
  for (size_t t = 0; t < m.tris.size(); t++) {
    const double lt = normals[t].Modulus();
    for (const int32_t node : m.tris[t]) {
      gp_XYZ sum(0, 0, 0);
      for (const int32_t u : around[node]) {
        const double lu = normals[u].Modulus();
        if (u == int32_t(t) || (lt > 0 && lu > 0 && normals[t].Dot(normals[u]) / (lt * lu) >= cosCrease)) sum += normals[u];
      }
      const double l = sum.Modulus();
      const gp_XYZ n = l > 0 ? sum / l : gp_XYZ(0, 0, 1);
      const Key key{node, {int32_t(std::lround(n.X() * 1e4)), int32_t(std::lround(n.Y() * 1e4)), int32_t(std::lround(n.Z() * 1e4))}};
      const auto [it, added] = vertices.emplace(key, uint32_t(out.positions.size() / 3));
      if (added) {
        pushPoint(out.positions, m.nodes[node]);
        out.normals.push_back(float(n.X()));
        out.normals.push_back(float(n.Y()));
        out.normals.push_back(float(n.Z()));
      }
      out.indices.push_back(it->second);
    }
  }
  out.faceGroups.push_back(start);
  out.faceGroups.push_back(int32_t(out.indices.size()) - start);
  out.faceGroups.push_back(id);
}

void meshFaces(const TopoDS_Shape& shape, MeshData& out) {
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) {
    const TopoDS_Face& face = TopoDS::Face(faces(i));
    if (isMeshFace(face)) {
      meshTriangles(face, i - 1, out);
      continue;
    }
    TopLoc_Location loc;
    const Handle(Poly_Triangulation)& tri = BRep_Tool::Triangulation(face, loc);
    if (tri.IsNull() || tri->NbTriangles() == 0) continue;
    if (!tri->HasNormals()) BRepLib_ToolTriangulatedShape::ComputeNormals(face, tri);
    const gp_Trsf trsf = loc.Transformation();
    const bool identity = loc.IsIdentity();
    const bool reversed = face.Orientation() == TopAbs_REVERSED;

    const uint32_t base = uint32_t(out.positions.size() / 3);
    const int32_t start = int32_t(out.indices.size());
    for (int n = 1; n <= tri->NbNodes(); n++) {
      gp_Pnt p = tri->Node(n);
      gp_Dir d = tri->Normal(n);
      if (!identity) {
        p.Transform(trsf);
        d.Transform(trsf);
      }
      if (reversed) d.Reverse();
      pushPoint(out.positions, p);
      out.normals.push_back(float(d.X()));
      out.normals.push_back(float(d.Y()));
      out.normals.push_back(float(d.Z()));
    }
    for (int t = 1; t <= tri->NbTriangles(); t++) {
      int a, b, c;
      tri->Triangle(t).Get(a, b, c);
      if (reversed) std::swap(b, c);
      out.indices.push_back(base + uint32_t(a - 1));
      out.indices.push_back(base + uint32_t(b - 1));
      out.indices.push_back(base + uint32_t(c - 1));
    }
    out.faceGroups.push_back(start);
    out.faceGroups.push_back(int32_t(out.indices.size()) - start);
    out.faceGroups.push_back(i - 1);
  }
}

/// Polyline of an edge: that of the mesh of an adjacent face (exact match with the triangles),
/// otherwise its 3D polygon, otherwise a discretization of the curve.
std::vector<gp_Pnt> edgePolyline(const TopoDS_Edge& edge, const TopTools_ListOfShape* faces, double tol, double angTol) {
  std::vector<gp_Pnt> pts;
  if (faces) {
    for (const TopoDS_Shape& f : *faces) {
      TopLoc_Location loc;
      const Handle(Poly_Triangulation)& tri = BRep_Tool::Triangulation(TopoDS::Face(f), loc);
      if (tri.IsNull()) continue;
      Handle(Poly_PolygonOnTriangulation) poly = BRep_Tool::PolygonOnTriangulation(edge, tri, loc);
      if (poly.IsNull()) continue;
      const gp_Trsf trsf = loc.Transformation();
      for (int k = 1; k <= poly->NbNodes(); k++) pts.push_back(tri->Node(poly->Node(k)).Transformed(trsf));
      return pts;
    }
  }
  TopLoc_Location loc;
  Handle(Poly_Polygon3D) p3 = BRep_Tool::Polygon3D(edge, loc);
  if (!p3.IsNull()) {
    const gp_Trsf trsf = loc.Transformation();
    for (int k = 1; k <= p3->NbNodes(); k++) pts.push_back(p3->Nodes().Value(k).Transformed(trsf));
    return pts;
  }
  BRepAdaptor_Curve curve(edge);
  GCPnts_TangentialDeflection d(curve, angTol, tol);
  for (int k = 1; k <= d.NbPoints(); k++) pts.push_back(d.Value(k));
  return pts;
}

void meshEdges(const TopoDS_Shape& shape, double tol, double angTol, MeshData& out) {
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(shape, TopAbs_EDGE, edges);
  TopTools_IndexedDataMapOfShapeListOfShape adjacency;
  TopExp::MapShapesAndAncestors(shape, TopAbs_EDGE, TopAbs_FACE, adjacency);
  for (int i = 1; i <= edges.Extent(); i++) {
    const TopoDS_Edge& edge = TopoDS::Edge(edges(i));
    if (BRep_Tool::Degenerated(edge)) continue;
    const std::vector<gp_Pnt> pts = edgePolyline(edge, adjacency.Seek(edge), tol, angTol);
    if (pts.size() < 2) continue;
    const int32_t start = int32_t(out.edges.size() / 3);
    for (size_t k = 0; k + 1 < pts.size(); k++) {
      pushPoint(out.edges, pts[k]);
      pushPoint(out.edges, pts[k + 1]);
    }
    out.edgeGroups.push_back(start);
    out.edgeGroups.push_back(int32_t(out.edges.size() / 3) - start);
    out.edgeGroups.push_back(i - 1);
  }
}

}  // namespace

/// Options actually used for a part whose own deflection is `base`: the lower bound applied (MeshOptions::minDeflection).
static MeshOptions effectiveOptions(const MeshOptions& options, double base) {
  MeshOptions out = options;
  out.deflection = base;
  if (options.minDeflection > base) {
    out.deflection = options.minDeflection;
    out.angularDeflection = std::max(options.angularDeflection, options.coarseAngularDeflection);
  }
  out.minDeflection = 0;
  return out;
}

void tessellate(const TopoDS_Shape& shape, const MeshOptions& options, MeshData& out) {
  out.clear();
  const MeshOptions o = effectiveOptions(options, options.deflection > 0 ? options.deflection : defaultDeflection(shape));
  // A mesh body is already triangles (and its edges have no curve to discretize).
  if (!hasMeshFaces(shape)) {
    BRepMesh_IncrementalMesh mesher(shape, o.deflection, false, o.angularDeflection, o.parallel);
  }
  meshFaces(shape, out);
  meshEdges(shape, o.deflection, o.angularDeflection, out);
}

void tessellateBodies(const std::vector<TopoDS_Shape>& bodies, const MeshOptions& options, MeshData& out) {
  out.clear();
  if (bodies.empty()) return;
  double base = options.deflection;
  // One deflection for all the bodies: that of the whole part, as with a single compound.
  if (base <= 0) {
    TopoDS_Compound all;
    BRep_Builder builder;
    builder.MakeCompound(all);
    for (const TopoDS_Shape& b : bodies) builder.Add(all, b);
    base = defaultDeflection(all);
  }
  const MeshOptions opts = effectiveOptions(options, base);
  int32_t faces = 0, edges = 0;
  MeshData part;
  for (const TopoDS_Shape& body : bodies) {
    tessellate(body, opts, part);
    const uint32_t base = uint32_t(out.positions.size() / 3);
    const int32_t indexBase = int32_t(out.indices.size());
    const int32_t pointBase = int32_t(out.edges.size() / 3);
    out.positions.insert(out.positions.end(), part.positions.begin(), part.positions.end());
    out.normals.insert(out.normals.end(), part.normals.begin(), part.normals.end());
    for (const uint32_t i : part.indices) out.indices.push_back(base + i);
    for (size_t k = 0; k + 2 < part.faceGroups.size(); k += 3) {
      out.faceGroups.push_back(indexBase + part.faceGroups[k]);
      out.faceGroups.push_back(part.faceGroups[k + 1]);
      out.faceGroups.push_back(faces + part.faceGroups[k + 2]);
    }
    out.edges.insert(out.edges.end(), part.edges.begin(), part.edges.end());
    for (size_t k = 0; k + 2 < part.edgeGroups.size(); k += 3) {
      out.edgeGroups.push_back(pointBase + part.edgeGroups[k]);
      out.edgeGroups.push_back(part.edgeGroups[k + 1]);
      out.edgeGroups.push_back(edges + part.edgeGroups[k + 2]);
    }
    TopTools_IndexedMapOfShape map;
    TopExp::MapShapes(body, TopAbs_FACE, map);
    faces += map.Extent();
    map.Clear();
    TopExp::MapShapes(body, TopAbs_EDGE, map);
    edges += map.Extent();
  }
}

}  // namespace cad
