// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh bodies (importMesh): decoding, welding, orientation, scale, sharp and boundary edges, mass, display mesh, move,
// solid features refused, STL and STEP export, mesh next to a solid.
#include "part/meshbody.hpp"
#include "tests/fixtures.hpp"
#include "tests/meshfixtures.hpp"

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <array>
#include <cstring>
#include <set>
#include <string>
#include <vector>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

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

/// Triangles of an ASCII STL (StlAPI_Writer).
size_t facets(const std::vector<uint8_t>& stl) {
  const std::string text(stl.begin(), stl.end());
  size_t n = 0;
  for (size_t at = text.find("facet normal"); at != std::string::npos; at = text.find("facet normal", at + 1)) n++;
  return n;
}

}  // namespace

TEST_CASE("mesh import: welded cube, mesh body, sharp edges, mass", "[mesh]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup())}));
  REQUIRE(allOk(r));
  REQUIRE(r.bodies.size() == 1);
  CHECK(r.bodies[0].id == "m");
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  CHECK(r.faceNames == std::vector<std::string>{"m/mesh"});
  // The 12 edges of the cube are sharp (the diagonals of the faces are not), chained between the corners.
  CHECK(r.edgeNames.size() == 12);
  CHECK(std::set<std::string>(r.edgeNames.begin(), r.edgeNames.end()).size() == 12);
  CHECK(std::count(r.edgeNames.begin(), r.edgeNames.end(), "e(m/sharp(1))") == 1);
  CHECK(r.freeEdges.empty());
  REQUIRE(r.mass);
  CHECK_THAT(r.mass->volume, WithinAbs(1000, 1e-6));
  CHECK_THAT(r.mass->area, WithinAbs(600, 1e-6));
  CHECK_THAT(r.mass->center[0], WithinAbs(5, 1e-6));
  CHECK_THAT(r.mass->center[2], WithinAbs(5, 1e-6));
  // A mesh is not the default target of the solid features.
  CHECK(r.activeBody.empty());
  // Display: the 12 triangles, flat faces (4 vertices per side: 24, not 8 shared smoothed ones).
  CHECK(triangles(e) == 12);
  CHECK(e.mesh().positions.size() / 3 == 24);
  CHECK(e.resolveName("e(m/sharp(3))") >= 0);
}

TEST_CASE("mesh import: inside-out mesh turned over, scale, degenerate and duplicate triangles dropped", "[mesh]") {
  Engine e;
  std::vector<Tri> inverted = cubeSoup();
  for (Tri& t : inverted) std::swap(t[1], t[2]);
  const RecomputeOutput a = e.recompute(document({importMesh(inverted)}));
  REQUIRE(allOk(a));
  CHECK_THAT(a.mass->volume, WithinAbs(1000, 1e-6));

  // Inches: factor 25.4.
  const RecomputeOutput b = e.recompute(document({importMesh(cubeSoup(1), "m", {{"scale", 25.4}})}));
  REQUIRE(allOk(b));
  CHECK_THAT(b.mass->volume, WithinAbs(25.4 * 25.4 * 25.4, 1e-6));

  std::vector<Tri> dirty = cubeSoup();
  dirty.push_back(dirty[0]);                                         // duplicate
  dirty.push_back({{{0, 0, 0}, {10, 0, 0}, {5, 0, 0}}});             // zero area
  dirty.push_back({{{0, 0, 0}, {0, 0, 0}, {10, 10, 10}}});           // repeated node
  const RecomputeOutput c = e.recompute(document({importMesh(dirty)}));
  REQUIRE(allOk(c));
  CHECK(triangles(e) == 12);
  CHECK_THAT(c.mass->volume, WithinAbs(1000, 1e-6));

  const RecomputeOutput d = e.recompute(document({importMesh(cubeSoup(), "m", {{"scale", -1.0}})}));
  CHECK(errorOf(d, "m") == "L'échelle doit être positive");
}

TEST_CASE("mesh import: open mesh, boundary as free edge", "[mesh]") {
  Engine e;
  std::vector<Tri> open = cubeSoup();
  open.erase(open.begin() + 2, open.begin() + 4);  // top side removed
  const RecomputeOutput r = e.recompute(document({importMesh(open)}));
  REQUIRE(allOk(r));
  // Square boundary: one closed chain, a free edge (drawn like those of the surfaces).
  CHECK(std::count(r.edgeNames.begin(), r.edgeNames.end(), "e(m/border(1))") == 1);
  REQUIRE(r.freeEdges.size() == 1);
  CHECK(r.edgeNames[r.freeEdges[0]] == "e(m/border(1))");
}

