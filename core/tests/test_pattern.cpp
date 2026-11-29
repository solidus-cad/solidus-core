// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Driven patterns: copies on the points of a sketch, copies along a curve.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {

constexpr double kPi = std::numbers::pi;

/// Sketch in the plane z = `z` (parallel to XY), with optional isolated points.
Json sketchAt(std::string id, double z, Json points, Json curves, Json chains, Json isolated = Json::array()) {
  Json f = feature(std::move(id), "sketch", {});
  f["sketch"] = {{"frame", {{"origin", {0, 0, z}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}},
                 {"points", std::move(points)},
                 {"curves", std::move(curves)},
                 {"regions", Json::array()},
                 {"chains", std::move(chains)},
                 {"isolated", std::move(isolated)}};
  return f;
}

Json line(const char* p1, const char* p2) { return {{"type", "line"}, {"p1", p1}, {"p2", p2}}; }
Json chain(std::initializer_list<const char*> ids) {
  Json c = Json::array();
  for (const char* id : ids) c.push_back({{"id", id}, {"reversed", false}});
  return c;
}

/// Points-only sketch on the top face (z = 40).
Json pointSketch(Json isolated) { return sketchAt("pts", 40, Json::object(), Json::object(), Json::array(), std::move(isolated)); }
Json pt(const char* id, double x, double y) { return {{"id", id}, {"p", {x, y}}}; }

/// Plate 200 × 60 × 40 and a Ø8 through hole at (20, 30).
Json plate() {
  return feature("f0", "box", {{"width", 200.0}, {"depth", 60.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}});
}
Json smallHole() {
  return feature("h", "cylinder", {{"radius", 4.0}, {"height", 40.0}, {"x", 20.0}, {"y", 30.0}, {"z", 0.0}, {"axis", "z"}, {"op", "cut"}});
}
constexpr double kPlate = 200.0 * 60 * 40;
constexpr double kHole = kPi * 16 * 40;

Json sketchPattern(std::string reference) {
  return feature("p", "sketchPattern", {{"feature", "h"}, {"sketch", "pts"}, {"reference", std::move(reference)}});
}

/// Straight path along X at y = 30, from x = 20 to x = 180 (length 160).
Json straightPath() {
  return sketchAt("path", 0, {{"a", {20, 30}}, {"b", {180, 30}}}, {{"k1", line("a", "b")}}, Json::array({chain({"k1"})}));
}

Json curvePattern(double count, std::string mode, double spacing, std::string orientation = "translate", std::string reverse = "no") {
  return feature("p", "curvePattern",
                 {{"feature", "h"},
                  {"path", "path"},
                  {"count", count},
                  {"spacingMode", std::move(mode)},
                  {"spacing", spacing},
                  {"orientation", std::move(orientation)},
                  {"reverse", std::move(reverse)}});
}

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.error;
  return "?";
}

}  // namespace

TEST_CASE("sketch pattern: one copy per point, the point under the original skipped", "[pattern]") {
  Engine e;
  // Centre of the hole brought into the sketch plane: (20, 30); the point at that place is the original.
  const Json pts = pointSketch(Json::array({pt("o", 20, 30), pt("a", 60, 30), pt("b", 100, 45), pt("c", 150, 15)}));
  const RecomputeOutput r = e.recompute(document({plate(), smallHole(), pts, sketchPattern("feature")}));
  INFO(errorOf(r, "p"));
  REQUIRE(allOk(r));
  CHECK_THAT(r.mass->volume, WithinAbs(kPlate - 4 * kHole, 1e-3));

  // First point as reference: the same layout.
  const RecomputeOutput first = e.recompute(document({plate(), smallHole(), pts, sketchPattern("first")}));
  REQUIRE(allOk(first));
  CHECK_THAT(first.mass->volume, WithinAbs(kPlate - 4 * kHole, 1e-3));

  // Sketch origin as reference: the hole moves by (x, y) of each point; (40, 0) and (100, 0) put it at (60, 30) and (120, 30).
  const Json fromOrigin = pointSketch(Json::array({pt("a", 40, 0), pt("b", 100, 0)}));
  const RecomputeOutput origin = e.recompute(document({plate(), smallHole(), fromOrigin, sketchPattern("origin")}));
  REQUIRE(allOk(origin));
  CHECK_THAT(origin.mass->volume, WithinAbs(kPlate - 3 * kHole, 1e-3));
}

