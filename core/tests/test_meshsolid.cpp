// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh to solid: a closed mesh becomes a valid B-rep solid (facets, or coplanar facets merged), usable by every solid
// feature and exported to STEP; open or too large meshes are refused.
#include "tests/fixtures.hpp"
#include "tests/meshfixtures.hpp"
#include "mesh/manifold.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Ax2.hxx>
#include <map>

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <iostream>
#include <numbers>
#include <string>
#include <vector>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.error;
  return "?";
}

Json toSolid(const char* merge = "yes") {
  Json f = feature("s", "meshToSolid", {{"merge", merge}});
  f["body"] = "m";
  return f;
}

Json toRegions() {
  Json f = feature("s", "meshToSolid", {{"regions", "yes"}});
  f["body"] = "m";
  return f;
}

/// Rectangle o + [0, 1] u + [0, 1] v cut in n × n squares (u × v points outwards).
void grid(std::vector<Tri>& out, std::array<float, 3> o, std::array<float, 3> u, std::array<float, 3> v, int n) {
  auto p = [&](int a, int b) {
    std::array<float, 3> r;
    for (int k = 0; k < 3; k++) r[k] = o[k] + (u[k] * float(a) + v[k] * float(b)) / float(n);
    return r;
  };
  for (int i = 0; i < n; i++)
    for (int j = 0; j < n; j++) {
      out.push_back({p(i, j), p(i + 1, j), p(i + 1, j + 1)});
      out.push_back({p(i, j), p(i + 1, j + 1), p(i, j + 1)});
    }
}

/// Block 30 × 30 × 10 with a square pocket [10, 20]² of depth `d` from the top (d = 10: through), every 10 mm cell cut in
/// n × n squares.
std::vector<Tri> pocketBlock(float d, int n) {
  std::vector<Tri> out;
  const float t = 10, b = t - d;
  for (int i = 0; i < 3; i++)
    for (int j = 0; j < 3; j++) {
      const float x = 10.f * i, y = 10.f * j;
      const bool hole = i == 1 && j == 1;
      if (!hole) grid(out, {x, y, t}, {10, 0, 0}, {0, 10, 0}, n);
      if (!hole || d < 10) grid(out, {x, y, 0}, {0, 10, 0}, {10, 0, 0}, n);
    }
  for (int i = 0; i < 3; i++) {
    const float s = 10.f * i;
    grid(out, {s, 0, 0}, {10, 0, 0}, {0, 0, 10}, n);
    grid(out, {s, 30, 0}, {0, 0, 10}, {10, 0, 0}, n);
    grid(out, {0, s, 0}, {0, 0, 10}, {0, 10, 0}, n);
    grid(out, {30, s, 0}, {0, 10, 0}, {0, 0, 10}, n);
  }
  grid(out, {10, 10, b}, {0, 10, 0}, {0, 0, d}, n);
  grid(out, {20, 10, b}, {0, 0, d}, {0, 10, 0}, n);
  grid(out, {10, 10, b}, {0, 0, d}, {10, 0, 0}, n);
  grid(out, {10, 20, b}, {10, 0, 0}, {0, 0, d}, n);
  if (d < 10) grid(out, {10, 10, b}, {10, 0, 0}, {0, 10, 0}, n);
  return out;
}

/// Sphere of radius 10 in `lon` meridians and `lat` parallels: planar quads (two triangles), triangles at the poles.
std::vector<Tri> uvSphere(int lon, int lat) {
  auto p = [&](int i, int j) {
    const double th = std::numbers::pi * j / lat, ph = 2 * std::numbers::pi * i / lon;
    return std::array<float, 3>{float(10 * std::sin(th) * std::cos(ph)), float(10 * std::sin(th) * std::sin(ph)), float(10 * std::cos(th))};
  };
  std::vector<Tri> out;
  for (int i = 0; i < lon; i++)
    for (int j = 0; j < lat; j++) {
      if (j > 0) out.push_back({p(i, j), p(i, j + 1), p(i + 1, j)});
      if (j < lat - 1) out.push_back({p(i + 1, j), p(i, j + 1), p(i + 1, j + 1)});
    }
  return out;
}

/// Triangle soup of the display mesh of a B-rep solid (nodes on the exact surfaces).
std::vector<Tri> soupOf(const TopoDS_Shape& shape, double deflection) {
  const TriMesh m = trianglesOf(shape, deflection);
  std::vector<Tri> out;
  for (const auto& t : m.tris) {
    Tri tri;
    for (int k = 0; k < 3; k++) tri[k] = {float(m.nodes[t[k]].X()), float(m.nodes[t[k]].Y()), float(m.nodes[t[k]].Z())};
    out.push_back(tri);
  }
  return out;
}

