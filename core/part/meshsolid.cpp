// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh to solid (meshToSolid): a closed mesh body becomes a B-rep solid, one planar face per triangle built on the
// topology of the mesh (shared vertices and edges, no sewing), then, by default, the coplanar faces merged into planar
// faces (ShapeUpgrade_UnifySameDomain). Every solid feature then applies to it (fillets on its planar edges, STEP).
// With `regions` = yes (large meshes, e.g. the simulated stock of the CAM module), the coplanar neighbouring triangles are
// grouped first: one planar face per region, bounded by its outer loop and its holes, the collinear runs of mesh edges
// merged into one straight edge shared by the two regions; no curved surface is fitted (planar facets only).
// With `surfaces` = smooth, the smooth regions of the mesh (separated by sharp edges) are fitted with a plane, a
// cylinder, a cone or a sphere (analysis/fit.hpp, split into several primitives when one does not hold the whole
// region); each fitted region becomes one face on its analytic surface, the edges between two of them are the exact
// intersection curves of the surfaces, and the triangles left free (no primitive within the tolerance) stay planar
// facets, merged when coplanar. The surfaces are computed once, without any link back to the mesh (see "Patent design
// constraints", ext/account/docs/ARCHITECTURE-official.md). When the analytic B-rep is not valid, the cones and spheres
// are left out, then the conversion falls back to planar regions.
#include "analysis/meshregions.hpp"
#include "part/features.hpp"
#include "part/meshbody.hpp"

#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRep_Tool.hxx>
#include <GeomAPI_IntSS.hxx>
#include <GeomAPI_ProjectPointOnCurve.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom_Conic.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_SphericalSurface.hxx>
#include <Geom_Line.hxx>
#include <Geom_TrimmedCurve.hxx>
#include <ShapeFix_Shape.hxx>
#include <gp_Ax3.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <Geom_Plane.hxx>
#include <GProp_GProps.hxx>
#include <Precision.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Vertex.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Pln.hxx>
#include <TopoDS_Solid.hxx>

#include <algorithm>
#include <cmath>
#include <limits>
#include <optional>
#include <numbers>
#include <unordered_map>
#include <vector>

