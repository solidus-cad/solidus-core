// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Thread: cosmetic (body unchanged), modeled outside (shaft) and inside (tapped bore), partial length, size checks.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepCheck_Analyzer.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::ContainsSubstring;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

constexpr double kPi = std::numbers::pi;

Json shaft(double radius = 4, double height = 20) {
  return feature("cy", "cylinder", {{"radius", radius}, {"height", height}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "add"}});
}

Json thread(const std::string& face, const char* mode, double major, double pitch, double length = 0) {
  Json f = feature("th", "thread", {{"mode", mode}, {"reverse", "no"}, {"lengthMode", length > 0 ? "length" : "full"}, {"length", length > 0 ? length : 1.0}});
  f["refs"] = Json::array({{{"kind", "face"}, {"name", face}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}, {"group", "face"}}});
  f["prepared"] = {{"major", major}, {"pitch", pitch}};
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

/// Volume of an external ISO groove over the height h (Pappus for a profile in an axial plane: A·2π·r̄ per pitch),
/// part inside the shaft of radius R only.
double externalGroove(double R, double p, double h) {
  const double depth = 0.61343 * p;
  const double t = std::tan(kPi / 6);
  const double wIn = p / 8, wR = wIn + 2 * depth * t;
  const double area = (wIn + wR) / 2 * depth;
  // Centroid radius of the trapezoid (bottom wIn at R - depth, top wR at R).
  const double rc = R - depth + depth * (wIn + 2 * wR) / (3 * (wIn + wR));
  return area * 2 * kPi * rc * h / p;
}

}  // namespace

TEST_CASE("thread: cosmetic keeps the body", "[thread]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(), thread("cy/lateral", "cosmetic", 8, 1.25)}));
  REQUIRE(allOk(r));
  CHECK_THAT(r.mass->volume, WithinRel(kPi * 16 * 20, 1e-6));
  CHECK(std::find(r.faceNames.begin(), r.faceNames.end(), "cy/lateral") != r.faceNames.end());
}

TEST_CASE("thread: modeled M8 on a shaft, full length", "[thread]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(), thread("cy/lateral", "modeled", 8, 1.25)}));
  REQUIRE(allOk(r));
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(kPi * 16 * 20 - externalGroove(4, 1.25, 20), 0.02));
  CHECK(std::any_of(r.faceNames.begin(), r.faceNames.end(), [](const std::string& n) { return n.rfind("th/thread", 0) == 0; }));
}

TEST_CASE("thread: modeled over a length, from the open end", "[thread]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(), thread("cy/lateral", "modeled", 8, 1.25, 10)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(kPi * 16 * 20 - externalGroove(4, 1.25, 10), 0.03));
}

TEST_CASE("thread: modeled M8 inside a tap drill bore", "[thread]") {
  Engine e;
  const Json bore = feature("f1", "cylinder", {{"radius", 3.4}, {"height", 40.0}, {"x", 50.0}, {"y", 30.0}, {"z", 0.0}, {"axis", "z"}, {"op", "cut"}});
  const RecomputeOutput r0 = e.recompute(document({block(), bore}));
  REQUIRE(allOk(r0));
  const double before = r0.mass->volume;
  Engine e2;
  const RecomputeOutput r = e2.recompute(document({block(), bore, thread("f1/lateral", "modeled", 8, 1.25)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e2.partShape("")).IsValid());
  // The groove removes some material around the bore (between Ø6.8 and Ø8): less than the ring Ø6.8–Ø8.
  const double removed = before - r.mass->volume;
  CHECK(removed > 0.2 * kPi * (16 - 3.4 * 3.4) * 40);
  CHECK(removed < kPi * (16 - 3.4 * 3.4) * 40);
}

TEST_CASE("thread: face diameter checked against the size", "[thread]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({shaft(10), thread("cy/lateral", "modeled", 8, 1.25)}));
  CHECK_THAT(errorOf(r, "th"), ContainsSubstring("diamètre"));
  const RecomputeOutput r2 = e.recompute(document({shaft(), thread("cy/top", "cosmetic", 8, 1.25)}));
  CHECK_THAT(errorOf(r2, "th"), ContainsSubstring("cylindrique"));
}