/// Flange Ø80 × 10, bore Ø30, four holes Ø8 on a Ø60 circle.
TopoDS_Shape drilledFlange() {
  TopoDS_Shape s = BRepPrimAPI_MakeCylinder(40, 10).Shape();
  s = BRepAlgoAPI_Cut(s, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, -1), gp_Dir(0, 0, 1)), 15, 12).Shape()).Shape();
  for (int i = 0; i < 4; i++) {
    const double a = i * std::numbers::pi / 2;
    s = BRepAlgoAPI_Cut(s, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(30 * std::cos(a), 30 * std::sin(a), -1), gp_Dir(0, 0, 1)), 4, 12).Shape()).Shape();
  }
  return s;
}

/// Stepped shaft along Z: Ø20 × 30, Ø30 × 20, Ø16 × 25 with a 1 mm chamfer at its end (a cone).
TopoDS_Shape steppedShaft() {
  TopoDS_Shape s = BRepPrimAPI_MakeCylinder(10, 30).Shape();
  s = BRepAlgoAPI_Fuse(s, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 30), gp_Dir(0, 0, 1)), 15, 20).Shape()).Shape();
  s = BRepAlgoAPI_Fuse(s, BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(0, 0, 50), gp_Dir(0, 0, 1)), 8, 25).Shape()).Shape();
  // Chamfer the circular edge at z = 75.
  BRepFilletAPI_MakeChamfer ch(s);
  TopTools_IndexedMapOfShape edges;
  TopExp::MapShapes(s, TopAbs_EDGE, edges);
  for (int i = 1; i <= edges.Extent(); i++) {
    BRepAdaptor_Curve c(TopoDS::Edge(edges(i)));
    if (c.GetType() == GeomAbs_Circle && std::abs(c.Circle().Location().Z() - 75) < 1e-6) ch.Add(1, TopoDS::Edge(edges(i)));
  }
  return ch.Shape();
}

/// Faces of the converted body by surface type.
std::map<GeomAbs_SurfaceType, int> surfaceKinds(const TopoDS_Shape& s) {
  std::map<GeomAbs_SurfaceType, int> out;
  for (TopExp_Explorer ex(s, TopAbs_FACE); ex.More(); ex.Next()) out[BRepAdaptor_Surface(TopoDS::Face(ex.Current())).GetType()]++;
  return out;
}

Json toSmooth() {
  Json f = feature("s", "meshToSolid", {{"surfaces", "smooth"}});
  f["body"] = "m";
  return f;
}

/// Converts `shape`'s display mesh to a smooth solid, next to a copy of the mesh, and returns the deviation of the
/// mesh nodes to the solid (meshDeviation) with the faces by kind.
struct SmoothCase {
  RecomputeOutput out;
  std::map<GeomAbs_SurfaceType, int> kinds;
  double deviation = 0;
  size_t triangles = 0;
};
SmoothCase convertSmooth(Engine& e, const TopoDS_Shape& shape, const char* docId) {
  const std::vector<Tri> tris = soupOf(shape, 0.05);
  Json doc = document({importMesh(tris, "ref"), importMesh(tris, "m"), toSmooth()});
  doc["docId"] = docId;
  SmoothCase c;
  c.triangles = tris.size();
  c.out = e.recompute(doc);
  const std::optional<TopoDS_Shape> part = e.partShape(docId);
  if (part) c.kinds = surfaceKinds(*part);
  const Json dev = e.query(docId, {{"kind", "meshDeviation"}, {"body", "ref"}, {"reference", {"m"}}});
  c.deviation = std::max(std::abs(dev.at("min").get<double>()), std::abs(dev.at("max").get<double>()));
  return c;
}

}  // namespace

