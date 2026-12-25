// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Pull: one segment = extrusion, chained bends (sharp and rounded), pull of a body face, jug handle closed on the body.
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepCheck_Analyzer.hxx>
#include <TopExp_Explorer.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

constexpr double kPi = std::numbers::pi;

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

Json xyFrame() { return {{"origin", {0, 0, 0}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}; }

struct Seg {
  double angle, turn, radius, length;
};

Json pull(const std::vector<Seg>& segs, const char* from = "sketch", const char* end = "length") {
  Json f = feature("pl", "pull", {{"from", from}, {"sketch", "sk"}, {"reverse", "no"}, {"end", end}, {"op", "add"}});
  f["params"]["segments"] = std::to_string(segs.size());
  for (size_t i = 0; i < segs.size(); i++) {
    const std::string n = std::to_string(i + 1);
    for (const auto& [k, v] : {std::pair{"angle", segs[i].angle}, {"turn", segs[i].turn}, {"radius", segs[i].radius}, {"length", segs[i].length}}) {
      f["params"][k + n] = std::to_string(v);
      f["values"][k + n] = v;
    }
  }
  return f;
}

Json named(const std::string& name, const char* group) {
  return {{"kind", "face"}, {"name", name}, {"p", {1e5, 1e5, 1e5}}, {"size", 1}, {"group", group}};
}

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

bool hasName(const RecomputeOutput& r, const std::string& n) { return std::find(r.faceNames.begin(), r.faceNames.end(), n) != r.faceNames.end(); }

int solids(const TopoDS_Shape& s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SOLID); ex.More(); ex.Next()) n++;
  return n;
}

}  // namespace

TEST_CASE("pull: one segment is an extrusion", "[pull]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({rectSketch("sk", 0, 0, 60, 40, xyFrame()), pull({{0, 0, 0, 25}})}));
  REQUIRE(errorOf(r, "pl").empty());
  CHECK_THAT(r.mass->volume, WithinAbs(60 * 40 * 25, 1e-6));
  for (const char* n : {"pl/start(l1)", "pl/end(l1)", "pl/s1(l1)", "pl/s1(l2)", "pl/s1(l3)", "pl/s1(l4)"}) {
    INFO(n);
    CHECK(hasName(r, n));
  }
}

TEST_CASE("pull: three segments with a rounded and a sharp bend", "[pull]") {
  Engine e;
  // Square 10 × 10 centred: up 20, bend 90° toward +X (r = 5, centroid at 10 from the axis) then 20, bend 90° toward
  // the profile's +Y (sharp: centroid at 5 from the axis) then 15. Volume by Pappus.
  const RecomputeOutput r = e.recompute(document({rectSketch("sk", -5, -5, 5, 5, xyFrame()), pull({{0, 0, 0, 20}, {90, 0, 5, 20}, {90, 90, 0, 15}})}));
  REQUIRE(errorOf(r, "pl").empty());
  const double expected = 100 * (20 + 20 + 15) + 100 * (kPi / 2) * 10 + 100 * (kPi / 2) * 5;
  CHECK_THAT(r.mass->volume, WithinRel(expected, 1e-6));
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(solids(*e.partShape("")) == 1);
  for (const char* n : {"pl/start(l1)", "pl/end(l1)", "pl/s1(l2)", "pl/b2(l2)", "pl/b2(l4)", "pl/s3(l3)"}) {
    INFO(n);
    CHECK(hasName(r, n));
  }
  // End of the path: after +Z then +X, the last bend turns toward the profile's carried +Y axis (world +Y).
  CHECK(r.mass->center[1] > 1);
}

