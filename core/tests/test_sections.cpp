// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Exact planar sections (query "planarSections", analysis/sections.cpp): loops on the exact curves within the chord
// tolerance, flats of an oblong at their exact length, two loops for a body with a hole, budget errors.
#include "analysis/projection.hpp"
#include "analysis/sections.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepPrimAPI_MakeBox.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string>
#include <vector>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {

using Loop = std::vector<std::array<double, 2>>;

/// Levels of the compact result: per level its loops.
std::vector<std::vector<Loop>> decode(const std::vector<double>& data, size_t levels) {
  std::vector<std::vector<Loop>> out;
  size_t i = 0;
  for (size_t l = 0; l < levels; l++) {
    REQUIRE(i < data.size());
    const int n = int(data[i++]);
    std::vector<Loop> loops;
    for (int k = 0; k < n; k++) {
      const int m = int(data[i++]);
      Loop loop;
      for (int j = 0; j < m; j++, i += 2) loop.push_back({data[i], data[i + 1]});
      loops.push_back(std::move(loop));
    }
    out.push_back(std::move(loops));
  }
  CHECK(i == data.size());
  return out;
}

Json oblongSketch(double length, double r) {
  const double h = length / 2;
  Json sk = feature("sk", "sketch", {});
  Json chain = Json::array({{{"id", "lb"}, {"reversed", false}}, {{"id", "ar"}, {"reversed", false}}, {{"id", "lt"}, {"reversed", false}}, {{"id", "al"}, {"reversed", false}}});
  sk["sketch"] = {{"frame", {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}},
                  {"points", {{"cr", {h, 0}}, {"cl", {-h, 0}}, {"a", {-h, -r}}, {"b", {h, -r}}, {"c", {h, r}}, {"d", {-h, r}}}},
                  {"curves",
                   {{"lb", {{"type", "line"}, {"p1", "a"}, {"p2", "b"}}},
                    {"ar", {{"type", "arc"}, {"c", "cr"}, {"start", "b"}, {"end", "c"}}},
                    {"lt", {{"type", "line"}, {"p1", "c"}, {"p2", "d"}}},
                    {"al", {{"type", "arc"}, {"c", "cl"}, {"start", "d"}, {"end", "a"}}}}},
                  {"regions", Json::array({{{"outer", {{"reverse", false}, {"curves", chain}}}, {"holes", Json::array()}}})},
                  {"chains", Json::array()}};
  return sk;
}

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

Json request(std::vector<double> levels, double deflection) {
  return {{"kind", "planarSections"}, {"origin", {0, 0, 0}}, {"axis", {0, 0, 1}}, {"xDir", {1, 0, 0}}, {"levels", levels}, {"deflection", deflection}};
}

}  // namespace

