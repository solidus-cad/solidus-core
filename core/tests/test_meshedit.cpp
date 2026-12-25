// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh editing: repair, simplify, smooth, plane cut, booleans with Manifold, hybrid features on a mesh target.
#include "tests/fixtures.hpp"
#include "tests/meshfixtures.hpp"

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string>
#include <vector>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.error;
  return "?";
}

size_t triangles(const Engine& e) { return e.mesh().indices.size() / 3; }

Json onMesh(Json f, const char* body = "m") {
  f["body"] = body;
  return f;
}

Json planeCut(double z, const char* keep) {
  Json f = onMesh(feature("cut", "meshPlaneCut", {{"plane", "XY"}, {"offset", z}, {"keep", keep}}));
  f["prepared"] = {{"frame", {{"origin", {0, 0, z}}, {"normal", {0, 0, 1}}}}};
  return f;
}

}  // namespace

TEST_CASE("mesh repair: orientation, hole filled, small shell removed, outwards", "[meshedit]") {
  Engine e;
  std::vector<Tri> broken = cubeSoup();
  broken.erase(broken.begin() + 2, broken.begin() + 4);              // hole: top side removed
  std::swap(broken[5][1], broken[5][2]);                             // one triangle turned over
  broken.push_back({{{50, 50, 50}, {50.1f, 50, 50}, {50, 50.1f, 50}}});  // tiny floating triangle
  const Json repair = onMesh(feature("r", "meshRepair", {{"weld", 0.0}, {"holes", 20.0}, {"shells", "yes"}}));
  const RecomputeOutput before = e.recompute(document({importMesh(broken)}));
  REQUIRE(allOk(before));
  CHECK_FALSE(before.freeEdges.empty());
  const RecomputeOutput r = e.recompute(document({importMesh(broken), repair}));
  REQUIRE(allOk(r));
  CHECK(r.freeEdges.empty());
  // Two triangles replaced by a fan of four around the centre of the hole.
  CHECK(triangles(e) == 14);
  CHECK_THAT(r.mass->volume, WithinAbs(1000, 1e-6));
  CHECK(r.bodies.size() == 1);
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  CHECK(r.faceNames == std::vector<std::string>{"m/mesh"});

  // A hole larger than the size is left open.
  const Json small = onMesh(feature("r", "meshRepair", {{"weld", 0.0}, {"holes", 5.0}, {"shells", "no"}}));
  const RecomputeOutput open = e.recompute(document({importMesh(broken), small}));
  REQUIRE(allOk(open));
  CHECK_FALSE(open.freeEdges.empty());
}

TEST_CASE("mesh editing refuses a solid target, and Manifold an open mesh", "[meshedit]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({block(), onMesh(feature("r", "meshRepair", {{"weld", 0.0}, {"holes", 0.0}, {"shells", "no"}}), "f0")}));
  CHECK(errorOf(r, "r") == "Le corps cible n'est pas un maillage");
  std::vector<Tri> open = cubeSoup();
  open.pop_back();
  const RecomputeOutput s = e.recompute(document({importMesh(open), onMesh(feature("s", "meshSimplify", {{"tolerance", 0.1}}))}));
  CHECK(errorOf(s, "s").find("n'est pas fermé") != std::string::npos);
}

TEST_CASE("mesh simplify: flat regions merged, shape kept", "[meshedit]") {
  Engine e;
  const RecomputeOutput before = e.recompute(document({importMesh(finerCube(8))}));
  REQUIRE(allOk(before));
  CHECK(triangles(e) == 6 * 2 * 64);
  const RecomputeOutput r = e.recompute(document({importMesh(finerCube(8)), onMesh(feature("s", "meshSimplify", {{"tolerance", 0.01}}))}));
  REQUIRE(allOk(r));
  CHECK(triangles(e) < 100);
  CHECK_THAT(r.mass->volume, WithinAbs(1000, 1e-6));
  CHECK(r.edgeNames.size() == 12);  // the sharp edges of the cube are still there
}

TEST_CASE("mesh smooth: flat sides and sharp edges kept, or rounded off", "[meshedit]") {
  Engine e;
  const RecomputeOutput kept = e.recompute(
      document({importMesh(finerCube(6)), onMesh(feature("sm", "meshSmooth", {{"iterations", 5.0}, {"keepSharp", "yes"}}))}));
  REQUIRE(allOk(kept));
  CHECK_THAT(kept.mass->volume, WithinAbs(1000, 1e-6));
  const RecomputeOutput rounded = e.recompute(
      document({importMesh(finerCube(6)), onMesh(feature("sm", "meshSmooth", {{"iterations", 5.0}, {"keepSharp", "no"}}))}));
  REQUIRE(allOk(rounded));
  // Taubin keeps the volume roughly (no shrinking), but the edges are no longer sharp: the shape changed.
  CHECK(std::abs(rounded.mass->volume - 1000) > 1);
  CHECK(std::abs(rounded.mass->volume - 1000) < 100);
}

