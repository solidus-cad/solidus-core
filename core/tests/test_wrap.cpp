// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Wrap: sketch regions rolled onto a cylinder (lengths across the axis kept as arc lengths), embossed or engraved,
// outside a shaft and inside a bore; sketch plane checks.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <Bnd_Box.hxx>

#include <algorithm>
#include <cmath>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::ContainsSubstring;
using Catch::Matchers::WithinRel;

namespace {

Json line(const char* p1, const char* p2) { return {{"type", "line"}, {"p1", p1}, {"p2", p2}}; }

/// Rectangle [x0, x1] × [y0, y1] (region l1..l4) in the plane (origin, xDir, yDir, normal).
Json rectSketch(std::string id, double x0, double y0, double x1, double y1, Json frame) {
  Json chain = Json::array();
  for (const char* c : {"l1", "l2", "l3", "l4"}) chain.push_back({{"id", c}, {"reversed", false}});
  Json f = feature(std::move(id), "sketch", {});
  f["sketch"] = {{"frame", std::move(frame)},
                 {"points", {{"a", {x0, y0}}, {"b", {x1, y0}}, {"c", {x1, y1}}, {"d", {x0, y1}}}},
                 {"curves", {{"l1", line("a", "b")}, {"l2", line("b", "c")}, {"l3", line("c", "d")}, {"l4", line("d", "a")}}},
                 {"regions", Json::array({{{"outer", {{"reverse", false}, {"curves", chain}}}, {"holes", Json::array()}}})},
                 {"chains", Json::array()}};
  return f;
}

/// XZ plane: x → X, y → Z, normal −Y.
Json xzFrame() { return {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 0, 1}}, {"normal", {0, -1, 0}}}; }
Json xyFrame() { return {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}; }

Json shaft() { return feature("cy", "cylinder", {{"radius", 20.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "add"}}); }

Json wrap(const std::string& face, const char* mode, double depth) {
  Json f = feature("wr", "wrap", {{"sketch", "sk"}, {"mode", mode}, {"depth", depth}});
  f["refs"] = Json::array({{{"kind", "face"}, {"name", face}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}, {"group", "face"}}});
  return f;
}

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.error;
  return "?";
}

constexpr double kShaft = 3.14159265358979 * 400 * 40;

}  // namespace

