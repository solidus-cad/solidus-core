// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh bodies: decoding, welding, construction of the shape (face with a triangulation, sharp and boundary edges as
// polygons), transformation. See part/meshbody.hpp.
#include "part/meshbody.hpp"

#include "part/features.hpp"

#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Poly_Polygon3D.hxx>
#include <Poly_Triangulation.hxx>
#include <TColgp_Array1OfPnt.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Vertex.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstring>
#include <limits>
#include <map>
#include <numbers>
#include <unordered_map>

namespace cad {
namespace {

std::string fromBase64(const std::string& in) {
  static const std::array<int, 256> table = [] {
    std::array<int, 256> t{};
    t.fill(-1);
    const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (int i = 0; i < 64; i++) t[static_cast<unsigned char>(chars[i])] = i;
    return t;
  }();
  std::string out;
  out.reserve(in.size() * 3 / 4);
  int acc = 0, bits = 0;
  for (unsigned char c : in) {
    const int v = table[c];
    if (v < 0) continue;
    acc = ((acc << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<char>((acc >> bits) & 0xff));
    }
  }
  return out;
}

uint32_t u32(const std::string& b, size_t at) {
  const auto* p = reinterpret_cast<const unsigned char*>(b.data() + at);
  return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
}

float f32(const std::string& b, size_t at) {
  const uint32_t bits = u32(b, at);
  float f;
  std::memcpy(&f, &bits, sizeof f);
  return f;
}

gp_XYZ triNormal(const TriMesh& m, const std::array<int32_t, 3>& t) {
  const gp_XYZ a = m.nodes[t[0]].XYZ(), b = m.nodes[t[1]].XYZ(), c = m.nodes[t[2]].XYZ();
  return (b - a).Crossed(c - a);
}

uint64_t edgeKey(int32_t a, int32_t b) {
  if (a > b) std::swap(a, b);
  return uint64_t(uint32_t(a)) << 32 | uint32_t(b);
}

/// Feature edges of the mesh, chained: each chain is a list of nodes (closed when the first is the last).
struct Chains {
  std::vector<std::vector<int32_t>> sharp, border;
};

Chains featureEdges(const TriMesh& m) {
  std::unordered_map<uint64_t, std::vector<int32_t>> adjacency;
  adjacency.reserve(m.tris.size() * 2);
  for (size_t t = 0; t < m.tris.size(); t++)
    for (int k = 0; k < 3; k++) adjacency[edgeKey(m.tris[t][k], m.tris[t][(k + 1) % 3])].push_back(int32_t(t));
  const double cosSharp = std::cos(kSharpAngle * std::numbers::pi / 180);
  // Sorted keys: deterministic chains whatever the order of the hash map.
  std::vector<uint64_t> sharp, border;
  for (const auto& [key, tris] : adjacency) {
    if (tris.size() == 1)
      border.push_back(key);
    else if (tris.size() > 2)
      sharp.push_back(key);  // non-manifold edge: drawn
    else {
      gp_XYZ n1 = triNormal(m, m.tris[tris[0]]), n2 = triNormal(m, m.tris[tris[1]]);
      const double l = n1.Modulus() * n2.Modulus();
      if (l > 0 && n1.Dot(n2) / l < cosSharp) sharp.push_back(key);
    }
  }
  auto chain = [](std::vector<uint64_t>& keys) {
    std::sort(keys.begin(), keys.end());
    std::map<int32_t, std::vector<int32_t>> next;
    for (const uint64_t k : keys) {
      const int32_t a = int32_t(k >> 32), b = int32_t(k & 0xffffffff);
      next[a].push_back(b);
      next[b].push_back(a);
    }
    std::unordered_map<uint64_t, bool> used;
    used.reserve(keys.size());
    std::vector<std::vector<int32_t>> out;
    auto walk = [&](int32_t start, int32_t second) {
      std::vector<int32_t> c{start, second};
      used[edgeKey(start, second)] = true;
      int32_t prev = start, cur = second;
      // Through the nodes of degree 2 only: a chain stops where edges meet or end.
      while (cur != start && next[cur].size() == 2) {
        const int32_t n = next[cur][0] == prev ? next[cur][1] : next[cur][0];
        if (used[edgeKey(cur, n)]) break;
        used[edgeKey(cur, n)] = true;
        c.push_back(n);
        prev = cur;
        cur = n;
      }
      out.push_back(std::move(c));
    };
    for (const auto& [node, around] : next)
      if (around.size() != 2)
        for (const int32_t n : around)
          if (!used[edgeKey(node, n)]) walk(node, n);
    for (const auto& [node, around] : next)  // closed loops left
      for (const int32_t n : around)
        if (!used[edgeKey(node, n)]) walk(node, n);
    return out;
  };
  Chains out;
  out.border = chain(border);
  // A noisy scan has sharp edges everywhere: beyond this count they are not drawn (the boundaries still are).
  if (sharp.size() <= 200'000) out.sharp = chain(sharp);
  return out;
}

TopoDS_Face faceOf(const TriMesh& m) {
  Handle(Poly_Triangulation) tri = new Poly_Triangulation(int(m.nodes.size()), int(m.tris.size()), false);
  for (size_t i = 0; i < m.nodes.size(); i++) tri->SetNode(int(i) + 1, m.nodes[i]);
  for (size_t t = 0; t < m.tris.size(); t++) tri->SetTriangle(int(t) + 1, Poly_Triangle(m.tris[t][0] + 1, m.tris[t][1] + 1, m.tris[t][2] + 1));
  TopoDS_Face face;
  BRep_Builder().MakeFace(face, tri);
  return face;
}

/// Edge without a curve along `pts`, between the given vertices.
TopoDS_Edge polygonEdge(const std::vector<gp_Pnt>& pts, const TopoDS_Vertex& v1, const TopoDS_Vertex& v2) {
  TColgp_Array1OfPnt arr(1, int(pts.size()));
  for (size_t k = 0; k < pts.size(); k++) arr.SetValue(int(k) + 1, pts[k]);
  Handle(Poly_Polygon3D) poly = new Poly_Polygon3D(arr);
  BRep_Builder b;
  TopoDS_Edge edge;
  b.MakeEdge(edge, poly);
  b.Add(edge, v1.Oriented(TopAbs_FORWARD));
  b.Add(edge, v2.Oriented(TopAbs_REVERSED));
  return edge;
}

}  // namespace

TriMesh decodeMesh(const std::string& base64) {
  const std::string b = fromBase64(base64);
  if (b.size() < 16 || b.compare(0, 4, "SMSH") != 0) throw FeatureError("Maillage importé illisible");
  if (u32(b, 4) != 1) throw FeatureError("Version de maillage inconnue");
  const uint64_t nodes = u32(b, 8), tris = u32(b, 12);
  if (tris == 0) throw FeatureError("Le maillage ne contient aucun triangle");
  if (tris > kMaxMeshTriangles) throw FeatureError("Maillage trop gros : plus de 10 millions de triangles");
  if (b.size() != 16 + nodes * 12 + tris * 12) throw FeatureError("Maillage importé illisible");
  TriMesh m;
  m.nodes.reserve(nodes);
  for (uint64_t i = 0; i < nodes; i++) {
    const size_t at = 16 + i * 12;
    const double x = f32(b, at), y = f32(b, at + 4), z = f32(b, at + 8);
    if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(z)) throw FeatureError("Maillage importé illisible");
    m.nodes.emplace_back(x, y, z);
  }
  m.tris.reserve(tris);
  for (uint64_t t = 0; t < tris; t++) {
    const size_t at = 16 + nodes * 12 + t * 12;
    std::array<int32_t, 3> tri{};
    for (int k = 0; k < 3; k++) {
      const uint32_t i = u32(b, at + 4 * k);
      if (i >= nodes) throw FeatureError("Maillage importé illisible");
      tri[k] = int32_t(i);
    }
    m.tris.push_back(tri);
  }
  return m;
}

size_t weldMesh(TriMesh& m, double tol) {
  // Nodes: one per cell of the grid (rounded coordinates).
  std::vector<int32_t> remap(m.nodes.size());
  std::vector<gp_Pnt> nodes;
  nodes.reserve(m.nodes.size());
  struct Hash {
    size_t operator()(const std::array<int64_t, 3>& k) const {
      return size_t(k[0] * 73856093) ^ size_t(k[1] * 19349663) ^ size_t(k[2] * 83492791);
    }
  };
  std::unordered_map<std::array<int64_t, 3>, int32_t, Hash> cells;
  cells.reserve(m.nodes.size());
  for (size_t i = 0; i < m.nodes.size(); i++) {
    const gp_Pnt& p = m.nodes[i];
    const std::array<int64_t, 3> key{std::llround(p.X() / tol), std::llround(p.Y() / tol), std::llround(p.Z() / tol)};
    const auto [it, inserted] = cells.emplace(key, int32_t(nodes.size()));
    if (inserted) nodes.push_back(p);
    remap[i] = it->second;
  }
  // Triangles: without a repeated node, without a zero area, once each (same nodes in any order).
  std::vector<std::array<int32_t, 3>> tris;
  tris.reserve(m.tris.size());
  struct TriHash {
    size_t operator()(const std::array<int32_t, 3>& k) const { return size_t(k[0]) * 2654435761u ^ size_t(k[1]) * 40503u ^ size_t(k[2]); }
  };
  std::unordered_map<std::array<int32_t, 3>, bool, TriHash> seen;
  seen.reserve(m.tris.size());
  TriMesh welded;
  welded.nodes = std::move(nodes);
  for (const auto& t : m.tris) {
    const std::array<int32_t, 3> r{remap[t[0]], remap[t[1]], remap[t[2]]};
    if (r[0] == r[1] || r[1] == r[2] || r[0] == r[2]) continue;
    if (triNormal(welded, r).SquareModulus() <= 0) continue;
    std::array<int32_t, 3> sorted = r;
    std::sort(sorted.begin(), sorted.end());
    if (!seen.emplace(sorted, true).second) continue;
    tris.push_back(r);
  }
  const size_t dropped = m.tris.size() - tris.size();
  // Unused nodes removed: the bounding box and the vertex count stay those of the triangles.
  std::vector<int32_t> used(welded.nodes.size(), -1);
  std::vector<gp_Pnt> kept;
  for (auto& t : tris)
    for (int32_t& i : t) {
      if (used[i] < 0) {
        used[i] = int32_t(kept.size());
        kept.push_back(welded.nodes[i]);
      }
      i = used[i];
    }
  m.nodes = std::move(kept);
  m.tris = std::move(tris);
  return dropped;
}

double signedVolume(const TriMesh& m) {
  double v = 0;
  for (const auto& t : m.tris) v += m.nodes[t[0]].XYZ().Dot(m.nodes[t[1]].XYZ().Crossed(m.nodes[t[2]].XYZ()));
  return v / 6;
}

bool isMeshFace(const TopoDS_Shape& face) {
  if (face.ShapeType() != TopAbs_FACE) return false;
  TopLoc_Location loc;
  return BRep_Tool::Surface(TopoDS::Face(face), loc).IsNull() && !BRep_Tool::Triangulation(TopoDS::Face(face), loc).IsNull();
}

bool hasMeshFaces(const TopoDS_Shape& shape) {
  for (TopExp_Explorer ex(shape, TopAbs_FACE); ex.More(); ex.Next())
    if (isMeshFace(ex.Current())) return true;
  return false;
}

Body makeMeshBody(const TriMesh& m, const std::string& id) {
  BRep_Builder b;
  TopoDS_Compound shape;
  b.MakeCompound(shape);
  Body body;
  const TopoDS_Face face = faceOf(m);
  b.Add(shape, face);
  body.names.set(face, id + "/mesh");
  const Chains chains = featureEdges(m);
  std::unordered_map<int32_t, TopoDS_Vertex> vertices;
  auto vertex = [&](int32_t node) {
    auto it = vertices.find(node);
    if (it != vertices.end()) return it->second;
    TopoDS_Vertex v;
    b.MakeVertex(v, m.nodes[node], 1e-7);
    return vertices.emplace(node, v).first->second;
  };
  auto add = [&](const std::vector<std::vector<int32_t>>& list, const char* role) {
    for (size_t k = 0; k < list.size(); k++) {
      std::vector<gp_Pnt> pts;
      for (const int32_t n : list[k]) pts.push_back(m.nodes[n]);
      const TopoDS_Edge edge = polygonEdge(pts, vertex(list[k].front()), vertex(list[k].back()));
      b.Add(shape, edge);
      body.names.setEdge(edge, "e(" + id + "/" + role + "(" + std::to_string(k + 1) + "))");
    }
  };
  add(chains.sharp, "sharp");
  add(chains.border, "border");
  body.shape = shape;
  body.kind = BodyKind::Mesh;
  body.created = true;
  return body;
}

TriMesh meshOf(const TopoDS_Shape& shape) {
  TriMesh out;
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) {
    const TopoDS_Face& face = TopoDS::Face(faces(i));
    TopLoc_Location loc;
    const Handle(Poly_Triangulation)& tri = BRep_Tool::Triangulation(face, loc);
    if (tri.IsNull()) continue;
    const gp_Trsf trsf = loc.Transformation();
    const bool reversed = face.Orientation() == TopAbs_REVERSED;
    const int32_t base = int32_t(out.nodes.size());
    for (int n = 1; n <= tri->NbNodes(); n++) out.nodes.push_back(tri->Node(n).Transformed(trsf));
    for (int t = 1; t <= tri->NbTriangles(); t++) {
      int a, bb, c;
      tri->Triangle(t).Get(a, bb, c);
      if (reversed) std::swap(bb, c);
      out.tris.push_back({base + a - 1, base + bb - 1, base + c - 1});
    }
  }
  return out;
}