namespace cad {
namespace {

/// Above this, the B-rep becomes too heavy for the kernel (memory, booleans): the mesh is simplified first.
constexpr size_t kMaxSolidTriangles = 20'000;
/// In regions mode: triangles read (memory of the WASM kernel), and planar faces of the solid (weight of the B-rep).
constexpr size_t kMaxRegionTriangles = 3'000'000;
constexpr size_t kMaxRegionFaces = 20'000;
/// Regions mode: angle between the normal of a triangle and the plane of its region (degrees).
constexpr double kRegionAngle = 1;

uint64_t key(int32_t a, int32_t b) {
  if (a > b) std::swap(a, b);
  return uint64_t(uint32_t(a)) << 32 | uint32_t(b);
}


/// Solid of a closed mesh with one planar face per triangle, then the coplanar faces merged if `merge`.
TopoDS_Shape facetsSolid(const TriMesh& m, double diag, bool merge) {
  if (m.tris.size() > kMaxSolidTriangles)
    throw FeatureError("Trop de triangles pour un solide (" + std::to_string(m.tris.size()) + ", au plus 20 000) : simplifiez d'abord le maillage");
  // Closed and manifold: each edge between exactly two triangles, run once in each direction.
  std::unordered_map<uint64_t, int> uses;
  for (const auto& t : m.tris)
    for (int k = 0; k < 3; k++) uses[key(t[k], t[(k + 1) % 3])]++;
  for (const auto& [k, n] : uses)
    if (n != 2) throw FeatureError("Le maillage n'est pas fermé ou n'est pas manifold : réparez-le d'abord (Maillages › Réparer)");

  // Topology of the mesh: one vertex per node, one edge per mesh edge, shared by its two faces.
  std::vector<TopoDS_Vertex> vertices(m.nodes.size());
  BRep_Builder b;
  const double tol = std::max(diag * 1e-7, 1e-7);
  for (size_t i = 0; i < m.nodes.size(); i++) b.MakeVertex(vertices[i], m.nodes[i], tol);
  std::unordered_map<uint64_t, TopoDS_Edge> edges;
  edges.reserve(uses.size());
  // Edge from a to c: the shared edge (built from the lower node to the higher one), reversed when needed.
  auto edge = [&](int32_t a, int32_t c) {
    auto it = edges.find(key(a, c));
    if (it == edges.end()) it = edges.emplace(key(a, c), BRepBuilderAPI_MakeEdge(vertices[std::min(a, c)], vertices[std::max(a, c)]).Edge()).first;
    return a < c ? it->second : TopoDS::Edge(it->second.Reversed());
  };
  TopoDS_Shell shell;
  b.MakeShell(shell);
  for (const auto& t : m.tris) {
    // Wire in the order of the nodes: the outer boundary of the face, counter-clockwise seen from outside.
    TopoDS_Wire wire;
    b.MakeWire(wire);
    b.Add(wire, edge(t[0], t[1]));
    b.Add(wire, edge(t[1], t[2]));
    b.Add(wire, edge(t[2], t[0]));
    wire.Closed(true);
    // Plane of the triangle, oriented by the order of its nodes (outwards).
    const gp_XYZ n = (m.nodes[t[1]].XYZ() - m.nodes[t[0]].XYZ()).Crossed(m.nodes[t[2]].XYZ() - m.nodes[t[0]].XYZ());
    const gp_Pln plane(m.nodes[t[0]], gp_Dir(n));
    BRepBuilderAPI_MakeFace face(plane, wire, true);
    if (!face.IsDone()) throw FeatureError("La conversion en solide a échoué");
    b.Add(shell, face.Face());
  }
  shell.Closed(true);
  TopoDS_Solid solid;
  b.MakeSolid(solid);
  b.Add(solid, shell);
  TopoDS_Shape result = solid;
  // Coplanar faces merged (a flat side of an STL becomes one face), at the precision of the file's floats.
  if (merge) {
    try {
      ShapeUpgrade_UnifySameDomain unify(result, true, true, false);
      unify.SetLinearTolerance(diag * 1e-6);
      unify.SetAngularTolerance(1e-4);
      unify.Build();
      result = unify.Shape();
    } catch (const Standard_Failure&) {
      throw FeatureError("La fusion des faces coplanaires a échoué : essayez sans fusion");
    }
  }
  return result;
}

/// Solid of a closed mesh by planar regions (see the header). `diag`: diagonal of the bounding box.
TopoDS_Shape regionsSolid(const TriMesh& m, double diag) {
  const int32_t nt = int32_t(m.tris.size()), nv = int32_t(m.nodes.size());
  const auto tri = [&](int32_t he) { return he / 3; };
  const auto from = [&](int32_t he) { return m.tris[he / 3][he % 3]; };
  const auto to = [&](int32_t he) { return m.tris[he / 3][(he % 3 + 1) % 3]; };
  const auto next = [](int32_t he) { return he - he % 3 + (he % 3 + 1) % 3; };
  const char* notClosed = "Le maillage n'est pas fermé ou n'est pas manifold : réparez-le d'abord (Maillages › Réparer)";

  // Twin of each half-edge (he = 3 t + k: from corner k to corner k + 1), through the triangles around each node (no hash
  // map: a few bytes per triangle). Closed and manifold: exactly one opposite half-edge and no duplicate.
  std::vector<int32_t> start(size_t(nv) + 1, 0), around(size_t(nt) * 3);
  for (const auto& t : m.tris)
    for (int k = 0; k < 3; k++) start[t[k] + 1]++;
  for (int32_t i = 0; i < nv; i++) start[i + 1] += start[i];
  {
    std::vector<int32_t> fill(start.begin(), start.end() - 1);
    for (int32_t he = 0; he < nt * 3; he++) around[fill[from(he)]++] = he;
  }
  std::vector<int32_t> twin(size_t(nt) * 3, -1);
  for (int32_t he = 0; he < nt * 3; he++) {
    const int32_t a = from(he), c = to(he);
    int found = 0, same = 0;
    for (int32_t i = start[c]; i < start[c + 1]; i++)
      if (to(around[i]) == a) twin[he] = around[i], found++;
    for (int32_t i = start[a]; i < start[a + 1]; i++) same += to(around[i]) == c;
    if (found != 1 || same != 1 || a == c) throw FeatureError(notClosed);
  }
  std::vector<int32_t>().swap(around);

  // Normals (area-weighted, unnormalised: twice the area) of the triangles.
  std::vector<gp_XYZ> normal(nt);
  for (int32_t t = 0; t < nt; t++) {
    const auto& v = m.tris[t];
    normal[t] = (m.nodes[v[1]].XYZ() - m.nodes[v[0]].XYZ()).Crossed(m.nodes[v[2]].XYZ() - m.nodes[v[0]].XYZ());
  }

  // Regions: breadth-first from a seed, to the neighbours whose normal is within kRegionAngle of the seed's and whose
  // nodes lie within `distTol` of its plane.
  const double distTol = std::max(diag * 1e-6, 1e-6);
  const double cosTol = std::cos(kRegionAngle * std::numbers::pi / 180);
  std::vector<int32_t> region(nt, -1);
  struct Region {
    gp_XYZ n, c;  // unit normal, point
    double area = 0;
  };
  std::vector<Region> regions;
  std::vector<int32_t> queue;
  // Seeds: the triangles with an area first (a degenerate one has no plane of its own), then the leftovers.
  for (int32_t step = 0; step < 2 * nt; step++) {
    const int32_t seed = step % nt, pass = step / nt;
    if (region[seed] >= 0 || (pass == 0 && normal[seed].Modulus() == 0)) continue;
    const int32_t r = int32_t(regions.size());
    if (regions.size() >= kMaxRegionFaces)
      throw FeatureError("Trop de faces planes pour un solide (plus de 20 000) : simplifiez d'abord le maillage");
    const double l0 = normal[seed].Modulus();
    const gp_XYZ n0 = l0 > 0 ? normal[seed] / l0 : gp_XYZ(0, 0, 1);
    const gp_XYZ p0 = m.nodes[m.tris[seed][0]].XYZ();
    region[seed] = r;
    queue.assign(1, seed);
    gp_XYZ sumN(0, 0, 0), sumC(0, 0, 0);
    double sumA = 0;
    for (size_t q = 0; q < queue.size(); q++) {
      const int32_t t = queue[q];
      const auto& v = m.tris[t];
      const double a = normal[t].Modulus();
      sumN += normal[t];
      sumC += (m.nodes[v[0]].XYZ() + m.nodes[v[1]].XYZ() + m.nodes[v[2]].XYZ()) * (a / 3);
      sumA += a;
      for (int k = 0; k < 3; k++) {
        const int32_t u = tri(twin[3 * t + k]);
        if (region[u] >= 0) continue;
        const double lu = normal[u].Modulus();
        // Degenerate triangles (no normal) follow their neighbours if their nodes lie on the plane.
        if (lu > 0 && normal[u].Dot(n0) < cosTol * lu) continue;
        bool onPlane = true;
        for (int j = 0; j < 3 && onPlane; j++) onPlane = std::abs((m.nodes[m.tris[u][j]].XYZ() - p0).Dot(n0)) <= distTol;
        if (!onPlane) continue;
        region[u] = r;
        queue.push_back(u);
      }
    }
    const double ln = sumN.Modulus();
    regions.push_back({ln > 0 ? sumN / ln : n0, sumA > 0 ? sumC / sumA : p0, sumA / 2});
  }
  const auto dev = [&](int32_t node, int32_t r) { return std::abs((m.nodes[node].XYZ() - regions[r].c).Dot(regions[r].n)); };
  const auto border = [&](int32_t he) { return region[tri(he)] != region[tri(twin[he])]; };

  // Border edges (between two regions) at each node: a node with other than two is a junction, where chains stop.
  std::vector<uint8_t> degree(nv, 0);
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && he < twin[he]) {
      degree[from(he)] = uint8_t(std::min(degree[from(he)] + 1, 255));
      degree[to(he)] = uint8_t(std::min(degree[to(he)] + 1, 255));
    }
  // Outgoing border half-edges of a node within a region turn around it: the next border half-edge from `he`'s end in
  // the region of `he`.
  const auto nextBorder = [&](int32_t he) {
    int32_t h = next(he);
    while (!border(h)) h = next(twin[h]);
    return h;
  };
  // The border half-edges leaving each node (any region), to walk chains from node to node.
  std::unordered_map<int32_t, std::vector<int32_t>> leaving;
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && he < twin[he]) {
      leaving[from(he)].push_back(he);
      leaving[to(he)].push_back(twin[he]);
    }

