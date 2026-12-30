// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Helical sweep and spring: volumes (wire length × section, Pappus for a profile in an axial plane), handedness,
// helical groove cut in a shaft, conical helix, flat spiral, spring ends, limits.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <Bnd_Box.hxx>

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

Json xyFrame() { return {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}; }

/// Circle-section helix around Z through the origin (plane XY).
Json helix(double D, double d, double pitch, double height, const char* hand = "right", const char* shape = "cylindrical", double taper = 0,
           const char* op = "add", double inner = 0) {
  Json f = feature("hx", "helixSweep",
                   {{"section", "circle"}, {"plane", "XY"}, {"offset", 0.0}, {"cx", 0.0}, {"cy", 0.0}, {"diameter", D}, {"wire", d},
                    {"inner", inner}, {"definition", "pitchHeight"}, {"pitch", pitch}, {"height", height}, {"turns", 1.0},
                    {"hand", hand}, {"shape", shape}, {"taper", taper}, {"startAngle", 0.0}, {"reverse", "no"}, {"op", op}});
  f["prepared"] = {{"frame", xyFrame()}};
  return f;
}

Json spring(double d, double Dout, double L0, double na, const char* ends, const char* hand = "right") {
  Json f = feature("sp", "spring",
                   {{"plane", "XY"}, {"offset", 0.0}, {"cx", 0.0}, {"cy", 0.0}, {"wire", d}, {"outerDiameter", Dout}, {"freeLength", L0},
                    {"activeCoils", na}, {"ends", ends}, {"hand", hand}, {"startAngle", 0.0}, {"reverse", "no"}, {"op", "new"}});
  f["prepared"] = {{"frame", xyFrame()}};
  return f;
}

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

/// Length of a cylindrical helix: n·√((πD)² + p²).
double helixLength(double D, double p, double n) { return n * std::hypot(kPi * D, p); }

bool inside(const TopoDS_Shape& s, const gp_Pnt& p) {
  BRepClass3d_SolidClassifier c(s, p, 1e-6);
  return c.State() == TopAbs_IN;
}

Bnd_Box boxOf(const TopoDS_Shape& s) {
  Bnd_Box b;
  BRepBndLib::AddOptimal(s, b, false, false);
  return b;
}

}  // namespace

TEST_CASE("helixSweep: circle section, volume = section × wire length", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({helix(20, 2, 6, 30)}));
  REQUIRE(allOk(r));
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  const double v = kPi * 1 * helixLength(20, 6, 5);
  CHECK_THAT(r.mass->volume, WithinRel(v, 0.01));
  // Spring approximation π²d²/4·D·n (small pitch).
  CHECK_THAT(r.mass->volume, WithinRel(kPi * kPi * 4 / 4 * 20 * 5, 0.03));
  CHECK(std::any_of(r.faceNames.begin(), r.faceNames.end(), [](const std::string& n) { return n.rfind("hx/helix", 0) == 0; }));
}

TEST_CASE("helixSweep: right and left hand", "[helix]") {
  // A quarter turn after the start (on +X), the right-hand helix is on +Y at height p/4, the left-hand one on -Y.
  for (const char* hand : {"right", "left"}) {
    Engine e;
    const RecomputeOutput r = e.recompute(document({helix(20, 2, 6, 12, hand)}));
    REQUIRE(allOk(r));
    const TopoDS_Shape& s = *e.partShape("");
    const bool right = std::string(hand) == "right";
    CHECK(inside(s, gp_Pnt(0, 10, 1.5)) == right);
    CHECK(inside(s, gp_Pnt(0, -10, 1.5)) == !right);
    CHECK_THAT(r.mass->volume, WithinRel(kPi * helixLength(20, 6, 2), 0.01));
  }
}

TEST_CASE("helixSweep: tube section", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({helix(30, 4, 8, 16, "right", "cylindrical", 0, "add", 2)}));
  REQUIRE(allOk(r));
  CHECK_THAT(r.mass->volume, WithinRel(kPi * (4 - 1) * helixLength(30, 8, 2), 0.01));
}

