// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Relief texture: knurls, hexagons and grain on picked faces of a solid or on a mesh; the result stays closed.
#include "tests/fixtures.hpp"
#include "tests/meshfixtures.hpp"

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::ContainsSubstring;

namespace {

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.error;
  return "?";
}

Json cylinder() {
  return feature("cy", "cylinder", {{"radius", 10.0}, {"height", 30.0}, {"axis", "z"}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}});
}

const double kVolume = std::numbers::pi * 100 * 30;

Json texture(const char* pattern, const char* side = "cut", double pitch = 1, double depth = 0.3, double resolution = 0) {
  return feature("tx", "meshTexture",
                 {{"pattern", pattern}, {"pitch", pitch}, {"depth", depth}, {"angle", 30.0}, {"side", side}, {"resolution", resolution}, {"seed", 0.0}});
}

/// Name of the side of the cylinder (neither its top nor its bottom).
std::string sideOf(Engine& e) {
  const RecomputeOutput r = e.recompute(document({cylinder()}));
  for (const std::string& n : r.faceNames)
    if (n != "cy/top" && n != "cy/bottom") return n;
  return {};
}

Json onSide(Json f, const std::string& side) {
  f["refs"] = Json::array({{{"kind", "face"}, {"name", side}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}}});
  return f;
}

}  // namespace

TEST_CASE("texture: diamond knurl cut in the side of a cylinder, closed mesh", "[meshtexture]") {
  Engine e;
  const std::string side = sideOf(e);
  REQUIRE_FALSE(side.empty());
  const RecomputeOutput r = e.recompute(document({cylinder(), onSide(texture("diamond"), side)}));
  REQUIRE(allOk(r));
  REQUIRE(r.bodies.size() == 1);
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  // Closed: the seam of the cylinder and the boundary with the end faces join without gap.
  CHECK(r.freeEdges.empty());
  // Pyramids: on average a third of the height stays, two thirds of the depth are cut (less near the ends).
  const double cut = kVolume - r.mass->volume;
  const double side_area = 2 * std::numbers::pi * 10 * 30;
  CHECK(cut > 0.4 * side_area * 0.3 * 2 / 3);
  CHECK(cut < 1.05 * side_area * 0.3 * 2 / 3);
}

TEST_CASE("texture: raised hexagons add volume, grain on the whole body", "[meshtexture]") {
  Engine e;
  const std::string side = sideOf(e);
  const RecomputeOutput hex = e.recompute(document({cylinder(), onSide(texture("hexagon", "raised"), side)}));
  REQUIRE(allOk(hex));
  CHECK(hex.freeEdges.empty());
  CHECK(hex.mass->volume > kVolume + 50);

  // No face picked: every face textured (the grain fades at the edges between faces).
  const RecomputeOutput all = e.recompute(document({cylinder(), texture("grain", "raised", 2, 0.2)}));
  REQUIRE(allOk(all));
  CHECK(all.freeEdges.empty());
  CHECK(all.mass->volume > kVolume);
}

TEST_CASE("texture: straight knurl on an imported mesh", "[meshtexture]") {
  Engine e;
  Json f = texture("straight", "cut", 1, 0.2);
  f["body"] = "m";
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup(20)), f}));
  REQUIRE(allOk(r));
  CHECK(r.freeEdges.empty());
  CHECK(r.mass->volume < 8000);
  CHECK(r.mass->volume > 8000 - 6 * 400 * 0.2);
}

TEST_CASE("texture: refused parameters", "[meshtexture]") {
  Engine e;
  CHECK_THAT(errorOf(e.recompute(document({cylinder(), texture("diamond", "cut", 1, 0.3, 0.8)})), "tx"), ContainsSubstring("moitié du pas"));
  CHECK_THAT(errorOf(e.recompute(document({cylinder(), texture("diamond", "cut", 0.05, 0.01)})), "tx"), ContainsSubstring("trop fine"));
  CHECK_THAT(errorOf(e.recompute(document({cylinder(), texture("diamond", "cut", 20, 6)})), "tx"), ContainsSubstring("moitié du rayon"));
  CHECK_THAT(errorOf(e.recompute(document({cylinder(), texture("waves")})), "tx"), ContainsSubstring("inconnu"));
}