TEST_CASE("planar sections: cylinder → circle within the chord tolerance", "[sections]") {
  Engine e;
  Json doc = document({feature("c", "cylinder", {{"radius", 20.0}, {"height", 30.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "add"}})});
  doc["docId"] = "cyl";
  REQUIRE(allOk(e.recompute(doc)));
  const double tol = 1e-3;
  const Json r = e.query("cyl", request({5, 15, 29.5, 40}, tol));
  CHECK(r.at("open") == 0);
  const auto levels = decode(r.at("data").get<std::vector<double>>(), 4);
  for (int l = 0; l < 3; l++) {
    REQUIRE(levels[l].size() == 1);
    const Loop& loop = levels[l][0];
    // Chords of a circle of radius R at deflection d: about π / acos(1 − d / R) points.
    CHECK(loop.size() > 100);
    double lo = 1e9, hi = 0;
    for (size_t i = 0; i < loop.size(); i++) {
      const auto& p = loop[i];
      const auto& q = loop[(i + 1) % loop.size()];
      lo = std::min(lo, std::hypot(p[0], p[1]));
      hi = std::max(hi, std::hypot(p[0], p[1]));
      // Middle of the chord: inside the circle by at most the deflection.
      const double mid = std::hypot((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
      CHECK(20 - mid <= tol + 1e-7);
    }
    CHECK_THAT(lo, WithinAbs(20, 1e-6));
    CHECK_THAT(hi, WithinAbs(20, 1e-6));
  }
  CHECK(levels[3].empty());  // above the part
}

TEST_CASE("planar sections: oblong extruded → flats at their exact length", "[sections]") {
  Engine e;
  const double L = 40, R = 12;
  Json doc = document({oblongSketch(L, R), feature("ex", "extrude", {{"sketch", "sk"}, {"mode", "blind"}, {"depth", 25.0}, {"reverse", "no"}, {"op", "add"}})});
  doc["docId"] = "obl";
  REQUIRE(allOk(e.recompute(doc)));
  const Json r = e.query("obl", request({12.5}, 5e-4));
  const auto levels = decode(r.at("data").get<std::vector<double>>(), 1);
  REQUIRE(levels[0].size() == 1);
  const Loop& loop = levels[0][0];
  // Every point on the exact oblong: distance to its axis segment = R.
  for (const auto& p : loop) {
    const double cx = std::clamp(p[0], -L / 2, L / 2);
    CHECK_THAT(std::hypot(p[0] - cx, p[1]), WithinAbs(R, 1e-6));
  }
  // The flats: one chord each, from x = −L/2 to L/2 at y = ±R.
  int flats = 0;
  for (size_t i = 0; i < loop.size(); i++) {
    const auto& p = loop[i];
    const auto& q = loop[(i + 1) % loop.size()];
    if (std::abs(p[1] - q[1]) < 1e-9 && std::abs(std::abs(p[1]) - R) < 1e-6) {
      flats++;
      CHECK_THAT(std::abs(q[0] - p[0]), WithinAbs(L, 1e-6));
    }
  }
  CHECK(flats == 2);
}

TEST_CASE("planar sections: body with a hole → two loops, frame and budget", "[sections]") {
  Engine e;
  Json doc = document({block(), hole()});
  doc["docId"] = "blk";
  REQUIRE(allOk(e.recompute(doc)));
  const Json r = e.query("blk", request({20}, 1e-3));
  const auto levels = decode(r.at("data").get<std::vector<double>>(), 1);
  REQUIRE(levels[0].size() == 2);
  std::vector<size_t> sizes{levels[0][0].size(), levels[0][1].size()};
  std::sort(sizes.begin(), sizes.end());
  CHECK(sizes[0] == 4);  // the rectangle
  CHECK(sizes[1] > 50);  // the hole Ø30
  // Axis along X from (0, 30, 20), xDir = Y: the section at x = 50 crosses the hole, plane coordinates (y − 30, z − 20)
  // seen along X; the rectangle 60 × 40 minus the hole: two loops beside it.
  const Json rx = e.query("blk", {{"kind", "planarSections"}, {"origin", {0, 30, 20}}, {"axis", {1, 0, 0}}, {"xDir", {0, 1, 0}}, {"levels", {50}}, {"deflection", 1e-3}});
  const auto lx = decode(rx.at("data").get<std::vector<double>>(), 1);
  REQUIRE(lx[0].size() == 2);
  for (const Loop& loop : lx[0])
    for (const auto& p : loop) {
      CHECK(std::abs(p[0]) <= 30 + 1e-6);
      CHECK(std::abs(p[1]) <= 20 + 1e-6);
      CHECK(std::abs(p[0]) >= 15 - 1e-6);
    }
  std::vector<double> many(MAX_SECTION_LEVELS + 1, 1.0);
  CHECK_THROWS_AS(planarSections(*e.partShape("blk"), gp_Ax3(), many), SectionsBudgetError);
  CHECK_THROWS_WITH(e.query("blk", request(many, 1e-3)), Catch::Matchers::StartsWith("planarSections: too many levels"));
}

TEST_CASE("planar sections: time of 500 levels (hidden, run by hand)", "[.sections-perf]") {
  Engine e;
  Json doc = document({block(), hole(), fillet(3)});
  doc["docId"] = "perf";
  REQUIRE(allOk(e.recompute(doc)));
  std::vector<double> levels;
  for (int i = 0; i < 500; i++) levels.push_back(0.04 + i * 0.079);
  const Json r = e.query("perf", request(levels, 5e-4));
  WARN("500 levels: " << r.at("ms").get<double>() << " ms, " << r.at("data").size() << " values");
}

TEST_CASE("drawing projection: bounds of the box seen from the front, top and right (bug report 18)", "[projection]") {
  const TopoDS_Shape box = BRepPrimAPI_MakeBox(gp_Pnt(10, 20, 30), gp_Pnt(110, 80, 70)).Shape();
  // Front: x → X, y → Z.
  const ProjectedView front = projectShape(box, "front");
  REQUIRE(!front.visible.empty());
  CHECK_THAT(front.bounds[0], WithinAbs(10, 1e-6));
  CHECK_THAT(front.bounds[1], WithinAbs(30, 1e-6));
  CHECK_THAT(front.bounds[2], WithinAbs(110, 1e-6));
  CHECK_THAT(front.bounds[3], WithinAbs(70, 1e-6));
  // Top: x → X, y → Y; right: x → Y, y → Z.
  const ProjectedView top = projectShape(box, "top");
  CHECK_THAT(top.bounds[1], WithinAbs(20, 1e-6));
  CHECK_THAT(top.bounds[3], WithinAbs(80, 1e-6));
  const ProjectedView right = projectShape(box, "right");
  CHECK_THAT(right.bounds[0], WithinAbs(20, 1e-6));
  CHECK_THAT(right.bounds[2], WithinAbs(80, 1e-6));
  // No edge of the box dropped by the clipping: 4 outline edges (visible) + 4 behind (hidden) in the axis views, the 12
  // edges in the iso view.
  for (const char* k : {"front", "back", "top", "bottom", "right", "left"}) {
    const ProjectedView v = projectShape(box, k);
    INFO(k);
    CHECK(v.visible.size() + v.hidden.size() == 8 * 4);
  }
  const ProjectedView iso = projectShape(box, "iso");
  CHECK(iso.visible.size() + iso.hidden.size() == 12 * 4);
}
