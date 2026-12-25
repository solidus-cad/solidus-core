// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Direct editing: delete faces (hole filled), move a hole or a boss, offset faces; names kept.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepCheck_Analyzer.hxx>
#include <BRepClass3d_SolidClassifier.hxx>

#include <algorithm>
#include <cmath>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::ContainsSubstring;
using Catch::Matchers::WithinRel;

namespace {

constexpr double kPi = 3.14159265358979;

Json faces(Json f, std::initializer_list<const char*> names) {
  f["refs"] = Json::array();
  for (const char* n : names) f["refs"].push_back({{"kind", "face"}, {"name", n}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}, {"group", "faces"}});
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

bool inside(const Engine& e, double x, double y, double z) {
  BRepClass3d_SolidClassifier c(*e.partShape(""), gp_Pnt(x, y, z), 1e-6);
  return c.State() == TopAbs_IN;
}

bool named(const RecomputeOutput& r, const char* n) { return std::find(r.faceNames.begin(), r.faceNames.end(), n) != r.faceNames.end(); }

}  // namespace

TEST_CASE("direct edit: delete the wall of a hole fills it", "[directedit]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({block(), hole(), faces(feature("de", "deleteFace", {}), {"f1/lateral"})}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(100.0 * 60 * 40, 1e-6));
  CHECK(named(r, "f0/top"));
  CHECK(!named(r, "f1/lateral"));
}

TEST_CASE("direct edit: move a hole along X, its wall keeps its name", "[directedit]") {
  Engine e;
  const Json mv = faces(feature("mv", "moveHole", {{"dx", 20.0}, {"dy", 0.0}, {"dz", 0.0}}), {"f1/lateral"});
  const RecomputeOutput r = e.recompute(document({block(), hole(), mv}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(100.0 * 60 * 40 - kPi * 225 * 40, 1e-6));
  CHECK(inside(e, 50 - 12, 30, 20));   // former place: material
  CHECK(!inside(e, 70, 30, 20));       // new place: air
  CHECK(inside(e, 70 + 16, 30, 20));
  CHECK(named(r, "f1/lateral"));
}

TEST_CASE("direct edit: move a boss", "[directedit]") {
  Engine e;
  const Json boss = feature("bs", "cylinder", {{"radius", 5.0}, {"height", 10.0}, {"x", 20.0}, {"y", 30.0}, {"z", 40.0}, {"axis", "z"}, {"op", "add"}});
  const Json mv = faces(feature("mv", "moveHole", {{"dx", 0.0}, {"dy", 10.0}, {"dz", 0.0}}), {"bs/lateral", "bs/top"});
  const RecomputeOutput r = e.recompute(document({block(), boss, mv}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(100.0 * 60 * 40 + kPi * 25 * 10, 1e-6));
  CHECK(inside(e, 20, 40, 45));
  CHECK(!inside(e, 20, 26, 45));
}

TEST_CASE("direct edit: offset a face, out and in", "[directedit]") {
  Engine e;
  const RecomputeOutput up = e.recompute(document({block(), faces(feature("of", "offsetFace", {{"distance", 5.0}}), {"f0/top"})}));
  REQUIRE(allOk(up));
  CHECK_THAT(up.mass->volume, WithinRel(100.0 * 60 * 45, 1e-6));
  CHECK(named(up, "f0/top"));
  const RecomputeOutput down = e.recompute(document({block(), hole(), faces(feature("of", "offsetFace", {{"distance", -5.0}}), {"f0/top"})}));
  REQUIRE(allOk(down));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(down.mass->volume, WithinRel((100.0 * 60 - kPi * 225) * 35, 1e-6));
}

TEST_CASE("direct edit: errors", "[directedit]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({block(), hole(), faces(feature("mv", "moveHole", {{"dx", 0.0}, {"dy", 0.0}, {"dz", 0.0}}), {"f1/lateral"})}));
  CHECK_THAT(errorOf(r, "mv"), ContainsSubstring("nul"));
  const RecomputeOutput r2 = e.recompute(document({block(), feature("de", "deleteFace", {})}));
  CHECK_THAT(errorOf(r2, "de"), ContainsSubstring("Choisissez"));
}