TEST_CASE("helixSweep: helical groove cut in a shaft", "[helix]") {
  Engine e;
  const Json shaft = feature("cy", "cylinder", {{"radius", 10.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "add"}});
  Json groove = helix(20, 3, 6, 30, "right", "cylindrical", 0, "cut");
  groove["params"]["offset"] = "5";
  groove["values"]["offset"] = 5.0;
  groove["prepared"]["frame"]["origin"] = {0, 0, 5};
  const RecomputeOutput r = e.recompute(document({shaft, groove}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  const double removed = kPi * 100 * 40 - r.mass->volume;
  const double tube = kPi * 2.25 * helixLength(20, 6, 5);
  // The wire is centred on the surface: a little less than half of it is inside the shaft.
  CHECK(removed > 0.4 * tube);
  CHECK(removed < 0.5 * tube);
}

TEST_CASE("helixSweep: conical helix widens with height", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({helix(20, 2, 6, 30, "right", "conical", 10)}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  // Wire length ∫ √((2πr)² + p²) dt with r = 10 + 6t·tan 10°, t in turns.
  double len = 0;
  const int n = 5000;
  for (int i = 0; i < n; i++) {
    const double t = 5.0 * (i + 0.5) / n;
    len += std::hypot(2 * kPi * (10 + 6 * t * std::tan(10 * kPi / 180)), 6.0) * 5.0 / n;
  }
  CHECK_THAT(r.mass->volume, WithinRel(kPi * len, 0.015));
  const Bnd_Box b = boxOf(*e.partShape(""));
  double x0, y0, z0, x1, y1, z1;
  b.Get(x0, y0, z0, x1, y1, z1);
  CHECK(x1 > 10 + 30 * std::tan(10 * kPi / 180) - 0.5);
}

TEST_CASE("helixSweep: flat spiral", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({helix(10, 2, 4, 12, "right", "spiral")}));
  REQUIRE(allOk(r));
  const Bnd_Box b = boxOf(*e.partShape(""));
  double x0, y0, z0, x1, y1, z1;
  b.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z1 - z0, WithinAbs(2, 0.05));
  CHECK(x1 > 5 + 12 - 0.5);
}

TEST_CASE("helixSweep: sketch profile in an axial plane (Pappus)", "[helix]") {
  // Rectangle x ∈ [8, 10], z ∈ [0, 2] in the plane XZ, axis = construction line along Z.
  Json sk = feature("sk", "sketch", {});
  Json chain = Json::array();
  for (const char* c : {"l1", "l2", "l3", "l4"}) chain.push_back({{"id", c}, {"reversed", false}});
  const auto line = [](const char* a, const char* b) { return Json{{"type", "line"}, {"p1", a}, {"p2", b}}; };
  sk["sketch"] = {{"frame", {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 0, 1}}, {"normal", {0, -1, 0}}}},
                  {"points", {{"a", {8, 0}}, {"b", {10, 0}}, {"c", {10, 2}}, {"d", {8, 2}}, {"o", {0, 0}}, {"t", {0, 1}}}},
                  {"curves", {{"l1", line("a", "b")}, {"l2", line("b", "c")}, {"l3", line("c", "d")}, {"l4", line("d", "a")}, {"ax", line("o", "t")}}},
                  {"regions", Json::array({{{"outer", {{"reverse", false}, {"curves", chain}}}, {"holes", Json::array()}}})},
                  {"chains", Json::array()}};
  Json hx = feature("hx", "helixSweep",
                    {{"section", "sketch"}, {"sketch", "sk"}, {"axis", "ax"}, {"definition", "pitchTurns"}, {"pitch", 5.0}, {"turns", 4.0},
                     {"hand", "right"}, {"shape", "cylindrical"}, {"reverse", "no"}, {"op", "add"}});
  Engine e;
  const RecomputeOutput r = e.recompute(document({sk, hx}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(4.0 * 2 * kPi * 9 * 4, 0.01));
  // Pitch smaller than the profile: error.
  hx["params"]["pitch"] = "1.5";
  hx["values"]["pitch"] = 1.5;
  CHECK_THAT(errorOf(e.recompute(document({sk, hx})), "hx"), ContainsSubstring("pas"));
}

