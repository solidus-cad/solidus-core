// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Reverse engineering on meshes: primitive fitting, regions, sections, deviation map (analysis/fit, analysis/meshregions,
// Engine::query).
#include "analysis/fit.hpp"
#include "analysis/meshregions.hpp"
#include "tests/fixtures.hpp"
#include "tests/meshfixtures.hpp"

#include <catch_amalgamated.hpp>

#include <gp_Ax1.hxx>
#include <gp_Lin.hxx>

#include <cmath>
#include <numbers>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {

constexpr double kPi = std::numbers::pi;

/// Closed faceted cylinder of radius r and height h on the Z axis, centred at (cx, cy): `n` facets, two caps.
std::vector<Tri> cylinderSoup(float r, float h, int n, float cx = 0, float cy = 0) {
  std::vector<Tri> out;
  auto at = [&](int k, float z) {
    const double a = 2 * kPi * k / n;
    return std::array<float, 3>{cx + float(r * std::cos(a)), cy + float(r * std::sin(a)), z};
  };
  const std::array<float, 3> bottom{cx, cy, 0}, top{cx, cy, h};
  for (int k = 0; k < n; k++) {
    out.push_back({at(k, 0), at(k + 1, 0), at(k + 1, h)});
    out.push_back({at(k, 0), at(k + 1, h), at(k, h)});
    out.push_back({bottom, at(k + 1, 0), at(k, 0)});
    out.push_back({top, at(k, h), at(k + 1, h)});
  }
  return out;
}

TriMesh triMesh(const std::vector<Tri>& soup) {
  TriMesh m;
  for (const Tri& t : soup) {
    const int32_t base = int32_t(m.nodes.size());
    for (const auto& p : t) m.nodes.emplace_back(p[0], p[1], p[2]);
    m.tris.push_back({base, base + 1, base + 2});
  }
  weldMesh(m, 1e-6);
  return m;
}

}  // namespace

TEST_CASE("primitive fitting: plane, cylinder, cone, sphere", "[reverse]") {
  std::vector<gp_Pnt> pts;
  std::vector<gp_Dir> nrm;
  // Quarter of a cylinder of radius 7 around the axis (1, 2, z).
  for (int i = 0; i <= 10; i++)
    for (int j = 0; j <= 5; j++) {
      const double a = kPi / 2 * i / 10;
      pts.emplace_back(1 + 7 * std::cos(a), 2 + 7 * std::sin(a), j * 3.0);
      nrm.emplace_back(std::cos(a), std::sin(a), 0);
    }
  const auto cyl = fitPrimitive(PrimitiveKind::Cylinder, pts, nrm);
  REQUIRE(cyl);
  CHECK_THAT(cyl->radius, WithinAbs(7, 1e-6));
  CHECK_THAT(std::abs(cyl->axis.Z()), WithinAbs(1, 1e-9));
  CHECK_THAT(gp_Lin(gp_Ax1(cyl->origin, cyl->axis)).Distance(gp_Pnt(1, 2, 0)), WithinAbs(0, 1e-6));
  // The same points are not a plane (aligned along a curve, they still span a surface), but a flat patch is.
  std::vector<gp_Pnt> flat;
  std::vector<gp_Dir> up;
  for (int i = 0; i < 5; i++)
    for (int j = 0; j < 5; j++) {
      flat.emplace_back(i, j, 3 + 0.5 * i);
      up.emplace_back(-0.5, 0, 1);
    }
  const auto plane = fitPrimitive(PrimitiveKind::Plane, flat, up);
  REQUIRE(plane);
  CHECK_THAT(plane->axis.Angle(gp_Dir(-0.5, 0, 1)), WithinAbs(0, 1e-9));
  CHECK_THAT(distanceTo(*plane, gp_Pnt(0, 0, 3)), WithinAbs(0, 1e-9));
  // A flat region has no cylinder axis.
  CHECK_FALSE(fitPrimitive(PrimitiveKind::Cylinder, flat, up));

  // Cone of half-angle 30° with its apex at (0, 0, 10), opening downwards.
  std::vector<gp_Pnt> cp;
  std::vector<gp_Dir> cn;
  const double t = kPi / 6;
  for (int i = 0; i < 12; i++)
    for (int j = 1; j <= 4; j++) {
      const double a = 2 * kPi * i / 12, h = 2.0 * j;
      cp.emplace_back(h * std::tan(t) * std::cos(a), h * std::tan(t) * std::sin(a), 10 - h);
      cn.emplace_back(std::cos(t) * std::cos(a), std::cos(t) * std::sin(a), std::sin(t));
    }
  const auto cone = fitPrimitive(PrimitiveKind::Cone, cp, cn);
  REQUIRE(cone);
  CHECK_THAT(cone->angle, WithinAbs(t, 1e-6));
  CHECK_THAT(cone->origin.Distance(gp_Pnt(0, 0, 10)), WithinAbs(0, 1e-6));
  CHECK_THAT(cone->axis.Z(), WithinAbs(-1, 1e-9));
  CHECK_THAT(distanceTo(*cone, gp_Pnt(0, 0, 0)), WithinAbs(10 * std::sin(t), 1e-6));

  // Sphere of radius 4 at (3, -1, 2), points on a cap.
  std::vector<gp_Pnt> sp;
  std::vector<gp_Dir> sn;
  for (int i = 0; i < 8; i++)
    for (int j = 1; j <= 3; j++) {
      const double a = 2 * kPi * i / 8, b = 0.3 * j;
      const gp_Dir d(std::sin(b) * std::cos(a), std::sin(b) * std::sin(a), std::cos(b));
      sp.emplace_back(gp_Pnt(3, -1, 2).XYZ() + d.XYZ() * 4);
      sn.push_back(d);
    }
  sp.emplace_back(3, -1, 6);
  sn.emplace_back(0, 0, 1);
  const auto sphere = fitPrimitive(PrimitiveKind::Sphere, sp, sn);
  REQUIRE(sphere);
  CHECK_THAT(sphere->radius, WithinAbs(4, 1e-6));
  CHECK_THAT(sphere->origin.Distance(gp_Pnt(3, -1, 2)), WithinAbs(0, 1e-6));
}