TEST_CASE("sketch pattern: errors without usable points", "[pattern]") {
  Engine e;
  const RecomputeOutput none = e.recompute(document({plate(), smallHole(), pointSketch(Json::array()), sketchPattern("feature")}));
  CHECK(errorOf(none, "p") == "Placez des points isolés dans l'esquisse pour positionner les copies");
  const RecomputeOutput same = e.recompute(document({plate(), smallHole(), pointSketch(Json::array({pt("o", 20, 30)})), sketchPattern("feature")}));
  CHECK(errorOf(same, "p") == "Aucun point de l'esquisse ne diffère de la position d'origine");
}

TEST_CASE("curve pattern: evenly spread over the curve or at a pitch", "[pattern]") {
  Engine e;
  // 5 occurrences over 160 mm: x = 20, 60, 100, 140, 180.
  const RecomputeOutput even = e.recompute(document({plate(), smallHole(), straightPath(), curvePattern(5, "equal", 0)}));
  INFO(errorOf(even, "p"));
  REQUIRE(allOk(even));
  CHECK_THAT(even.mass->volume, WithinAbs(kPlate - 5 * kHole, 1e-3));

  // Pitch 30, 5 occurrences: x = 20 … 140.
  const RecomputeOutput pitch = e.recompute(document({plate(), smallHole(), straightPath(), curvePattern(5, "pitch", 30)}));
  REQUIRE(allOk(pitch));
  CHECK_THAT(pitch.mass->volume, WithinAbs(kPlate - 5 * kHole, 1e-3));

  // 7 × 30 = 180 mm > 160 mm.
  const RecomputeOutput over = e.recompute(document({plate(), smallHole(), straightPath(), curvePattern(7, "pitch", 30)}));
  CHECK(errorOf(over, "p") == "Les copies dépassent la courbe : 7 occurrences au pas de 30 mm demandent 180 mm, la courbe en mesure 160");

  // From the other end: the copies move by -30 and -60 along X, to x = -10 and -40, outside the plate. Volume: the
  // original hole alone.
  const RecomputeOutput reversed = e.recompute(document({plate(), smallHole(), straightPath(), curvePattern(3, "pitch", 30, "translate", "yes")}));
  REQUIRE(allOk(reversed));
  CHECK_THAT(reversed.mass->volume, WithinAbs(kPlate - kHole, 1e-3));
}

TEST_CASE("curve pattern: copies turned with the tangent of the curve", "[pattern]") {
  Engine e;
  // Plate x ∈ [-50, 150], y ∈ [-50, 104], 10 thick; slot 20 (X) × 4 (Y) cut at the origin.
  const Json base = feature("f0", "box", {{"width", 200.0}, {"depth", 154.0}, {"height", 10.0}, {"x", -50.0}, {"y", -50.0}, {"z", 0.0}, {"op", "add"}});
  const Json slot = feature("h", "box", {{"width", 20.0}, {"depth", 4.0}, {"height", 10.0}, {"x", -10.0}, {"y", -2.0}, {"z", 0.0}, {"op", "cut"}});
  // L path (0,0) → (100,0) → (100,100), length 200: 4 occurrences at s = 0, 66.7 (+X), 133.3 (+Y), 200 (+Y).
  const Json path = sketchAt("path", 0, {{"a", {0, 0}}, {"b", {100, 0}}, {"c", {100, 100}}}, {{"k1", line("a", "b")}, {"k2", line("b", "c")}},
                             Json::array({chain({"k1", "k2"})}));
  const double plateVolume = 200.0 * 154 * 10;
  // Translated: the last copy, x ∈ [90, 110] y ∈ [98, 102], is whole in the plate (edge y = 104).
  const RecomputeOutput moved = e.recompute(document({base, slot, path, curvePattern(4, "equal", 0, "translate")}));
  INFO(errorOf(moved, "p"));
  REQUIRE(allOk(moved));
  CHECK_THAT(moved.mass->volume, WithinAbs(plateVolume - 4 * 80 * 10, 1e-3));
  // Turned: the last copy stands along Y, y ∈ [90, 110], cut by the edge of the plate: 4 × 14 left.
  const RecomputeOutput turned = e.recompute(document({base, slot, path, curvePattern(4, "equal", 0, "tangent")}));
  REQUIRE(allOk(turned));
  CHECK_THAT(turned.mass->volume, WithinAbs(plateVolume - 3 * 80 * 10 - 56 * 10, 1e-3));
}
