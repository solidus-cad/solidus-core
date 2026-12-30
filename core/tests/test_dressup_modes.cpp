// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Fillet with variable radius (start, end, table of intermediate radii), fillet between two sets of faces, chamfer
// with two distances or distance and angle. All on the top front edge of a block 100 × 60 × 40 (x 0..100, y = 0, z = 40).
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepCheck_Analyzer.hxx>

#include <cmath>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

constexpr double kPi = std::numbers::pi;
constexpr double kBlock = 100.0 * 60 * 40;

Json box() { return feature("bx", "box", {{"width", 100.0}, {"depth", 60.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}}); }
Json frontTopEdge() { return Json::array({{{"kind", "edge"}, {"p", {50, 0, 40}}, {"size", 100}}}); }
Json face(const char* name, const char* group) { return {{"kind", "face"}, {"name", name}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}, {"group", group}}; }

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

Json variableFillet(double r1, double r2, Json points = Json::array()) {
  Json f = feature("fl", "fillet", {{"radius", r1}, {"radius2", r2}, {"mode", "variable"}});
  f["refs"] = frontTopEdge();
  f["prepared"] = {{"tables", {{"points", std::move(points)}}}};
  return f;
}

/// Removed volume and x of its centroid.
std::pair<double, double> removed(const RecomputeOutput& r) {
  const double v = kBlock - r.mass->volume;
  const double x = (kBlock * 50 - r.mass->volume * r.mass->center[0]) / v;
  return {v, x};
}

}  // namespace

TEST_CASE("fillet: variable radius along the edge", "[dressup]") {
  Engine e;
  Json constant = feature("fl", "fillet", {{"radius", 2.0}});
  constant["refs"] = frontTopEdge();
  const RecomputeOutput c2 = e.recompute(document({box(), constant}));
  REQUIRE(errorOf(c2, "fl").empty());
  CHECK_THAT(kBlock - c2.mass->volume, WithinRel((1 - kPi / 4) * 4 * 100, 1e-4));

  // 2 at the start (end closest to the origin: x = 0), 6 at the end: more material removed toward x = 100.
  const RecomputeOutput up = e.recompute(document({box(), variableFillet(2, 6)}));
  REQUIRE(errorOf(up, "fl").empty());
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  const auto [vUp, xUp] = removed(up);
  CHECK(vUp > (1 - kPi / 4) * 4 * 100);
  CHECK(vUp < (1 - kPi / 4) * 36 * 100);
  CHECK(xUp > 55);
  const RecomputeOutput down = e.recompute(document({box(), variableFillet(6, 2)}));
  REQUIRE(errorOf(down, "fl").empty());
  const auto [vDown, xDown] = removed(down);
  CHECK_THAT(vDown, WithinRel(vUp, 1e-3));
  CHECK_THAT(xDown, WithinAbs(100 - xUp, 0.05));

  // Intermediate radius 8 at mid-length: more removed than 2 everywhere, centred.
  const RecomputeOutput bump = e.recompute(document({box(), variableFillet(2, 2, Json::array({Json::array({50, 8})}))}));
  REQUIRE(errorOf(bump, "fl").empty());
  const auto [vBump, xBump] = removed(bump);
  CHECK(vBump > (1 - kPi / 4) * 4 * 100 * 2);
  CHECK_THAT(xBump, WithinAbs(50, 0.05));

  CHECK(errorOf(e.recompute(document({box(), variableFillet(2, 2, Json::array({Json::array({120, 3})}))})), "fl") ==
        "Tableau des rayons : les positions doivent être comprises entre 0 et 100 %");
}

TEST_CASE("fillet: between two sets of faces", "[dressup]") {
  Engine e;
  Json f = feature("ff", "faceFillet", {{"radius", 3.0}});
  f["refs"] = Json::array({face("bx/top", "faces1"), face("bx/front", "faces2")});
  const RecomputeOutput r = e.recompute(document({box(), f}));
  REQUIRE(errorOf(r, "ff").empty());
  CHECK_THAT(kBlock - r.mass->volume, WithinRel((1 - kPi / 4) * 9 * 100, 1e-4));

  // Top and front on one side, both sides of the right face on the other: three edges.
  Json g = feature("ff", "faceFillet", {{"radius", 3.0}});
  g["refs"] = Json::array({face("bx/top", "faces1"), face("bx/front", "faces2"), face("bx/right", "faces2")});
  const RecomputeOutput r2 = e.recompute(document({box(), g}));
  REQUIRE(errorOf(r2, "ff").empty());
  CHECK(kBlock - r2.mass->volume > (1 - kPi / 4) * 9 * 150);

  Json apart = feature("ff", "faceFillet", {{"radius", 3.0}});
  apart["refs"] = Json::array({face("bx/top", "faces1"), face("bx/bottom", "faces2")});
  CHECK(errorOf(e.recompute(document({box(), apart})), "ff") == "Les deux jeux de faces ne se touchent pas : le congé de faces demande des faces voisines");
}