TEST_CASE("mesh regions: segmentation, region fit, section", "[reverse]") {
  const TriMesh cube = triMesh(cubeSoup());
  const MeshTopology topo = meshTopology(cube);
  std::vector<int32_t> regions = segmentMesh(cube, topo, 20);
  CHECK(*std::max_element(regions.begin(), regions.end()) == 5);

  const TriMesh cyl = triMesh(cylinderSoup(5, 20, 64));
  const MeshTopology ct = meshTopology(cyl);
  regions = segmentMesh(cyl, ct, 20);
  CHECK(*std::max_element(regions.begin(), regions.end()) == 2);
  // Side picked: the 128 side triangles, radius 5 (the nodes lie on the cylinder), axis Z.
  const int32_t side = nearestTriangle(cyl, gp_Pnt(5, 0.1, 10));
  const auto fit = fitRegion(cyl, ct, side, PrimitiveKind::Cylinder, 15, 0);
  REQUIRE(fit);
  CHECK(fit->triangles.size() == 128);
  CHECK_THAT(fit->primitive.radius, WithinAbs(5, 1e-4));
  CHECK_THAT(std::abs(fit->primitive.axis.Z()), WithinAbs(1, 1e-9));
  // Top cap picked as a plane: its 64 triangles, normal +Z.
  const auto top = fitRegion(cyl, ct, nearestTriangle(cyl, gp_Pnt(1, 1, 20)), PrimitiveKind::Plane, 15, 0);
  REQUIRE(top);
  CHECK(top->triangles.size() == 64);
  CHECK_THAT(top->primitive.axis.Z(), WithinAbs(1, 1e-9));
  CHECK_THAT(top->primitive.origin.Z(), WithinAbs(20, 1e-9));

  // Section of the cube at mid-height: one closed square of perimeter 40.
  const std::vector<SectionCurve> sec = sectionMesh(cube, gp_Pnt(0, 0, 5), gp_Dir(0, 0, 1));
  REQUIRE(sec.size() == 1);
  CHECK(sec[0].closed);
  double perimeter = 0;
  for (size_t i = 0; i < sec[0].points.size(); i++) perimeter += sec[0].points[i].Distance(sec[0].points[(i + 1) % sec[0].points.size()]);
  CHECK_THAT(perimeter, WithinAbs(40, 1e-6));
}