  // Chains of border edges between junctions (or closed), simplified into straight pieces (Douglas-Peucker within
  // distTol): one B-rep edge per piece, shared by the two regions.
  struct Piece {
    int32_t a, b;  // end nodes, in the direction of the edge
    double tol;
    TopoDS_Edge edge;
  };
  std::vector<Piece> pieces;
  std::vector<int32_t> pieceOf(size_t(nt) * 3, -1);
  std::unordered_map<int32_t, double> vertexTol;
  const double baseTol = std::max(diag * 1e-7, 1e-7);
  const auto chainFrom = [&](int32_t he0) {
    std::vector<int32_t> hes{he0};
    for (;;) {
      const int32_t v = to(hes.back());
      if (degree[v] != 2 || v == from(he0)) break;
      const auto& out = leaving[v];
      const int32_t prevTwin = twin[hes.back()];
      hes.push_back(out[0] == prevTwin ? out[1] : out[0]);
    }
    // Douglas-Peucker on the nodes of the chain: kept[i] for node i (from(hes[i]), then the last end).
    const size_t n = hes.size() + 1;
    const auto node = [&](size_t i) { return i < hes.size() ? from(hes[i]) : to(hes.back()); };
    std::vector<uint8_t> kept(n, 0);
    kept[0] = kept[n - 1] = 1;
    std::vector<std::pair<size_t, size_t>> stack{{0, n - 1}};
    while (!stack.empty()) {
      const auto [i, j] = stack.back();
      stack.pop_back();
      if (j <= i + 1) continue;
      const gp_XYZ a = m.nodes[node(i)].XYZ(), d = m.nodes[node(j)].XYZ() - a;
      const double l = d.Modulus();
      size_t farK = i;
      double farDist = -1;
      for (size_t k = i + 1; k < j; k++) {
        const gp_XYZ p = m.nodes[node(k)].XYZ() - a;
        const double dist = l > 0 ? p.Crossed(d).Modulus() / l : p.Modulus();
        if (dist > farDist) farDist = dist, farK = k;
      }
      // A closed chain is always split (its two ends are the same node).
      if (farDist > distTol || l == 0) {
        kept[farK] = 1;
        stack.push_back({i, farK});
        stack.push_back({farK, j});
      }
    }
    const int32_t ra = region[tri(he0)], rb = region[tri(twin[he0])];
    size_t i = 0;
    while (i + 1 < n) {
      size_t j = i + 1;
      while (!kept[j]) j++;
      const int32_t id = int32_t(pieces.size());
      double tol = baseTol;
      for (size_t k = i; k <= j; k++) tol = std::max({tol, dev(node(k), ra), dev(node(k), rb)});
      for (size_t k = i; k < j; k++) pieceOf[hes[k]] = pieceOf[twin[hes[k]]] = id;
      pieces.push_back({node(i), node(j), tol * 1.5, {}});
      for (const int32_t v : {node(i), node(j)}) vertexTol[v] = std::max(vertexTol[v], tol * 1.5);
      i = j;
    }
  };
  for (const auto& [v, out] : leaving)
    if (degree[v] != 2)
      for (const int32_t he : out)
        if (pieceOf[he] < 0) chainFrom(he);
  // Closed chains without a junction (e.g. a loop between two regions only).
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && pieceOf[he] < 0) chainFrom(he);
  leaving.clear();

  BRep_Builder b;
  std::unordered_map<int32_t, TopoDS_Vertex> vertices;
  for (const auto& [v, tol] : vertexTol) b.MakeVertex(vertices[v], m.nodes[v], tol);
  for (Piece& p : pieces) {
    if (p.a == p.b) throw FeatureError("La conversion en solide a échoué");
    p.edge = BRepBuilderAPI_MakeEdge(vertices[p.a], vertices[p.b]).Edge();
    b.UpdateEdge(p.edge, p.tol);
  }

  // Loops of each region: border half-edges chained around the region (outer loop counter-clockwise seen from outside,
  // holes clockwise), as sequences of pieces.
  struct Loop {
    std::vector<TopoDS_Edge> edges;
    double area = 0;  // signed, along the normal of the region
  };
  std::vector<std::vector<Loop>> loops(regions.size());
  std::vector<uint8_t> seen(size_t(nt) * 3, 0);
  for (int32_t he0 = 0; he0 < nt * 3; he0++) {
    if (!border(he0) || seen[he0]) continue;
    std::vector<int32_t> hes;
    for (int32_t h = he0; !seen[h]; h = nextBorder(h)) {
      seen[h] = 1;
      hes.push_back(h);
    }
    if (nextBorder(hes.back()) != he0) throw FeatureError("La conversion en solide a échoué");
    const int32_t r = region[tri(he0)];
    Loop loop;
    gp_XYZ newell(0, 0, 0);
    for (const int32_t h : hes) newell += m.nodes[from(h)].XYZ().Crossed(m.nodes[to(h)].XYZ());
    loop.area = newell.Dot(regions[r].n) / 2;
    // Start at the beginning of a piece, then one edge per piece, reversed when walked from its end.
    size_t s = 0;
    while (s < hes.size() && pieceOf[hes[s]] == pieceOf[hes[(s + hes.size() - 1) % hes.size()]]) s++;
    if (s == hes.size()) throw FeatureError("La conversion en solide a échoué");
    for (size_t i = 0; i < hes.size(); i++) {
      const int32_t h = hes[(s + i) % hes.size()], prev = hes[(s + i + hes.size() - 1) % hes.size()];
      if (pieceOf[h] == pieceOf[prev]) continue;
      const Piece& p = pieces[pieceOf[h]];
      loop.edges.push_back(from(h) == p.a ? p.edge : TopoDS::Edge(p.edge.Reversed()));
    }
    loops[r].push_back(std::move(loop));
  }

  // One planar face per region: its outer loop (the only one turning along the normal), then its holes.
  TopoDS_Shell shell;
  b.MakeShell(shell);
  for (size_t r = 0; r < regions.size(); r++) {
    auto& ls = loops[r];
    if (std::count_if(ls.begin(), ls.end(), [](const Loop& l) { return l.area > 0; }) != 1)
      throw FeatureError("La conversion en solide a échoué : région plane non conforme, réparez ou simplifiez le maillage");
    std::stable_partition(ls.begin(), ls.end(), [](const Loop& l) { return l.area > 0; });
    TopoDS_Face face;
    b.MakeFace(face, new Geom_Plane(gp_Pnt(regions[r].c), gp_Dir(regions[r].n)), Precision::Confusion());
    for (const Loop& l : ls) {
      TopoDS_Wire wire;
      b.MakeWire(wire);
      for (const TopoDS_Edge& e : l.edges) b.Add(wire, e);
      wire.Closed(true);
      b.Add(face, wire);
    }
    for (const Loop& l : ls)
      for (const TopoDS_Edge& e : l.edges) BRepLib::BuildPCurveForEdgeOnPlane(e, face);
    b.Add(shell, face);
  }
  shell.Closed(true);
  TopoDS_Solid solid;
  b.MakeSolid(solid);
  b.Add(solid, shell);
  return solid;
}

// --- Smooth solid: analytic faces fitted on the smooth regions of the mesh ------------------------------------------

/// Dihedral angle above which a mesh edge separates two smooth regions (degrees).
constexpr double kSmoothAngle = 30;
/// Angle between the normal of a triangle and the fitted surface at its centre (degrees).
constexpr double kSmoothNormalAngle = 25;
/// Fewest triangles of a fitted region, and seeds tried per smooth region that no single primitive holds.
constexpr size_t kMinFitTriangles = 4;
constexpr int kMaxSplitSeeds = 64;

struct SmoothRegion {
  Primitive prim;          // plane of the facets of a free region
  bool fitted = false;     // analytic surface fitted on the mesh (false: free triangles, planar)
  bool outward = true;     // the normal of the solid is normalAt(prim) (false: the opposite, e.g. a bore)
  gp_XYZ centroid{0, 0, 0};
};

/// Closest point of the surface of `s` to `p`.
gp_XYZ projectOn(const Primitive& s, const gp_XYZ& p) {
  const gp_XYZ o = s.origin.XYZ(), a = s.axis.XYZ(), w = p - o;
  switch (s.kind) {
    case PrimitiveKind::Plane:
      return p - a * w.Dot(a);
    case PrimitiveKind::Sphere: {
      const double l = w.Modulus();
      return l > 1e-12 ? o + w * (s.radius / l) : p;
    }
    case PrimitiveKind::Cylinder: {
      const gp_XYZ q = o + a * w.Dot(a), r = p - q;
      const double l = r.Modulus();
      return l > 1e-12 ? q + r * (s.radius / l) : p;
    }
    case PrimitiveKind::Cone: {
      const double h = w.Dot(a);
      const gp_XYZ rv = w - a * h;
      const double l = rv.Modulus();
      if (l < 1e-12) return p;
      const gp_XYZ g = a * std::cos(s.angle) + rv * (std::sin(s.angle) / l);
      return o + g * std::max(0.0, w.Dot(g));
    }
  }
  return p;
}