TEST_CASE("wrap: rectangle embossed on a shaft, facing the sketch", "[wrap]") {
  Engine e;
  // 10 wide across the axis: 0.5 rad on R20; 10 high; 1 mm proud: 0.5 × (21² − 20²) / 2 × 10.
  const RecomputeOutput r = e.recompute(document({shaft(), rectSketch("sk", -5, 15, 5, 25, xzFrame()), wrap("cy/lateral", "emboss", 1)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume - kShaft, WithinRel(0.5 * (441 - 400) / 2 * 10, 0.01));
  // On the side facing the sketch (its normal is −Y): the shaft grows to y = −21 there only.
  Bnd_Box box;
  BRepBndLib::AddOptimal(*e.partShape(""), box, false, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  CHECK(y0 < -20.9);
  CHECK(y1 < 20.01);
  CHECK(std::any_of(r.faceNames.begin(), r.faceNames.end(), [](const std::string& n) { return n.rfind("wr/wrap(", 0) == 0; }));
}

TEST_CASE("wrap: rectangle engraved in a shaft", "[wrap]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(), rectSketch("sk", -5, 15, 5, 25, xzFrame()), wrap("cy/lateral", "engrave", 1)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(kShaft - r.mass->volume, WithinRel(0.5 * (400 - 361) / 2 * 10, 0.01));
}

TEST_CASE("wrap: engraved inside a bore", "[wrap]") {
  Engine e;
  const Json bore = feature("bo", "cylinder", {{"radius", 15.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "cut"}});
  const RecomputeOutput r0 = e.recompute(document({shaft(), bore}));
  REQUIRE(allOk(r0));
  const RecomputeOutput r = e.recompute(document({shaft(), bore, rectSketch("sk", -5, 15, 5, 25, xzFrame()), wrap("bo/lateral", "engrave", 1)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  // Into the wall, from R15 out to R16: 10 / 15 rad.
  CHECK_THAT(r0.mass->volume - r.mass->volume, WithinRel(10.0 / 15 * (256 - 225) / 2 * 10, 0.01));
}

TEST_CASE("wrap: the sketch plane must be parallel to the axis", "[wrap]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(), rectSketch("sk", -5, -5, 5, 5, xyFrame()), wrap("cy/lateral", "emboss", 1)}));
  CHECK_THAT(errorOf(r, "wr"), ContainsSubstring("parallèle"));
  const RecomputeOutput r2 = e.recompute(document({shaft(), rectSketch("sk", -5, 15, 5, 25, xzFrame()), wrap("cy/top", "emboss", 1)}));
  CHECK_THAT(errorOf(r2, "wr"), ContainsSubstring("cylindrique"));
}

namespace {

/// Cone frustum R20 (z = 0) to R10 (z = 40) about Z: half profile of the XZ plane revolved about its vertical axis.
Json frustumSketch() {
  Json chain = Json::array();
  for (const char* c : {"l1", "l2", "l3", "l4"}) chain.push_back({{"id", c}, {"reversed", false}});
  Json f = feature("ks", "sketch", {});
  f["sketch"] = {{"frame", xzFrame()},
                 {"points", {{"a", {0, 0}}, {"b", {20, 0}}, {"c", {10, 40}}, {"d", {0, 40}}}},
                 {"curves", {{"l1", line("a", "b")}, {"l2", line("b", "c")}, {"l3", line("c", "d")}, {"l4", line("d", "a")}}},
                 {"regions", Json::array({{{"outer", {{"reverse", false}, {"curves", chain}}}, {"holes", Json::array()}}})},
                 {"chains", Json::array()}};
  return f;
}

Json frustum() { return feature("kr", "revolve", {{"sketch", "ks"}, {"axis", "axis:V"}, {"angle", 360.0}, {"op", "add"}}); }

/// Wrap on the face found by a point (the conical face of the frustum, side facing −Y).
Json wrapOnCone(const char* mode, double depth) {
  Json f = feature("wr", "wrap", {{"sketch", "sk"}, {"mode", mode}, {"depth", depth}});
  const double area = 3.14159265358979 * 30 * std::sqrt(100.0 + 1600.0);
  f["refs"] = Json::array({{{"kind", "face"}, {"p", {0, -15, 20}}, {"size", area}, {"group", "face"}}});
  return f;
}

}  // namespace

TEST_CASE("wrap: rectangle embossed and engraved on a cone, area kept by the development", "[wrap]") {
  Engine e;
  const RecomputeOutput r0 = e.recompute(document({frustumSketch(), frustum()}));
  REQUIRE(allOk(r0));
  for (const char* mode : {"emboss", "engrave"}) {
    INFO(mode);
    const RecomputeOutput r = e.recompute(document({frustumSketch(), frustum(), rectSketch("sk", -5, 15, 5, 25, xzFrame()), wrapOnCone(mode, 1)}));
    REQUIRE(allOk(r));
    CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
    // 10 × 10 laid on the cone (isometry), 1 mm thick: about 100 mm³ (curvature of R ≈ 15 changes it by a few %).
    CHECK_THAT(std::abs(r.mass->volume - r0.mass->volume), WithinRel(100.0, 0.06));
    // Only on the side facing the sketch (−Y).
    Bnd_Box box;
    BRepBndLib::AddOptimal(*e.partShape(""), box, false, false);
    double x0, y0, z0, x1, y1, z1;
    box.Get(x0, y0, z0, x1, y1, z1);
    CHECK(y1 < 20.01);
  }
}