TEST_CASE("chamfer: two distances, distance and angle", "[dressup]") {
  Engine e;
  auto chamfer = [](std::initializer_list<std::pair<std::string, Param>> params) {
    Json c = feature("ch", "chamfer", params);
    c["refs"] = frontTopEdge();
    return c;
  };
  const RecomputeOutput dd = e.recompute(document({box(), chamfer({{"distance", 2.0}, {"distance2", 4.0}, {"mode", "twoDistances"}, {"flip", "no"}})}));
  REQUIRE(errorOf(dd, "ch").empty());
  CHECK_THAT(kBlock - dd.mass->volume, WithinRel(2 * 4 / 2.0 * 100, 1e-6));
  const RecomputeOutput ddFlip = e.recompute(document({box(), chamfer({{"distance", 2.0}, {"distance2", 4.0}, {"mode", "twoDistances"}, {"flip", "yes"}})}));
  REQUIRE(errorOf(ddFlip, "ch").empty());
  CHECK_THAT(kBlock - ddFlip.mass->volume, WithinRel(2 * 4 / 2.0 * 100, 1e-6));
  // The flip swaps the sides: the centroid moves.
  CHECK(std::abs(dd.mass->center[1] - ddFlip.mass->center[1]) + std::abs(dd.mass->center[2] - ddFlip.mass->center[2]) > 1e-4);

  // 2 mm on the reference face at 60° from it: the other leg is 2 tan 60°.
  const RecomputeOutput da = e.recompute(document({box(), chamfer({{"distance", 2.0}, {"angle", 60.0}, {"mode", "distanceAngle"}, {"flip", "no"}})}));
  REQUIRE(errorOf(da, "ch").empty());
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(kBlock - da.mass->volume, WithinRel(2 * 2 * std::tan(kPi / 3) / 2 * 100, 1e-6));
  const RecomputeOutput d45 = e.recompute(document({box(), chamfer({{"distance", 2.0}, {"angle", 45.0}, {"mode", "distanceAngle"}, {"flip", "no"}})}));
  CHECK_THAT(kBlock - d45.mass->volume, WithinRel(2 * 2 / 2.0 * 100, 1e-6));
  CHECK(errorOf(e.recompute(document({box(), chamfer({{"distance", 2.0}, {"angle", 95.0}, {"mode", "distanceAngle"}, {"flip", "no"}})})), "ch") ==
        "L'angle du chanfrein doit être compris entre 0 et 90°");
}

TEST_CASE("chamfer over the whole depth of the neighbouring face: done (face kept as a sliver), or an explicit message", "[dressup]") {
  Engine e;
  // Front top edge of the 100 × 60 × 40 block, 40 on the front face (its whole height) and 10 on the top: the front face
  // disappears; the removed prism is ½ × 40 × 10 × 100.
  Json full = feature("ch", "chamfer", {{"distance", 10.0}, {"distance2", 40.0}, {"mode", "twoDistances"}, {"flip", "no"}});
  full["refs"] = frontTopEdge();
  Json fullFlip = full;
  fullFlip["params"]["flip"] = "yes";
  for (const Json& f : {full, fullFlip}) {
    const RecomputeOutput r = e.recompute(document({box(), f}));
    const std::string err = errorOf(r, "ch");
    if (err.empty()) {
      CHECK_THAT(kBlock - r.mass->volume, WithinRel(0.5 * 40 * 10 * 100, 1e-3));
    } else {
      CHECK(err.rfind("Le chanfrein a échoué : la distance", 0) == 0);
    }
  }
  // Equal distances of 40 on the front top edge: the whole front face; one of the two outcomes as well.
  Json equal = feature("ch", "chamfer", {{"distance", 40.0}});
  equal["refs"] = frontTopEdge();
  const RecomputeOutput r = e.recompute(document({box(), equal}));
  const std::string err = errorOf(r, "ch");
  if (err.empty()) CHECK_THAT(kBlock - r.mass->volume, WithinRel(0.5 * 40 * 40 * 100, 1e-3));
  else CHECK(err.rfind("Le chanfrein a échoué : la distance", 0) == 0);
}