TEST_CASE("mesh import: unreadable data", "[mesh]") {
  Engine e;
  Json f = feature("m", "importMesh", {});
  f["imported"] = {{"format", "mesh"}, {"fileName", "x.stl"}, {"hash", "x"}, {"data", base64(std::string("SMSH\x01\0\0\0", 8))}};
  CHECK(errorOf(e.recompute(document({f})), "m") == "Maillage importé illisible");
  Json g = feature("m", "importMesh", {});
  CHECK(errorOf(e.recompute(document({g})), "m") == "Fichier importé manquant");
}

TEST_CASE("mesh body: move and copy rewrite the nodes", "[mesh]") {
  Engine e;
  Json move = feature("mv", "moveBody", {{"angle", 0.0}, {"axis", "Z"}, {"dx", 5.0}, {"dy", 0.0}, {"dz", 0.0}, {"copy", "no"}});
  move["body"] = "m";
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup()), move}));
  REQUIRE(allOk(r));
  CHECK(r.bodies.size() == 1);
  CHECK(r.bodies[0].kind == BodyKind::Mesh);
  CHECK(r.faceNames == std::vector<std::string>{"m/mesh"});
  CHECK(std::count(r.edgeNames.begin(), r.edgeNames.end(), "e(m/sharp(1))") == 1);
  CHECK_THAT(r.mass->center[0], WithinAbs(10, 1e-6));

  Json copy = feature("cp", "moveBody", {{"angle", 90.0}, {"axis", "Z"}, {"dx", 0.0}, {"dy", 0.0}, {"dz", 20.0}, {"copy", "yes"}});
  copy["body"] = "m";
  const RecomputeOutput c = e.recompute(document({importMesh(cubeSoup()), copy}));
  REQUIRE(allOk(c));
  REQUIRE(c.bodies.size() == 2);
  CHECK(c.bodies[1].kind == BodyKind::Mesh);
  CHECK(std::count(c.faceNames.begin(), c.faceNames.end(), "cp/copy(m/mesh)") == 1);
  CHECK(std::count(c.edgeNames.begin(), c.edgeNames.end(), "e(cp/copy(m/sharp(1)))") == 1);
  CHECK_THAT(c.mass->volume, WithinAbs(2000, 1e-6));
  CHECK_THAT(c.mass->center[2], WithinAbs(15, 1e-6));
}

TEST_CASE("mesh body: refused as the target of a fillet, mass next to a solid", "[mesh]") {
  Engine e;
  Json round = fillet(1, "f0");
  round["body"] = "m";
  const RecomputeOutput r = e.recompute(document({importMesh(cubeSoup()), round}));
  CHECK(errorOf(r, "f0") == "Le corps cible est un maillage : cette fonction ne s'applique qu'aux corps solides");

  // Without a target, the block is a new solid body; the part mass adds both.
  const RecomputeOutput both = e.recompute(document({importMesh(cubeSoup()), block()}));
  REQUIRE(allOk(both));
  REQUIRE(both.bodies.size() == 2);
  CHECK(both.activeBody == "f0");
  CHECK_THAT(both.mass->volume, WithinAbs(100 * 60 * 40 + 1000, 1e-3));
  REQUIRE(both.bodyMass.size() == 2);
  CHECK_THAT(both.bodyMass[0].second.volume, WithinAbs(1000, 1e-6));
}

TEST_CASE("mesh body: STL export, STEP export without meshes", "[mesh]") {
  Engine e;
  REQUIRE(allOk(e.recompute(document({importMesh(cubeSoup())}))));
  CHECK(facets(e.exportShape("stl")) == 12);
  CHECK_THROWS_WITH(e.exportShape("step"), "Les corps maillés ne s'exportent pas en STEP : choisissez STL, OBJ ou 3MF");
  REQUIRE(allOk(e.recompute(document({importMesh(cubeSoup()), block()}))));
  const std::vector<uint8_t> step = e.exportShape("step");
  CHECK(std::string(step.begin(), step.end()).find("MANIFOLD_SOLID_BREP") != std::string::npos);
  // STL of the part: the 12 triangles of the cube, plus those of the block.
  CHECK(facets(e.exportShape("stl")) > 12);
}