/// Unit vector perpendicular to `a`.
gp_XYZ anyPerpendicular(const gp_XYZ& a) {
  const gp_XYZ t = std::abs(a.X()) < 0.9 ? gp_XYZ(1, 0, 0) : gp_XYZ(0, 1, 0);
  gp_XYZ p = a.Crossed(t);
  return p / p.Modulus();
}

/// Analytic surface of a region, its normal along the outward normal of the solid, its seam (u = 0) on the side away
/// from the region (a face that does not go all around then needs none).
Handle(Geom_Surface) surfaceOf(const SmoothRegion& r) {
  const Primitive& s = r.prim;
  const gp_XYZ a = s.axis.XYZ(), o = s.origin.XYZ();
  // X direction: from the region towards the axis (the seam is then opposite the region).
  auto xdir = [&](const gp_XYZ& from) {
    gp_XYZ rv = r.centroid - from;
    rv -= a * rv.Dot(a);
    return rv.Modulus() > 1e-9 ? gp_Dir(rv.Reversed()) : gp_Dir(anyPerpendicular(a));
  };
  switch (s.kind) {
    case PrimitiveKind::Plane:
      return new Geom_Plane(gp_Pnt(o), gp_Dir(r.outward ? a : a.Reversed()));
    case PrimitiveKind::Cylinder: {
      gp_Ax3 ax(gp_Pnt(o + a * (r.centroid - o).Dot(a)), s.axis, xdir(o));
      if (!r.outward) ax.YReverse();
      return new Geom_CylindricalSurface(ax, s.radius);
    }
    case PrimitiveKind::Cone: {
      const double h = std::max((r.centroid - o).Dot(a), 1e-6);
      gp_Ax3 ax(gp_Pnt(o + a * h), s.axis, xdir(o));
      if (!r.outward) ax.YReverse();
      return new Geom_ConicalSurface(ax, s.angle, h * std::tan(s.angle));
    }
    case PrimitiveKind::Sphere: {
      // Poles away from the region: the region around the equator, the seam opposite.
      gp_XYZ m = r.centroid - o;
      gp_XYZ z = m.Modulus() > 1e-9 ? anyPerpendicular(m / m.Modulus()) : gp_XYZ(0, 0, 1);
      gp_Ax3 ax(gp_Pnt(o), gp_Dir(z), m.Modulus() > 1e-9 ? gp_Dir(m.Reversed()) : gp_Dir(anyPerpendicular(z)));
      if (!r.outward) ax.YReverse();
      return new Geom_SphericalSurface(ax, s.radius);
    }
  }
  return nullptr;
}

/// Points of a set of triangles (their nodes) with the area-weighted normal of their triangles in the set.
void regionSamples(const TriMesh& m, const MeshTopology& topo, const std::vector<int32_t>& tris, std::vector<gp_Pnt>& pts, std::vector<gp_Dir>& normals) {
  std::unordered_map<int32_t, gp_XYZ> sum;
  for (const int32_t t : tris)
    for (const int32_t n : m.tris[t]) {
      auto [it, added] = sum.emplace(n, gp_XYZ(0, 0, 0));
      it->second += topo.normals[t] * topo.areas[t];
    }
  std::vector<int32_t> nodes;
  for (const auto& [n, s] : sum) nodes.push_back(n);
  std::sort(nodes.begin(), nodes.end());
  pts.clear();
  normals.clear();
  for (const int32_t n : nodes) {
    const gp_XYZ& s = sum[n];
    if (s.Modulus() < 1e-300) continue;
    pts.push_back(m.nodes[n]);
    normals.emplace_back(s);
  }
}

struct SmoothOptions {
  double tol;   // distance of the nodes to a fitted surface
  double diag;  // diagonal of the bounding box
  bool cones = true, spheres = true;
};

/// Primitive holding every triangle of `tris` (nodes within the tolerance, normals along the surface, one side), the
/// simplest first (plane, cylinder, cone, sphere); `only`: that kind alone.
std::optional<SmoothRegion> fitTriangles(const TriMesh& m, const MeshTopology& topo, const std::vector<int32_t>& tris, const SmoothOptions& o, std::optional<PrimitiveKind> only = {}) {
  if (tris.size() < kMinFitTriangles) return std::nullopt;
  std::vector<gp_Pnt> pts;
  std::vector<gp_Dir> nrm;
  regionSamples(m, topo, tris, pts, nrm);
  const double cosN = std::cos(kSmoothNormalAngle * std::numbers::pi / 180);
  for (const PrimitiveKind kind : {PrimitiveKind::Plane, PrimitiveKind::Cylinder, PrimitiveKind::Cone, PrimitiveKind::Sphere}) {
    if (only && kind != *only) continue;
    if ((kind == PrimitiveKind::Cone && !o.cones) || (kind == PrimitiveKind::Sphere && !o.spheres)) continue;
    const std::optional<Primitive> s = fitPrimitive(kind, pts, nrm);
    if (!s) continue;
    // Degenerate fits: a nearly flat cylinder or sphere, a cone that is nearly a plane or a cylinder.
    if ((kind == PrimitiveKind::Cylinder || kind == PrimitiveKind::Sphere) && (s->radius <= 0 || s->radius > o.diag * 20)) continue;
    if (kind == PrimitiveKind::Cone && (s->angle < 2 * std::numbers::pi / 180 || s->angle > 88 * std::numbers::pi / 180)) continue;
    bool ok = true;
    for (const gp_Pnt& p : pts)
      if (distanceTo(*s, p) > o.tol) {
        ok = false;
        break;
      }
    if (!ok) continue;
    SmoothRegion r;
    r.prim = *s;
    r.fitted = true;
    double side = 0, area = 0;
    gp_XYZ c(0, 0, 0);
    std::vector<double> dots(tris.size());
    for (size_t i = 0; i < tris.size(); i++) {
      const auto& v = m.tris[tris[i]];
      const gp_XYZ centre = (m.nodes[v[0]].XYZ() + m.nodes[v[1]].XYZ() + m.nodes[v[2]].XYZ()) / 3;
      dots[i] = topo.normals[tris[i]].Dot(normalAt(*s, gp_Pnt(centre)).XYZ());
      side += dots[i] * topo.areas[tris[i]];
      c += centre * topo.areas[tris[i]];
      area += topo.areas[tris[i]];
    }
    r.outward = side >= 0;
    for (size_t i = 0; i < tris.size() && ok; i++)
      if (topo.areas[tris[i]] > 0 && (r.outward ? dots[i] : -dots[i]) < cosN) ok = false;
    if (!ok) continue;
    r.centroid = area > 0 ? c / area : pts.front().XYZ();
    return r;
  }
  return std::nullopt;
}

