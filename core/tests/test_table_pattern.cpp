// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Pattern from a table of positions: relative offsets with a rotation, absolute positions, invalid rows.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

/// Block 20 × 20 × 10 at the origin (centre 10, 10, 5).
Json box() { return feature("bx", "box", {{"width", 20.0}, {"depth", 20.0}, {"height", 10.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}}); }

Json table(Json rows, const char* reference = "relative", const char* axis = "Z") {
  Json f = feature("tp", "tablePattern", {{"feature", "bx"}, {"reference", reference}, {"axis", axis}});
  f["prepared"] = {{"tables", {{"positions", std::move(rows)}}}};
  return f;
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

}  // namespace

TEST_CASE("table pattern: relative offsets and rotation", "[tablePattern]") {
  Engine e;
  // Copy at +30 along X, and at +60 turned by 45° about Z through its centre (x 55.9..84.1): three disjoint blocks.
  const RecomputeOutput r = e.recompute(document({box(), table(Json::array({Json::array({30, 0, 0}), Json::array({60, 0, 0, 45})}))}));
  REQUIRE(errorOf(r, "tp").empty());
  CHECK_THAT(r.mass->volume, WithinRel(3 * 4000.0, 1e-9));
  CHECK_THAT(r.mass->center[0], WithinAbs((10 + 40 + 70) / 3.0, 1e-6));
  CHECK_THAT(r.mass->center[1], WithinAbs(10, 1e-6));
  // Overlapping copy (+10 along X): the union only adds half a block.
  const RecomputeOutput o = e.recompute(document({box(), table(Json::array({Json::array({10, 0, 0})}))}));
  REQUIRE(errorOf(o, "tp").empty());
  CHECK_THAT(o.mass->volume, WithinRel(6000.0, 1e-9));
}

TEST_CASE("table pattern: absolute positions", "[tablePattern]") {
  Engine e;
  // The centre of the copy goes to (40, 10, 5): same as a relative offset of +30 along X.
  const RecomputeOutput r = e.recompute(document({box(), table(Json::array({Json::array({40, 10, 5}), Json::array({10, 10, 5})}), "absolute")}));
  REQUIRE(errorOf(r, "tp").empty());
  CHECK_THAT(r.mass->volume, WithinRel(8000.0, 1e-9));
  CHECK_THAT(r.mass->center[0], WithinAbs(25, 1e-6));
}

TEST_CASE("table pattern: invalid tables", "[tablePattern]") {
  Engine e;
  CHECK(errorOf(e.recompute(document({box(), table(Json::array())})), "tp") == "Saisissez au moins une position dans le tableau");
  CHECK(errorOf(e.recompute(document({box(), table(Json::array({Json::array({0, 0, 0})}))})), "tp") ==
        "Aucune ligne du tableau ne diffère de la position d'origine");
  CHECK(errorOf(e.recompute(document({box(), table(Json::array({Json::array({30, 0, 0}), Json::array({5, 5})}))})), "tp") ==
        "Tableau des positions, ligne 2 : X, Y et Z sont nécessaires");
  CHECK(errorOf(e.recompute(document({box(), table(Json::array({Json::array({30, nullptr, 0})}))})), "tp") ==
        "Tableau des positions, ligne 1 : valeur invalide");
}