Body transformMeshBody(const Body& body, const gp_Trsf& trsf, const std::function<std::string(const std::string&)>& rename) {
  const bool mirror = trsf.IsNegative();
  auto name = [&](const std::string& n) { return rename ? rename(n) : n; };
  BRep_Builder b;
  TopoDS_Compound shape;
  b.MakeCompound(shape);
  Body out;
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(body.shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) {
    TriMesh m = meshOf(faces(i));
    for (gp_Pnt& p : m.nodes) p.Transform(trsf);
    if (mirror)
      for (auto& t : m.tris) std::swap(t[1], t[2]);
    const TopoDS_Face face = faceOf(m);
    b.Add(shape, face);
    if (const std::string* n = body.names.face(faces(i))) out.names.set(face, name(*n));
  }
  // Edges in the order of the source; shared vertices stay shared.
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(body.shape, TopAbs_EDGE, edges);
  std::unordered_map<TopoDS_Shape, TopoDS_Vertex, TopTools_ShapeMapHasher, TopTools_ShapeMapHasher> vertices;
  auto vertex = [&](const TopoDS_Vertex& v) {
    auto it = vertices.find(v);
    if (it != vertices.end()) return it->second;
    TopoDS_Vertex nv;
    b.MakeVertex(nv, BRep_Tool::Pnt(v).Transformed(trsf), 1e-7);
    return vertices.emplace(v, nv).first->second;
  };
  const auto& explicitNames = body.names.explicitEdges();
  for (int i = 1; i <= edges.Extent(); i++) {
    const TopoDS_Edge& edge = TopoDS::Edge(edges(i));
    TopLoc_Location loc;
    Handle(Poly_Polygon3D) poly = BRep_Tool::Polygon3D(edge, loc);
    if (poly.IsNull()) continue;
    const gp_Trsf full = trsf * loc.Transformation();
    std::vector<gp_Pnt> pts;
    for (int k = 1; k <= poly->NbNodes(); k++) pts.push_back(poly->Nodes().Value(k).Transformed(full));
    TopoDS_Vertex v1, v2;
    TopExp::Vertices(edge, v1, v2);
    const TopoDS_Edge moved = polygonEdge(pts, vertex(v1), vertex(v2));
    b.Add(shape, moved);
    if (auto it = explicitNames.find(edge); it != explicitNames.end()) {
      // "e(<role>)": the role is renamed like the faces.
      const std::string& n = it->second;
      out.names.setEdge(moved, rename && n.size() > 3 ? "e(" + rename(n.substr(2, n.size() - 3)) + ")" : n);
    }
  }
  out.shape = shape;
  out.kind = BodyKind::Mesh;
  return out;
}