/// Exact edge of a chain of border nodes between two fitted surfaces: the intersection curve that holds every node,
/// trimmed between the vertices of its ends. `fwd`: the edge runs along the chain.
struct ExactEdge {
  TopoDS_Edge edge;
  bool fwd = true;
};

/// Smooth solid (see the header), or a null shape when the B-rep is not valid.
TopoDS_Shape smoothSolid(const TriMesh& m, const SmoothOptions& o) {
  const int32_t nt = int32_t(m.tris.size()), nv = int32_t(m.nodes.size());
  const auto tri = [](int32_t he) { return he / 3; };
  const auto from = [&](int32_t he) { return m.tris[he / 3][he % 3]; };
  const auto to = [&](int32_t he) { return m.tris[he / 3][(he % 3 + 1) % 3]; };
  const auto next = [](int32_t he) { return he - he % 3 + (he % 3 + 1) % 3; };
  const char* notClosed = "Le maillage n'est pas fermé ou n'est pas manifold : réparez-le d'abord (Maillages › Réparer)";

  // Twin of each half-edge, through the triangles around each node (as regionsSolid).
  std::vector<int32_t> start(size_t(nv) + 1, 0), around(size_t(nt) * 3);
  for (const auto& t : m.tris)
    for (int k = 0; k < 3; k++) start[t[k] + 1]++;
  for (int32_t i = 0; i < nv; i++) start[i + 1] += start[i];
  {
    std::vector<int32_t> fill(start.begin(), start.end() - 1);
    for (int32_t he = 0; he < nt * 3; he++) around[fill[from(he)]++] = he;
  }
  std::vector<int32_t> twin(size_t(nt) * 3, -1);
  for (int32_t he = 0; he < nt * 3; he++) {
    const int32_t a = from(he), c = to(he);
    int found = 0, same = 0;
    for (int32_t i = start[c]; i < start[c + 1]; i++)
      if (to(around[i]) == a) twin[he] = around[i], found++;
    for (int32_t i = start[a]; i < start[a + 1]; i++) same += to(around[i]) == c;
    if (found != 1 || same != 1 || a == c) throw FeatureError(notClosed);
  }

  // 1. Regions: the smooth regions fitted whole, otherwise split into primitives grown from seeds.
  const MeshTopology topo = meshTopology(m);
  const std::vector<int32_t> smooth = segmentMesh(m, topo, kSmoothAngle);
  int32_t nsmooth = 0;
  for (const int32_t s : smooth) nsmooth = std::max(nsmooth, s + 1);
  std::vector<std::vector<int32_t>> groups(static_cast<size_t>(nsmooth));
  for (int32_t t = 0; t < nt; t++) groups[smooth[t]].push_back(t);
  std::vector<int32_t> region(nt, -1);
  std::vector<SmoothRegion> regs;
  auto addRegion = [&](const SmoothRegion& r, const std::vector<int32_t>& tris) {
    if (regs.size() >= kMaxRegionFaces) throw FeatureError("Trop de faces pour un solide (plus de 20 000) : simplifiez d'abord le maillage");
    for (const int32_t t : tris) region[t] = int32_t(regs.size());
    regs.push_back(r);
  };
  for (int32_t g = 0; g < nsmooth; g++) {
    const std::vector<int32_t>& tris = groups[g];
    if (auto r = fitTriangles(m, topo, tris, o)) {
      addRegion(*r, tris);
      continue;
    }
    if (tris.size() < kMinFitTriangles * 2) continue;
    std::vector<int32_t> seeds = tris;
    std::stable_sort(seeds.begin(), seeds.end(), [&](int32_t a, int32_t b) { return topo.areas[a] > topo.areas[b]; });
    int attempts = 0;
    std::vector<char> in(size_t(nt), 0);
    for (const int32_t seed : seeds) {
      if (region[seed] >= 0) continue;
      if (attempts++ >= kMaxSplitSeeds) break;
      std::vector<int32_t> best;
      std::optional<SmoothRegion> bestFit;
      for (const PrimitiveKind kind : {PrimitiveKind::Plane, PrimitiveKind::Cylinder, PrimitiveKind::Cone, PrimitiveKind::Sphere}) {
        if ((kind == PrimitiveKind::Cone && !o.cones) || (kind == PrimitiveKind::Sphere && !o.spheres)) continue;
        const std::optional<RegionFit> rf = fitRegion(m, topo, seed, kind, kSmoothNormalAngle, o.tol);
        if (!rf) continue;
        // Within the smooth region, not yet taken, connected to the seed.
        for (const int32_t t : rf->triangles)
          if (smooth[t] == g && region[t] < 0) in[t] = 1;
        std::vector<int32_t> part;
        if (in[seed]) {
          part.push_back(seed);
          in[seed] = 2;
          for (size_t q = 0; q < part.size(); q++)
            for (const int32_t n : topo.neighbors[part[q]])
              if (n >= 0 && in[n] == 1) {
                in[n] = 2;
                part.push_back(n);
              }
        }
        for (const int32_t t : rf->triangles) in[t] = 0;
        if (part.size() < kMinFitTriangles || part.size() <= best.size() * 11 / 10) continue;
        std::optional<SmoothRegion> f = fitTriangles(m, topo, part, o, kind);
        if (!f) continue;
        best = std::move(part);
        bestFit = f;
      }
      if (bestFit) addRegion(*bestFit, best);
    }
  }
  const size_t fittedCount = regs.size();

  // 2. Free triangles: planar facets, the coplanar neighbours grouped (as regionsSolid), the degenerate ones joining
  // a neighbour whose surface they lie on.
  const double distTol = std::max(o.diag * 1e-6, 1e-6);
  const double cosPlane = std::cos(kRegionAngle * std::numbers::pi / 180);
  std::vector<gp_XYZ> normal(nt);
  for (int32_t t = 0; t < nt; t++) {
    const auto& v = m.tris[t];
    normal[t] = (m.nodes[v[1]].XYZ() - m.nodes[v[0]].XYZ()).Crossed(m.nodes[v[2]].XYZ() - m.nodes[v[0]].XYZ());
  }
  for (int pass = 0; pass < 4; pass++)
    for (int32_t t = 0; t < nt; t++) {
      if (region[t] >= 0 || normal[t].Modulus() > o.diag * o.diag * 1e-14) continue;
      for (int k = 0; k < 3 && region[t] < 0; k++) {
        const int32_t r = region[tri(twin[3 * t + k])];
        if (r < 0) continue;
        bool on = true;
        for (const int32_t n : m.tris[t]) on = on && distanceTo(regs[r].prim, m.nodes[n]) <= o.tol;
        if (on) region[t] = r;
      }
    }
  std::vector<int32_t> queue;
  for (int32_t step = 0; step < 2 * nt; step++) {
    const int32_t seed = step % nt, pass = step / nt;
    if (region[seed] >= 0 || (pass == 0 && normal[seed].Modulus() == 0)) continue;
    const double l0 = normal[seed].Modulus();
    const gp_XYZ n0 = l0 > 0 ? normal[seed] / l0 : gp_XYZ(0, 0, 1);
    const gp_XYZ p0 = m.nodes[m.tris[seed][0]].XYZ();
    const int32_t r = int32_t(regs.size());
    std::vector<int32_t> members{seed};
    region[seed] = r;
    queue.assign(1, seed);
    gp_XYZ sumN(0, 0, 0), sumC(0, 0, 0);
    double sumA = 0;
    for (size_t q = 0; q < queue.size(); q++) {
      const int32_t t = queue[q];
      const auto& v = m.tris[t];
      const double a = normal[t].Modulus();
      sumN += normal[t];
      sumC += (m.nodes[v[0]].XYZ() + m.nodes[v[1]].XYZ() + m.nodes[v[2]].XYZ()) * (a / 3);
      sumA += a;
      for (int k = 0; k < 3; k++) {
        const int32_t u = tri(twin[3 * t + k]);
        if (region[u] >= 0) continue;
        const double lu = normal[u].Modulus();
        if (lu > 0 && normal[u].Dot(n0) < cosPlane * lu) continue;
        bool onPlane = true;
        for (int j = 0; j < 3 && onPlane; j++) onPlane = std::abs((m.nodes[m.tris[u][j]].XYZ() - p0).Dot(n0)) <= distTol;
        if (!onPlane) continue;
        region[u] = r;
        queue.push_back(u);
      }
    }
    if (regs.size() >= kMaxRegionFaces) throw FeatureError("Trop de faces pour un solide (plus de 20 000) : simplifiez d'abord le maillage");
    SmoothRegion fr;
    const double ln = sumN.Modulus();
    fr.prim.kind = PrimitiveKind::Plane;
    fr.prim.axis = gp_Dir(ln > 0 ? sumN / ln : n0);
    fr.prim.origin = gp_Pnt(sumA > 0 ? sumC / sumA : p0);
    fr.centroid = fr.prim.origin.XYZ();
    regs.push_back(fr);
  }
  if (fittedCount == 0) return {};

  const auto border = [&](int32_t he) { return region[tri(he)] != region[tri(twin[he])]; };
  std::vector<uint8_t> degree(nv, 0);
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && he < twin[he]) {
      degree[from(he)] = uint8_t(std::min(degree[from(he)] + 1, 255));
      degree[to(he)] = uint8_t(std::min(degree[to(he)] + 1, 255));
    }
  const auto nextBorder = [&](int32_t he) {
    int32_t h = next(he);
    while (!border(h)) h = next(twin[h]);
    return h;
  };
  std::unordered_map<int32_t, std::vector<int32_t>> leaving;
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && he < twin[he]) {
      leaving[from(he)].push_back(he);
      leaving[to(he)].push_back(twin[he]);
    }

  // 3. Vertices: at a node, the point closest to the fitted surfaces around it (alternating projections).
  BRep_Builder b;
  const double baseTol = std::max(o.diag * 1e-7, 1e-7);
  std::unordered_map<int32_t, TopoDS_Vertex> vertices;
  auto raise = [&](const TopoDS_Vertex& v, double tol) {
    if (tol > BRep_Tool::Tolerance(v)) b.UpdateVertex(v, tol);
  };
  auto vertexOf = [&](int32_t node) -> TopoDS_Vertex {
    if (auto it = vertices.find(node); it != vertices.end()) return it->second;
    std::vector<int32_t> rs;
    for (int32_t i = start[node]; i < start[node + 1]; i++) {
      const int32_t r = region[tri(around[i])];
      if (regs[r].fitted && std::find(rs.begin(), rs.end(), r) == rs.end()) rs.push_back(r);
    }
    gp_XYZ p = m.nodes[node].XYZ();
    if (rs.size() == 1) p = projectOn(regs[rs[0]].prim, p);
    else if (rs.size() > 1) {
      for (int it = 0; it < 64; it++) {
        gp_XYZ sum(0, 0, 0);
        for (const int32_t r : rs) sum += projectOn(regs[r].prim, p);
        const gp_XYZ q = sum / double(rs.size());
        const double moved = (q - p).Modulus();
        p = q;
        if (moved < baseTol * 1e-3) break;
      }
    }
    // Too far from the node (surfaces nearly tangent): the node itself.
    if ((p - m.nodes[node].XYZ()).Modulus() > 2 * o.tol) p = m.nodes[node].XYZ();
    double tol = baseTol;
    for (int32_t i = start[node]; i < start[node + 1]; i++) tol = std::max(tol, distanceTo(regs[region[tri(around[i])]].prim, gp_Pnt(p)));
    TopoDS_Vertex v;
    b.MakeVertex(v, gp_Pnt(p), tol * 1.5);
    vertices.emplace(node, v);
    return v;
  };

  // 4. Edges of the chains of border edges between junctions: exact between two fitted surfaces, otherwise straight
  // pieces (Douglas-Peucker within distTol).
  std::vector<TopoDS_Edge> pieces;
  std::vector<int32_t> pieceOf(size_t(nt) * 3, -1);
  std::vector<uint8_t> fwdOf(size_t(nt) * 3, 1);
  std::vector<Handle(Geom_Surface)> surfaces(regs.size());
  for (size_t r = 0; r < regs.size(); r++) surfaces[r] = surfaceOf(regs[r]);
  int exactCount = 0;

  auto exactEdge = [&](const std::vector<int32_t>& hes, int32_t ra, int32_t rb) -> std::optional<ExactEdge> {
    // Between two planes: the straight pieces are exact.
    if (regs[ra].prim.kind == PrimitiveKind::Plane && regs[rb].prim.kind == PrimitiveKind::Plane) return std::nullopt;
    std::vector<int32_t> nodes;
    for (const int32_t h : hes) nodes.push_back(from(h));
    nodes.push_back(to(hes.back()));
    const bool closed = nodes.front() == nodes.back();
    Handle(Geom_Curve) best;
    double bestDist = std::numeric_limits<double>::infinity();
    try {
      GeomAPI_IntSS inter(surfaces[ra], surfaces[rb], Precision::Confusion());
      if (!inter.IsDone()) return std::nullopt;
      for (int i = 1; i <= inter.NbLines(); i++) {
        Handle(Geom_Curve) c = inter.Line(i);
        if (auto tc = Handle(Geom_TrimmedCurve)::DownCast(c); !tc.IsNull() && (tc->BasisCurve()->IsKind(STANDARD_TYPE(Geom_Conic)) || tc->BasisCurve()->IsKind(STANDARD_TYPE(Geom_Line))))
          c = tc->BasisCurve();
        double worst = 0;
        const size_t stepN = std::max<size_t>(1, nodes.size() / 64);
        for (size_t k = 0; k < nodes.size() && worst < bestDist; k += stepN) {
          GeomAPI_ProjectPointOnCurve proj(m.nodes[nodes[k]], c);
          worst = proj.NbPoints() > 0 ? std::max(worst, proj.LowerDistance()) : std::numeric_limits<double>::infinity();
        }
        if (worst < bestDist) bestDist = worst, best = c;
      }
    } catch (const Standard_Failure&) {
      return std::nullopt;
    }
    if (best.IsNull() || bestDist > 2 * o.tol) return std::nullopt;
    // A closed curve (a circle around a bore or a shaft): its vertex on the seam of the curved surface, where the
    // seam edge added for the face going all around then ends (no split of the circle).
    TopoDS_Vertex v0, v1;
    if (closed && best->IsPeriodic()) {
      const int32_t rc = regs[ra].prim.kind != PrimitiveKind::Plane ? ra : rb;
      GeomAPI_ProjectPointOnSurf ps(m.nodes[nodes.front()], surfaces[rc]);
      if (ps.NbPoints() > 0) {
        double u = 0, v = 0;
        ps.LowerDistanceParameters(u, v);
        GeomAPI_ProjectPointOnCurve pc(surfaces[rc]->Value(0, v), best);
        if (pc.NbPoints() > 0 && pc.LowerDistance() <= 2 * o.tol) {
          b.MakeVertex(v0, pc.NearestPoint(), baseTol * 1.5);
          v1 = v0;
        }
      }
    }
    if (v0.IsNull()) v0 = vertexOf(nodes.front()), v1 = vertexOf(nodes.back());
    auto param = [&](const gp_Pnt& p, double& dist) {
      GeomAPI_ProjectPointOnCurve proj(p, best);
      if (proj.NbPoints() == 0) throw Standard_Failure("projection");
      dist = proj.LowerDistance();
      return proj.LowerDistanceParameter();
    };
    try {
      double d0 = 0, d1 = 0, dm = 0;
      double t0 = param(BRep_Tool::Pnt(v0), d0), t1 = closed ? t0 : param(BRep_Tool::Pnt(v1), d1);
      if (d0 > 2 * o.tol || d1 > 2 * o.tol) return std::nullopt;
      // A point inside the chain tells the direction along the curve.
      const gp_Pnt inner = closed ? m.nodes[nodes[1]]
                           : nodes.size() >= 3 ? m.nodes[nodes[nodes.size() / 2]]
                                               : gp_Pnt((m.nodes[nodes[0]].XYZ() + m.nodes[nodes[1]].XYZ()) / 2);
      double tm = param(inner, dm);
      bool fwd = true;
      double lo = 0, hi = 0;
      if (best->IsPeriodic()) {
        const double T = best->Period();
        auto wrap = [&](double t, double base) { return base + std::fmod(std::fmod(t - base, T) + T, T); };
        if (closed) {
          fwd = wrap(tm, t0) - t0 < T / 2;
          lo = t0, hi = t0 + T;
        } else {
          const double e = wrap(t1, t0), mid = wrap(tm, t0);
          fwd = mid < e;
          if (fwd) lo = t0, hi = e;
          else lo = t1, hi = wrap(t0, t1);
        }
      } else {
        if (closed) return std::nullopt;
        fwd = t1 > t0;
        lo = std::min(t0, t1), hi = std::max(t0, t1);
        if (lo < best->FirstParameter() - 1e-9 || hi > best->LastParameter() + 1e-9) return std::nullopt;
      }
      if (hi - lo < 1e-9) return std::nullopt;
      const TopoDS_Vertex& vf = fwd ? v0 : v1;
      const TopoDS_Vertex& vl = fwd ? v1 : v0;
      TopoDS_Edge e;
      b.MakeEdge(e, best, Precision::Confusion());
      b.Add(e, vf.Oriented(TopAbs_FORWARD));
      b.Add(e, vl.Oriented(TopAbs_REVERSED));
      b.Range(e, lo, hi);
      e.Closed(closed);
      raise(vf, best->Value(lo).Distance(BRep_Tool::Pnt(vf)) * 1.5 + baseTol);
      raise(vl, best->Value(hi).Distance(BRep_Tool::Pnt(vl)) * 1.5 + baseTol);
      return ExactEdge{e, fwd};
    } catch (const Standard_Failure&) {
      return std::nullopt;
    }
  };

  auto chainFrom = [&](int32_t he0) {
    std::vector<int32_t> hes{he0};
    for (;;) {
      const int32_t v = to(hes.back());
      if (degree[v] != 2 || v == from(he0)) break;
      const auto& out = leaving[v];
      const int32_t prevTwin = twin[hes.back()];
      hes.push_back(out[0] == prevTwin ? out[1] : out[0]);
    }
    const int32_t ra = region[tri(he0)], rb = region[tri(twin[he0])];
    if (regs[ra].fitted && regs[rb].fitted)
      if (const std::optional<ExactEdge> ex = exactEdge(hes, ra, rb)) {
        const int32_t id = int32_t(pieces.size());
        pieces.push_back(ex->edge);
        for (const int32_t h : hes) {
          pieceOf[h] = pieceOf[twin[h]] = id;
          fwdOf[h] = ex->fwd;
          fwdOf[twin[h]] = !ex->fwd;
        }
        exactCount++;
        return;
      }
    // Straight pieces between the nodes kept by Douglas-Peucker.
    const size_t n = hes.size() + 1;
    const auto node = [&](size_t i) { return i < hes.size() ? from(hes[i]) : to(hes.back()); };
    std::vector<uint8_t> kept(n, 0);
    kept[0] = kept[n - 1] = 1;
    std::vector<std::pair<size_t, size_t>> stack{{0, n - 1}};
    while (!stack.empty()) {
      const auto [i, j] = stack.back();
      stack.pop_back();
      if (j <= i + 1) continue;
      const gp_XYZ a = m.nodes[node(i)].XYZ(), d = m.nodes[node(j)].XYZ() - a;
      const double l = d.Modulus();
      size_t farK = i;
      double farDist = -1;
      for (size_t k = i + 1; k < j; k++) {
        const gp_XYZ p = m.nodes[node(k)].XYZ() - a;
        const double dist = l > 0 ? p.Crossed(d).Modulus() / l : p.Modulus();
        if (dist > farDist) farDist = dist, farK = k;
      }
      if (farDist > distTol || l == 0) {
        kept[farK] = 1;
        stack.push_back({i, farK});
        stack.push_back({farK, j});
      }
    }
    size_t i = 0;
    while (i + 1 < n) {
      size_t j = i + 1;
      while (!kept[j]) j++;
      const TopoDS_Vertex va = vertexOf(node(i)), vb = vertexOf(node(j));
      if (va.IsSame(vb)) throw FeatureError("La conversion en solide a échoué");
      TopoDS_Edge e = BRepBuilderAPI_MakeEdge(va, vb).Edge();
      // Tolerance: distance of the straight piece to the surfaces of the two regions (chord of a curved face).
      const gp_XYZ pa = BRep_Tool::Pnt(va).XYZ(), pb = BRep_Tool::Pnt(vb).XYZ();
      double tol = baseTol;
      for (int s = 0; s <= 8; s++) {
        const gp_Pnt p(pa + (pb - pa) * (s / 8.0));
        tol = std::max({tol, distanceTo(regs[ra].prim, p), distanceTo(regs[rb].prim, p)});
      }
      b.UpdateEdge(e, tol * 1.5);
      raise(va, tol * 1.5);
      raise(vb, tol * 1.5);
      const int32_t id = int32_t(pieces.size());
      pieces.push_back(e);
      for (size_t k = i; k < j; k++) {
        pieceOf[hes[k]] = pieceOf[twin[hes[k]]] = id;
        fwdOf[hes[k]] = 1;
        fwdOf[twin[hes[k]]] = 0;
      }
      i = j;
    }
  };
  for (const auto& [v, out] : leaving)
    if (degree[v] != 2)
      for (const int32_t he : out)
        if (pieceOf[he] < 0) chainFrom(he);
  for (int32_t he = 0; he < nt * 3; he++)
    if (border(he) && pieceOf[he] < 0) chainFrom(he);
  leaving.clear();

  // 5. Loops of each region, then one face per region on its surface.
  struct Loop {
    std::vector<TopoDS_Edge> edges;
    double area = 0;
  };
  std::vector<std::vector<Loop>> loops(regs.size());
  std::vector<uint8_t> seen(size_t(nt) * 3, 0);
  for (int32_t he0 = 0; he0 < nt * 3; he0++) {
    if (!border(he0) || seen[he0]) continue;
    std::vector<int32_t> hes;
    for (int32_t h = he0; !seen[h]; h = nextBorder(h)) {
      seen[h] = 1;
      hes.push_back(h);
    }
    if (nextBorder(hes.back()) != he0) return {};
    const int32_t r = region[tri(he0)];
    Loop loop;
    gp_XYZ newell(0, 0, 0);
    for (const int32_t h : hes) newell += m.nodes[from(h)].XYZ().Crossed(m.nodes[to(h)].XYZ());
    loop.area = newell.Dot(surfaces[r]->IsKind(STANDARD_TYPE(Geom_Plane)) ? Handle(Geom_Plane)::DownCast(surfaces[r])->Axis().Direction().XYZ() : gp_XYZ(0, 0, 0)) / 2;
    const auto oriented = [&](int32_t h) { return fwdOf[h] ? pieces[pieceOf[h]] : TopoDS::Edge(pieces[pieceOf[h]].Reversed()); };
    size_t s = 0;
    while (s < hes.size() && pieceOf[hes[s]] == pieceOf[hes[(s + hes.size() - 1) % hes.size()]]) s++;
    if (s == hes.size()) loop.edges.push_back(oriented(hes[0]));  // one closed edge
    else
      for (size_t i = 0; i < hes.size(); i++) {
        const int32_t h = hes[(s + i) % hes.size()], prev = hes[(s + i + hes.size() - 1) % hes.size()];
        if (pieceOf[h] != pieceOf[prev]) loop.edges.push_back(oriented(h));
      }
    loops[r].push_back(std::move(loop));
  }

  TopoDS_Shell shell;
  b.MakeShell(shell);
  for (size_t r = 0; r < regs.size(); r++) {
    auto& ls = loops[r];
    const bool planar = regs[r].prim.kind == PrimitiveKind::Plane;
    if (planar) {
      if (std::count_if(ls.begin(), ls.end(), [](const Loop& l) { return l.area > 0; }) != 1) return {};
      std::stable_partition(ls.begin(), ls.end(), [](const Loop& l) { return l.area > 0; });
    }
    TopoDS_Face face;
    b.MakeFace(face, surfaces[r], Precision::Confusion());
    for (const Loop& l : ls) {
      TopoDS_Wire wire;
      b.MakeWire(wire);
      for (const TopoDS_Edge& e : l.edges) b.Add(wire, e);
      wire.Closed(true);
      b.Add(face, wire);
    }
    if (planar)
      for (const Loop& l : ls)
        for (const TopoDS_Edge& e : l.edges) BRepLib::BuildPCurveForEdgeOnPlane(e, face);
    b.Add(shell, face);
  }
  shell.Closed(true);
  TopoDS_Solid solid;
  b.MakeSolid(solid);
  b.Add(solid, shell);

  // 6. Curves on the curved faces (projected), seams of the faces that go all around, tolerances.
  TopoDS_Shape result;
  try {
    ShapeFix_Shape fix(solid);
    fix.SetPrecision(baseTol);
    fix.SetMinTolerance(baseTol);
    fix.SetMaxTolerance(std::max(o.tol * 4, baseTol * 10));
    fix.Perform();
    result = fix.Shape();
  } catch (const Standard_Failure&) {
    return {};
  }
  TopTools_IndexedMapOfShape solids;
  TopExp::MapShapes(result, TopAbs_SOLID, solids);
  if (solids.Extent() != 1 || !BRepCheck_Analyzer(result).IsValid()) return {};
  result = solids(1);
  // Volume of the mesh (signed tetrahedra): a B-rep far from it went wrong (a face on the wrong side).
  double volume = 0;
  for (const auto& t : m.tris) volume += m.nodes[t[0]].XYZ().Dot(m.nodes[t[1]].XYZ().Crossed(m.nodes[t[2]].XYZ())) / 6;
  GProp_GProps props;
  BRepGProp::VolumeProperties(result, props);
  if (std::abs(std::abs(props.Mass()) - std::abs(volume)) > 0.15 * std::abs(volume)) return {};
  (void)exactCount;
  return result;
}

}  // namespace