TEST_CASE("analysis queries on a mesh part", "[reverse]") {
  Engine e;
  Json doc = document({importMesh(cylinderSoup(5, 20, 64)),
                       feature("b", "box", {{"width", 10.0}, {"depth", 10.0}, {"height", 18.0}, {"x", -5.0}, {"y", -5.0}, {"z", 0.0}, {"op", "add"}})});
  doc["docId"] = "rev";
  const RecomputeOutput r = e.recompute(doc);
  REQUIRE(std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; }));
  // The box is a new solid body: the mesh is not its target.
  REQUIRE(r.bodies.size() == 2);

  const Json regions = e.query("rev", {{"kind", "meshRegions"}});
  CHECK(regions.at("body") == "m");
  CHECK(regions.at("count") == 3);
  CHECK(regions.at("regions").size() == 256);

  const Json fit = e.query("rev", {{"kind", "meshFit"}, {"primitive", "cylinder"}, {"point", {5, 0.1, 10}}});
  CHECK(fit.at("primitive") == "cylinder");
  CHECK_THAT(fit.at("radius").get<double>(), WithinAbs(5, 1e-4));
  CHECK_THAT(fit.at("extent")[1].get<double>() - fit.at("extent")[0].get<double>(), WithinAbs(20, 1e-6));
  CHECK(fit.at("triangles").size() == 128);
  // No fit quality is returned (see the patent design constraints).
  CHECK_FALSE(fit.contains("rms"));
  CHECK_THROWS(e.query("rev", {{"kind", "meshFit"}, {"primitive", "torus"}, {"point", {5, 0.1, 10}}}));

  const Json sec = e.query("rev", {{"kind", "meshSection"}, {"origin", {0, 0, 10}}, {"normal", {0, 0, 1}}});
  REQUIRE(sec.at("curves").size() == 1);
  CHECK(sec.at("curves")[0].at("closed") == true);
  // A point on each vertical and each diagonal edge of the side.
  CHECK(sec.at("curves")[0].at("points").size() == 128 * 3);

  // Deviation to the box (height 18): the nodes of the mesh are on its two circles, the bottom one on the bottom face
  // of the box, the top one 2 mm above its top face.
  const Json dev = e.query("rev", {{"kind", "meshDeviation"}});
  CHECK(dev.at("values").size() == 256 * 3);
  CHECK_THAT(dev.at("max").get<double>(), WithinAbs(2, 1e-4));
  CHECK_THAT(dev.at("min").get<double>(), WithinAbs(0, 1e-6));
  // Signed: a box higher than the cylinder puts its top circle inside (negative).
  Json higher = doc;
  higher["features"][1]["values"]["height"] = 25.0;
  higher["features"][1]["params"]["height"] = "25";
  higher["docId"] = "rev2";
  REQUIRE(e.recompute(higher).statuses.size() == 2);
  const Json inside = e.query("rev2", {{"kind", "meshDeviation"}});
  CHECK_THAT(inside.at("min").get<double>(), WithinAbs(-5, 1e-4));

  // Recognition: refused on a mesh, and on a solid converted from a mesh.
  CHECK_THROWS_WITH(e.query("rev", {{"kind", "recognize"}, {"body", "m"}}), Catch::Matchers::ContainsSubstring("STEP"));
  Json conv = document({importMesh(cylinderSoup(5, 20, 32)), feature("s", "meshToSolid", {{"merge", "yes"}})});
  conv["features"][1]["body"] = "m";
  conv["docId"] = "conv";
  const RecomputeOutput c = e.recompute(conv);
  REQUIRE(std::all_of(c.statuses.begin(), c.statuses.end(), [](const FeatureStatus& s) { return s.ok; }));
  CHECK_THROWS_WITH(e.query("conv", {{"kind", "recognize"}, {"body", "m"}}), Catch::Matchers::ContainsSubstring("STEP"));
  CHECK_THROWS(e.query("rev", {{"kind", "unknown"}}));
}