FeatureOutput buildImportMesh(const BuildContext& ctx) {
  const Json& imported = ctx.feature().imported;
  const auto data = imported.find("data");
  if (data == imported.end() || !data->is_string() || data->get_ref<const std::string&>().empty())
    throw FeatureError("Fichier importé manquant");
  TriMesh m = decodeMesh(data->get<std::string>());
  // Scale of the file (an STL has no unit): factor to millimetres, 1 by default.
  const double scale = ctx.has("scale") ? ctx.num("scale") : 1.0;
  if (!(scale > 0) || !std::isfinite(scale)) throw FeatureError("L'échelle doit être positive");
  double x0 = std::numeric_limits<double>::max(), x1 = -x0, y0 = x0, y1 = x1, z0 = x0, z1 = x1;
  for (gp_Pnt& p : m.nodes) {
    p.SetXYZ(p.XYZ() * scale);
    x0 = std::min(x0, p.X()), x1 = std::max(x1, p.X());
    y0 = std::min(y0, p.Y()), y1 = std::max(y1, p.Y());
    z0 = std::min(z0, p.Z()), z1 = std::max(z1, p.Z());
  }
  const double diag = std::hypot(x1 - x0, y1 - y0, z1 - z0);
  // Float coordinates of the file: welding below their precision (float32: ~1e-7 relative).
  weldMesh(m, std::max(diag * 1e-6, 1e-9));
  if (m.tris.empty()) throw FeatureError("Le maillage ne contient aucun triangle valide");
  // Closed mesh oriented inwards (negative volume): turned over, so that the volume and the normals are right.
  if (signedVolume(m) < 0)
    for (auto& t : m.tris) std::swap(t[1], t[2]);
  return makeMeshBody(m, ctx.feature().id);
}

}  // namespace cad