FeatureOutput buildMeshToSolid(const BuildContext& ctx) {
  const Body* base = ctx.prev();
  if (!base || base->kind != BodyKind::Mesh) throw FeatureError("Aucun maillage cible : choisissez un corps maillé");
  TriMesh m = meshOf(base->shape);
  Bnd_Box box;
  for (const gp_Pnt& p : m.nodes) box.Add(p);
  const double diag = box.IsVoid() ? 1 : std::sqrt(box.SquareExtent());
  weldMesh(m, std::max(diag * 1e-7, 1e-9));
  TopoDS_Shape result;
  if (ctx.str("surfaces") == "smooth") {
    if (m.tris.size() > kMaxRegionTriangles)
      throw FeatureError("Trop de triangles pour un solide (" + std::to_string(m.tris.size()) + ", au plus 3 000 000) : simplifiez d'abord le maillage");
    // Tolerance of the fits: given, or from the size of the mesh.
    const double given = ctx.has("tolerance") ? ctx.num("tolerance") : 0;
    SmoothOptions o{given > 0 ? given : std::max(diag * 5e-4, 1e-4), diag};
    result = smoothSolid(m, o);
    if (result.IsNull()) {
      o.cones = o.spheres = false;
      result = smoothSolid(m, o);
    }
    if (result.IsNull()) result = regionsSolid(m, diag);
  } else if (ctx.str("regions") == "yes") {
    if (m.tris.size() > kMaxRegionTriangles)
      throw FeatureError("Trop de triangles pour un solide (" + std::to_string(m.tris.size()) + ", au plus 3 000 000) : simplifiez d'abord le maillage");
    result = regionsSolid(m, diag);
  } else {
    result = facetsSolid(m, diag, ctx.str("merge") != "no");
  }
  GProp_GProps props;
  BRepGProp::VolumeProperties(result, props);
  if (props.Mass() < 0) result.Reverse();
  if (!BRepCheck_Analyzer(result).IsValid()) throw FeatureError("Le solide obtenu n'est pas valide : réparez ou simplifiez le maillage");
  Body out;
  out.shape = result;
  out.kind = BodyKind::Solid;
  // Faces named by rank, like a STEP import: "<body>/face(k)".
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(result, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) out.names.set(faces(i), ctx.targetId() + "/face(" + std::to_string(i) + ")");
  return out;
}

}  // namespace cad