TEST_CASE("mesh plane cut: each side closed, or both as two bodies", "[meshedit]") {
  Engine e;
  const RecomputeOutput up = e.recompute(document({importMesh(cubeSoup()), planeCut(4, "normal")}));
  REQUIRE(allOk(up));
  CHECK_THAT(up.mass->volume, WithinAbs(600, 1e-6));
  CHECK_THAT(up.mass->center[2], WithinAbs(7, 1e-6));
  CHECK(up.freeEdges.empty());
  const RecomputeOutput down = e.recompute(document({importMesh(cubeSoup()), planeCut(4, "reverse")}));
  REQUIRE(allOk(down));
  CHECK_THAT(down.mass->volume, WithinAbs(400, 1e-6));
  const RecomputeOutput both = e.recompute(document({importMesh(cubeSoup()), planeCut(4, "both")}));
  REQUIRE(allOk(both));
  REQUIRE(both.bodies.size() == 2);
  CHECK(both.bodies[1].id == "cut");
  CHECK(both.bodies[1].kind == BodyKind::Mesh);
  CHECK_THAT(both.mass->volume, WithinAbs(1000, 1e-6));
  CHECK(errorOf(e.recompute(document({importMesh(cubeSoup()), planeCut(40, "normal")})), "cut") == "Le plan ne coupe pas le maillage");
}

TEST_CASE("mesh boolean: two meshes, and a mesh with a solid", "[meshedit]") {
  Engine e;
  auto boolean = [](const char* op, const char* tools, const char* keep = "no") {
    return onMesh(feature("b", "meshBoolean", {{"op", op}, {"tools", tools}, {"keep", keep}}));
  };
  const Json a = importMesh(cubeSoup(10), "m");
  const Json b = importMesh(cubeSoup(10, 5), "n");
  const RecomputeOutput add = e.recompute(document({a, b, boolean("add", "n")}));
  REQUIRE(allOk(add));
  CHECK(add.bodies.size() == 1);
  CHECK_THAT(add.mass->volume, WithinAbs(1500, 1e-6));
  CHECK_THAT(e.recompute(document({a, b, boolean("cut", "n")})).mass->volume, WithinAbs(500, 1e-6));
  const RecomputeOutput common = e.recompute(document({a, b, boolean("intersect", "n", "yes")}));
  CHECK(common.bodies.size() == 2);
  CHECK_THAT(common.bodyMass[0].second.volume, WithinAbs(500, 1e-6));

  // Solid tool: a 100 × 60 × 40 block, new body, minus the cube mesh at its corner.
  Json box = block();
  box["params"]["op"] = "new";
  const RecomputeOutput cut = e.recompute(document({box, a, onMesh(feature("b", "meshBoolean", {{"op", "cut"}, {"tools", "m"}, {"keep", "no"}}), "f0")}));
  REQUIRE(allOk(cut));
  REQUIRE(cut.bodies.size() == 1);
  CHECK(cut.bodies[0].kind == BodyKind::Mesh);
  CHECK_THAT(cut.mass->volume, WithinAbs(100 * 60 * 40 - 1000, 1e-3));
}

TEST_CASE("hybrid: a hole and a box on a mesh target, the result stays a mesh", "[meshedit]") {
  Engine e;
  // Cylinder Ø4 through the cube (z axis, centre (5, 5)): the mesh of the tool is a polygon, close to π r² h.
  Json drill = onMesh(feature("h", "cylinder", {{"radius", 2.0}, {"height", 10.0}, {"x", 5.0}, {"y", 5.0}, {"z", 0.0}, {"axis", "z"}, {"op", "cut"}}));
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup()), drill}));
  REQUIRE(allOk(r));
  REQUIRE(r.bodies.size() == 1);
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  CHECK_THAT(r.mass->volume, WithinRel(1000 - std::numbers::pi * 4 * 10, 0.005));
  CHECK(r.freeEdges.empty());
  // A box added to the mesh.
  Json boss = onMesh(feature("x", "box", {{"width", 4.0}, {"depth", 4.0}, {"height", 4.0}, {"x", 3.0}, {"y", 3.0}, {"z", 10.0}, {"op", "add"}}));
  const RecomputeOutput b = e.recompute(document({importMesh(cubeSoup()), boss}));
  REQUIRE(allOk(b));
  CHECK_THAT(b.mass->volume, WithinAbs(1064, 1e-6));
  // A fillet still refuses it.
  const RecomputeOutput f = e.recompute(document({importMesh(cubeSoup()), onMesh(fillet(1, "fl"))}));
  CHECK(errorOf(f, "fl") == "Le corps cible est un maillage : cette fonction ne s'applique qu'aux corps solides");
}

TEST_CASE("hybrid: linear pattern of the whole mesh body", "[meshedit]") {
  Engine e;
  Json pattern = onMesh(feature("p", "linearPattern", {{"feature", ""}, {"direction", "X"}, {"reverse", "no"}, {"count", 3.0}, {"spacing", 20.0}, {"direction2", "none"}}));
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup()), pattern}));
  REQUIRE(allOk(r));
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  CHECK_THAT(r.mass->volume, WithinAbs(3000, 1e-6));
  CHECK_THAT(r.mass->center[0], WithinAbs(25, 1e-6));
}