TEST_CASE("pull: planar face of a body, then a tilted segment", "[pull]") {
  Engine e;
  Json bx = feature("bx", "box", {{"width", 100.0}, {"depth", 60.0}, {"height", 40.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}});
  Json p = pull({{0, 0, 0, 10}}, "face");
  p["refs"] = Json::array({named("bx/top", "face")});
  const RecomputeOutput r = e.recompute(document({bx, p}));
  REQUIRE(errorOf(r, "pl").empty());
  CHECK_THAT(r.mass->volume, WithinAbs(100 * 60 * 50, 1e-6));
  Json p2 = pull({{0, 0, 0, 10}, {30, 0, 2, 10}}, "face");
  p2["refs"] = Json::array({named("bx/top", "face")});
  const RecomputeOutput r2 = e.recompute(document({bx, p2}));
  REQUIRE(errorOf(r2, "pl").empty());
  CHECK(r2.mass->volume > 100 * 60 * 60);
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(errorOf(e.recompute(document({bx, [&] { Json q = pull({{0, 0, 0, 10}}, "face"); q["refs"] = Json::array({named("bx/top", "face")}); q["params"]["angle1"] = "200"; q["values"]["angle1"] = 200; return q; }()})), "pl") ==
        "Segment 1 : l'angle doit rester entre -180° et 180°");
}

TEST_CASE("pull: jug handle in three segments closed on the body up to a face", "[pull]") {
  Engine e;
  // Jug: cylinder R40 × 100, hollowed (R36 from z = 5). Handle section 12 × 6 sketched in the YZ plane at x = 38
  // (inside the wall), out along +X, down, back toward the body up to its outer face.
  Json jug = feature("cy", "cylinder", {{"radius", 40.0}, {"height", 100.0}, {"axis", "z"}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"op", "add"}});
  Json bore = feature("in", "cylinder", {{"radius", 36.0}, {"height", 100.0}, {"axis", "z"}, {"x", 0.0}, {"y", 0.0}, {"z", 5.0}, {"op", "cut"}});
  Json yz = {{"origin", {38, 0, 0}}, {"xDir", {0, 1, 0}}, {"yDir", {0, 0, 1}}, {"normal", {1, 0, 0}}};
  const RecomputeOutput body = e.recompute(document({jug, bore}));
  REQUIRE(body.mass);
  const double jugVolume = body.mass->volume;
  CHECK_THAT(jugVolume, WithinRel(kPi * (40 * 40 * 100 - 36 * 36 * 95), 1e-6));

  Json handle = pull({{0, 0, 0, 22}, {90, -90, 10, 30}, {90, -90, 10, 0}}, "sketch", "upToFace");
  handle["refs"] = Json::array({named("cy/lateral", "upTo")});
  const RecomputeOutput r = e.recompute(document({jug, bore, rectSketch("sk", -6, 77, 6, 83, yz), handle}));
  REQUIRE(errorOf(r, "pl").empty());
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(solids(*e.partShape("")) == 1);
  // Added: 72 mm² along ~20 + 20.4 + 30 + 20.4 + ~20.4 mm of path outside the wall.
  const double added = r.mass->volume - jugVolume;
  CHECK(added > 72 * 100);
  CHECK(added < 72 * 120);
  for (const char* n : {"pl/s1(l1)", "pl/b2(l1)", "pl/s2(l1)", "pl/b3(l1)", "pl/s3(l1)", "pl/s1(l3)", "pl/b3(l3)", "pl/s3(l3)"}) {
    INFO(n);
    CHECK(hasName(r, n));
  }
  CHECK(hasName(r, "cy/lateral"));
  // The sides of the handle (planes y = ±6) are merged across the segments: a single name each.
  CHECK(std::count_if(r.faceNames.begin(), r.faceNames.end(), [](const std::string& n) { return n.find("(l2)") != std::string::npos; }) == 1);

  // Last segment turned away from the body: the face does not stop it.
  Json wrong = pull({{0, 0, 0, 22}, {90, 90, 10, 30}, {-90, 90, 10, 0}}, "sketch", "upToFace");
  wrong["refs"] = Json::array({named("cy/lateral", "upTo")});
  CHECK(errorOf(e.recompute(document({jug, bore, rectSketch("sk", -6, 77, 6, 83, yz), wrong})), "pl") ==
        "La face d'arrivée ne coupe pas le dernier segment : orientez-le vers la face");
}
