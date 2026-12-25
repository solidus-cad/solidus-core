// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Rib: gusset of an L bracket (parallel to the sketch plane, both sides then one side), rib across a pocket (normal to
// the sketch plane), line far from the body.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepCheck_Analyzer.hxx>
#include <TopExp_Explorer.hxx>

#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

/// Sketch with one open line from (x0, y0) to (x1, y1) in the plane `frame`.
Json lineSketch(double x0, double y0, double x1, double y1, Json frame) {
  Json f = feature("sk", "sketch", {});
  f["sketch"] = {{"frame", std::move(frame)},
                 {"points", {{"a", {x0, y0}}, {"b", {x1, y1}}}},
                 {"curves", {{"l1", {{"type", "line"}, {"p1", "a"}, {"p2", "b"}}}}},
                 {"regions", Json::array()},
                 {"chains", Json::array({Json::array({{{"id", "l1"}, {"reversed", false}}})})}};
  return f;
}

Json rib(const char* direction, const char* sides = "both", const char* flip = "no", double t = 4) {
  return feature("rb", "rib", {{"sketch", "sk"}, {"thickness", t}, {"direction", direction}, {"sides", sides}, {"flip", flip}, {"reverse", "no"}});
}

Json box(std::string id, double w, double d, double h, double x, double y, double z, const char* op = "add") {
  return feature(std::move(id), "box", {{"width", w}, {"depth", d}, {"height", h}, {"x", x}, {"y", y}, {"z", z}, {"op", op}});
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

int solids(const TopoDS_Shape& s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SOLID); ex.More(); ex.Next()) n++;
  return n;
}

// XZ plane through y = 20 (sketch x → X, y → Z).
Json xzMid() { return {{"origin", {0, 20, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 0, 1}}, {"normal", {0, -1, 0}}}; }

}  // namespace

TEST_CASE("rib: gusset of an L bracket, parallel to the sketch plane", "[rib]") {
  Engine e;
  // Base 100 × 40 × 10 and wall 10 × 40 × 100: the line from (10, 60) to (60, 10) closes a triangle 50 × 50.
  const Json base = box("b", 100, 40, 10, 0, 0, 0);
  const Json wall = box("w", 10, 40, 100, 0, 0, 0);
  const RecomputeOutput bracket = e.recompute(document({base, wall}));
  REQUIRE(bracket.mass);
  const double v0 = bracket.mass->volume;

  const RecomputeOutput r = e.recompute(document({base, wall, lineSketch(10, 60, 60, 10, xzMid()), rib("parallel")}));
  REQUIRE(errorOf(r, "rb").empty());
  CHECK_THAT(r.mass->volume - v0, WithinRel(50 * 50 / 2.0 * 4, 1e-6));
  CHECK_THAT(r.mass->center[1], WithinAbs(20, 1e-6));
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(solids(*e.partShape("")) == 1);

  // A line short of the walls is extended up to them: same triangle.
  const RecomputeOutput shortLine = e.recompute(document({base, wall, lineSketch(20, 50, 50, 20, xzMid()), rib("parallel")}));
  REQUIRE(errorOf(shortLine, "rb").empty());
  CHECK_THAT(shortLine.mass->volume - v0, WithinRel(50 * 50 / 2.0 * 4, 1e-6));

  // One side: same volume, entirely on one side of the plane y = 20 (flip: the other side).
  const RecomputeOutput one = e.recompute(document({base, wall, lineSketch(10, 60, 60, 10, xzMid()), rib("parallel", "one")}));
  REQUIRE(errorOf(one, "rb").empty());
  CHECK_THAT(one.mass->volume - v0, WithinRel(50 * 50 / 2.0 * 4, 1e-6));
  const double yOne = one.mass->center[1];
  const RecomputeOutput flipped = e.recompute(document({base, wall, lineSketch(10, 60, 60, 10, xzMid()), rib("parallel", "one", "yes")}));
  REQUIRE(errorOf(flipped, "rb").empty());
  CHECK_THAT(flipped.mass->volume - v0, WithinRel(50 * 50 / 2.0 * 4, 1e-6));
  CHECK((yOne - 20) * (flipped.mass->center[1] - 20) < 0);
}

TEST_CASE("rib: across a pocket, normal to the sketch plane", "[rib]") {
  Engine e;
  // Block 100 × 60 × 30, pocket 80 × 40 × 20 from z = 10: line y = 30, x 30..70 on the top plane z = 30.
  const Json block = box("b", 100, 60, 30, 0, 0, 0);
  const Json pocket = box("p", 80, 40, 20, 10, 10, 10, "cut");
  const Json top = {{"origin", {0, 0, 30}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}};
  const RecomputeOutput body = e.recompute(document({block, pocket}));
  REQUIRE(body.mass);
  const RecomputeOutput r = e.recompute(document({block, pocket, lineSketch(30, 30, 70, 30, top), rib("normal")}));
  REQUIRE(errorOf(r, "rb").empty());
  // Extended to the pocket walls (x 10..90) and down to its floor (z 10..30).
  CHECK_THAT(r.mass->volume - body.mass->volume, WithinRel(80 * 20 * 4, 1e-6));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(solids(*e.partShape("")) == 1);
}

TEST_CASE("rib: errors", "[rib]") {
  Engine e;
  const Json base = box("b", 100, 40, 10, 0, 0, 0);
  CHECK(errorOf(e.recompute(document({base, lineSketch(200, 200, 260, 260, xzMid()), rib("parallel")})), "rb") ==
        "La nervure ne rencontre pas le corps : rapprochez la ligne du corps ou changez de direction");
  CHECK(errorOf(e.recompute(document({lineSketch(10, 60, 60, 10, xzMid()), rib("parallel")})), "rb") ==
        "La nervure s'appuie sur un corps solide : créez-le d'abord");
}