TEST_CASE("helixSweep: limits", "[helix]") {
  Engine e;
  CHECK_THAT(errorOf(e.recompute(document({helix(20, 4, 3, 30)})), "hx"), ContainsSubstring("recoupent"));
  CHECK_THAT(errorOf(e.recompute(document({helix(20, 2, 0.5 * 6, 6 * 250)})), "hx"), ContainsSubstring("200 tours"));
  CHECK_THAT(errorOf(e.recompute(document({helix(3, 4, 6, 30)})), "hx"), ContainsSubstring("diamètre"));
}

TEST_CASE("spring: open ends", "[helix]") {
  Engine e;
  // d 2, Dout 22 (D 20), L0 = p·na + d with p 6, na 5.
  const RecomputeOutput r = e.recompute(document({spring(2, 22, 32, 5, "open")}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK_THAT(r.mass->volume, WithinRel(kPi * helixLength(20, 6, 5), 0.01));
  const Bnd_Box b = boxOf(*e.partShape(""));
  double x0, y0, z0, x1, y1, z1;
  b.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z0, WithinAbs(0, 0.05));
  CHECK_THAT(z1, WithinAbs(32, 0.05));
}

TEST_CASE("spring: closed and ground ends", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({spring(2, 22, 40, 5, "closedGround", "left")}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  const Bnd_Box b = boxOf(*e.partShape(""));
  double x0, y0, z0, x1, y1, z1;
  b.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z1, WithinAbs(40, 1e-3));
  // Ground flat at the bottom: the start of the wire (centred on the plane, on +X) keeps only its upper half.
  const TopoDS_Shape& s = *e.partShape("");
  CHECK(inside(s, gp_Pnt(10, 0, 0.3)));
  CHECK(!inside(s, gp_Pnt(10, 0, -0.3)));
  // 7 whole coils: the end of the wire is on +X again, centred on the top plane.
  CHECK(inside(s, gp_Pnt(10, 0, 39.7)));
  CHECK(!inside(s, gp_Pnt(10, 0, 40.3)));
  // 7 coils of wire (5 active + 2 closed), the ground halves of the end coils removed: between 6 and 7 coils.
  const double coil = kPi * kPi * 20;
  CHECK(r.mass->volume > 6 * coil);
  CHECK(r.mass->volume < 7.1 * coil);
}

TEST_CASE("spring: closed ends, not ground", "[helix]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({spring(2, 22, 40, 5, "closed")}));
  REQUIRE(allOk(r));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  const Bnd_Box b = boxOf(*e.partShape(""));
  double x0, y0, z0, x1, y1, z1;
  b.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z0, WithinAbs(0, 0.05));
  CHECK_THAT(z1, WithinAbs(40, 0.05));
  CHECK_THAT(x1 - x0, WithinAbs(22, 0.05));
  // 7 coils, the 2 end ones nearly flat.
  CHECK_THAT(r.mass->volume, WithinRel(kPi * (2 * kPi * 20 + 5 * std::hypot(kPi * 20, (40 - 2 - 2 * 2.04) / 5)), 0.01));
}

TEST_CASE("spring: free length too short", "[helix]") {
  Engine e;
  CHECK_THAT(errorOf(e.recompute(document({spring(2, 22, 12, 5, "closedGround")})), "sp"), ContainsSubstring("Longueur libre"));
  CHECK_THAT(errorOf(e.recompute(document({spring(5, 9, 40, 5, "open")})), "sp"), ContainsSubstring("diamètre extérieur"));
}