TEST_CASE("mesh to solid, smooth: analytic faces on a drilled flange and a stepped shaft", "[meshsolid]") {
  Engine e;
  SmoothCase flange = convertSmooth(e, drilledFlange(), "flange");
  REQUIRE(allOk(flange.out));
  // Top and bottom planes, outer cylinder, bore and four holes: 8 analytic faces, no facet.
  CHECK(flange.kinds[GeomAbs_Plane] == 2);
  CHECK(flange.kinds[GeomAbs_Cylinder] == 6);
  CHECK(flange.deviation < 0.05);
  std::cout << "smooth flange: " << flange.triangles << " triangles, deviation " << flange.deviation << " mm\n";

  SmoothCase shaft = convertSmooth(e, steppedShaft(), "shaft");
  REQUIRE(allOk(shaft.out));
  // End faces and shoulders (4 planes), 3 cylinders, the chamfer cone.
  CHECK(shaft.kinds[GeomAbs_Plane] == 4);
  CHECK(shaft.kinds[GeomAbs_Cylinder] == 3);
  CHECK(shaft.kinds[GeomAbs_Cone] == 1);
  CHECK(shaft.deviation < 0.05);
  std::cout << "smooth shaft: " << shaft.triangles << " triangles, deviation " << shaft.deviation << " mm\n";

  // Solid features apply afterwards: fillets on every edge (exact circles, not split by the seams).
  const std::vector<Tri> tris = soupOf(drilledFlange(), 0.05);
  const RecomputeOutput alone = e.recompute(document({importMesh(tris), toSmooth()}));
  REQUIRE(allOk(alone));
  CHECK(alone.faceNames.size() == 8);
  const double vFlange = std::numbers::pi * (40 * 40 - 15 * 15 - 4 * 4 * 4) * 10;
  CHECK_THAT(alone.mass->volume, WithinAbs(vFlange, vFlange * 2e-3));
  const RecomputeOutput filleted = e.recompute(document({importMesh(tris), toSmooth(), fillet(0.5, "fl")}));
  CHECK(allOk(filleted));
  for (const FeatureStatus& st : filleted.statuses)
    if (!st.ok) std::cout << st.id << ": " << st.error << "\n";
}

TEST_CASE("mesh to solid, smooth: a cube stays planar, a faceted sphere becomes a sphere", "[meshsolid]") {
  Engine e;
  const RecomputeOutput cube = e.recompute(document({importMesh(finerCube(4)), toSmooth()}));
  REQUIRE(allOk(cube));
  CHECK(cube.faceNames.size() == 6);
  CHECK_THAT(cube.mass->volume, WithinAbs(1000, 1e-6));
  const RecomputeOutput ball = e.recompute(document({importMesh(uvSphere(48, 24)), toSmooth()}));
  REQUIRE(allOk(ball));
  CHECK(ball.faceNames.size() <= 2);
  CHECK_THAT(ball.mass->volume, WithinAbs(4.0 / 3 * std::numbers::pi * 1000, 4.0 / 3 * std::numbers::pi * 1000 * 0.01));
}

TEST_CASE("mesh to solid: facets, or one face per flat side", "[meshsolid]") {
  Engine e;
  const RecomputeOutput facets = e.recompute(document({importMesh(cubeSoup()), toSolid("no")}));
  REQUIRE(allOk(facets));
  REQUIRE(facets.bodies.size() == 1);
  CHECK(facets.bodies[0].kind == BodyKind::Solid);
  CHECK(facets.faceNames.size() == 12);
  CHECK_THAT(facets.mass->volume, WithinAbs(1000, 1e-6));
  // The converted body becomes the active body (default target of the solid features).
  CHECK(facets.activeBody == "m");

  const RecomputeOutput merged = e.recompute(document({importMesh(finerCube(4)), toSolid()}));
  REQUIRE(allOk(merged));
  CHECK(merged.faceNames.size() == 6);
  CHECK(merged.edgeNames.size() == 12);
  CHECK(merged.faceNames[0] == "m/face(1)");
  CHECK_THAT(merged.mass->volume, WithinAbs(1000, 1e-6));
  CHECK_THAT(merged.mass->area, WithinAbs(600, 1e-6));
}

TEST_CASE("mesh to solid: fillets, STEP export and solid features afterwards", "[meshsolid]") {
  Engine e;
  Json round = fillet(1, "fl");
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup()), toSolid(), round}));
  REQUIRE(allOk(r));
  // 12 edges of 8 mm between the corner blends: 12 × 8 × (1 − π/4) removed, plus the 8 corners.
  CHECK(r.mass->volume < 1000 - 12 * 8 * (1 - 3.14159265 / 4));
  CHECK(r.mass->volume > 970);
  const std::vector<uint8_t> step = e.exportShape("step");
  CHECK(std::string(step.begin(), step.end()).find("MANIFOLD_SOLID_BREP") != std::string::npos);
}

TEST_CASE("mesh to solid: refuses an open mesh, a too large one, and a solid target", "[meshsolid]") {
  Engine e;
  std::vector<Tri> open = cubeSoup();
  open.pop_back();
  CHECK(errorOf(e.recompute(document({importMesh(open), toSolid()})), "s").find("n'est pas fermé") != std::string::npos);
  CHECK(errorOf(e.recompute(document({importMesh(finerCube(60)), toSolid()})), "s").find("Trop de triangles") == 0);
  Json onBlock = feature("s", "meshToSolid", {{"merge", "yes"}});
  onBlock["body"] = "f0";
  CHECK(errorOf(e.recompute(document({block(), onBlock})), "s") == "Le corps cible n'est pas un maillage");
}

TEST_CASE("mesh to solid by planar regions: one face per flat side, holes, planar facets", "[meshsolid]") {
  Engine e;
  // 43 200 triangles (refused one face per triangle): 6 faces, 12 straight edges.
  const RecomputeOutput cube = e.recompute(document({importMesh(finerCube(60)), toRegions()}));
  REQUIRE(allOk(cube));
  CHECK(cube.bodies[0].kind == BodyKind::Solid);
  CHECK(cube.faceNames.size() == 6);
  CHECK(cube.edgeNames.size() == 12);
  CHECK(cube.faceNames[0] == "m/face(1)");
  CHECK_THAT(cube.mass->volume, WithinAbs(1000, 1e-6));
  CHECK_THAT(cube.mass->area, WithinAbs(600, 1e-6));

  // Through pocket: top and bottom faces with a hole, 4 + 4 walls; 24 edges.
  const RecomputeOutput through = e.recompute(document({importMesh(pocketBlock(10, 6)), toRegions()}));
  REQUIRE(allOk(through));
  CHECK(through.faceNames.size() == 10);
  CHECK(through.edgeNames.size() == 24);
  CHECK_THAT(through.mass->volume, WithinAbs(8000, 1e-5));
  // Blind pocket: a floor, the top face with a hole.
  const RecomputeOutput blind = e.recompute(document({importMesh(pocketBlock(4, 6)), toRegions(), fillet(1, "fl")}));
  REQUIRE(allOk(blind));
  const RecomputeOutput blindOnly = e.recompute(document({importMesh(pocketBlock(4, 6)), toRegions()}));
  REQUIRE(allOk(blindOnly));
  CHECK(blindOnly.faceNames.size() == 11);
  CHECK_THAT(blindOnly.mass->volume, WithinAbs(9000 - 400, 1e-5));

  // Planar quads of a faceted sphere merged, no curved surface: one face per quad or pole triangle.
  const RecomputeOutput sphere = e.recompute(document({importMesh(uvSphere(24, 12)), toRegions()}));
  REQUIRE(allOk(sphere));
  CHECK(sphere.faceNames.size() == 24 * 10 + 2 * 24);
  CHECK(sphere.mass->volume < 4.0 / 3 * std::numbers::pi * 1000);
  CHECK(sphere.mass->volume > 0.9 * 4.0 / 3 * std::numbers::pi * 1000);
}

TEST_CASE("mesh to solid by planar regions: refuses too many faces and an open mesh", "[meshsolid]") {
  Engine e;
  // 160 × 140 sphere: 22 400 planar faces (above 20 000).
  CHECK(errorOf(e.recompute(document({importMesh(uvSphere(160, 140)), toRegions()})), "s").find("Trop de faces planes") == 0);
  std::vector<Tri> open = finerCube(8);
  open.pop_back();
  CHECK(errorOf(e.recompute(document({importMesh(open), toRegions()})), "s").find("n'est pas fermé") != std::string::npos);
}

TEST_CASE("mesh to solid by planar regions: timing on ~500 000 triangles", "[meshsolid][.bench]") {
  Engine e;
  const std::vector<Tri> tris = pocketBlock(4, 86);
  using clock = std::chrono::steady_clock;
  // Same engine: the import is cached on the second recompute, which measures the conversion alone.
  auto t0 = clock::now();
  REQUIRE(allOk(e.recompute(document({importMesh(tris)}))));
  auto t1 = clock::now();
  const RecomputeOutput r = e.recompute(document({importMesh(tris), toRegions()}));
  auto t2 = clock::now();
  REQUIRE(allOk(r));
  CHECK(r.faceNames.size() == 11);
  const auto ms = [](auto d) { return std::chrono::duration_cast<std::chrono::milliseconds>(d).count(); };
  std::cout << "meshToSolid regions: " << tris.size() << " triangles, import " << ms(t1 - t0) << " ms, conversion (cached import) " << ms(t2 - t1) << " ms\n";
}
