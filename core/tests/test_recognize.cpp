// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Feature recognition on STEP bodies (analysis/recognize.cpp): parts built by the kernel, exported to STEP and imported
// back as dumb solids, then recognized.
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {

/// Base64 of a binary string (STEP data embedded in an importStep feature).
std::string base64(const std::string& in) {
  static const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  size_t i = 0;
  for (; i + 2 < in.size(); i += 3) {
    const uint32_t v = uint8_t(in[i]) << 16 | uint8_t(in[i + 1]) << 8 | uint8_t(in[i + 2]);
    for (int k = 18; k >= 0; k -= 6) out.push_back(chars[(v >> k) & 63]);
  }
  if (i + 1 == in.size()) {
    const uint32_t v = uint8_t(in[i]) << 16;
    out += {chars[(v >> 18) & 63], chars[(v >> 12) & 63], '=', '='};
  } else if (i + 2 == in.size()) {
    const uint32_t v = uint8_t(in[i]) << 16 | uint8_t(in[i + 1]) << 8;
    out += {chars[(v >> 18) & 63], chars[(v >> 12) & 63], chars[(v >> 6) & 63], '='};
  }
  return out;
}

bool allOk(const RecomputeOutput& r) {
  return std::all_of(r.statuses.begin(), r.statuses.end(), [](const FeatureStatus& s) { return s.ok; });
}

/// STEP file of the part `doc`, imported into a new document `id` as its only feature.
Json stepPart(Engine& e, Json doc, const std::string& id) {
  doc["docId"] = id + "-src";
  REQUIRE(allOk(e.recompute(doc)));
  const std::vector<uint8_t> step = e.exportShape("step", id + "-src");
  const std::string data = base64(std::string(step.begin(), step.end()));
  Json f = feature("s", "importStep", {});
  f["imported"] = {{"format", "step"}, {"fileName", "part.step"}, {"hash", std::to_string(std::hash<std::string>{}(data))}, {"data", data}};
  Json out = document({f});
  out["docId"] = id;
  REQUIRE(allOk(e.recompute(out)));
  return out;
}

std::vector<Json> ofType(const Json& r, const std::string& type) {
  std::vector<Json> out;
  for (const Json& f : r.at("features"))
    if (f.at("type") == type) out.push_back(f);
  return out;
}

}  // namespace

TEST_CASE("recognition: block, pocket, through hole and fillet", "[recognize]") {
  Engine e;
  Json fil = fillet(3);
  fil["refs"] = Json::array({{{"kind", "edge"}, {"p", {100, 60, 20}}, {"d", {0, 0, 1}}, {"size", 40}}});
  stepPart(e,
           document({block(), hole(),
                     feature("p", "box", {{"width", 20.0}, {"depth", 20.0}, {"height", 10.0}, {"x", 10.0}, {"y", 10.0}, {"z", 30.0}, {"op", "cut"}}),
                     fil}),
           "rec");
  const Json r = e.query("rec", {{"kind", "recognize"}});
  INFO(r.dump());
  CHECK(r.at("kind") == "prism");
  CHECK(r.at("unrecognized").empty());
  const auto base = ofType(r, "base");
  REQUIRE(base.size() == 1);
  CHECK(base[0].at("method") == "extrude");
  CHECK_THAT(base[0].at("depth").get<double>(), WithinAbs(40, 1e-6));
  CHECK_THAT(std::abs(base[0].at("plane").at("n")[2].get<double>()), WithinAbs(1, 1e-9));
  // Outline of the block: four lines (the fillet edge is sharp again).
  CHECK(base[0].at("profile").size() == 4);
  const auto pockets = ofType(r, "pocket");
  REQUIRE(pockets.size() == 1);
  CHECK_THAT(pockets[0].at("depth").get<double>(), WithinAbs(10, 1e-6));
  CHECK_THAT(pockets[0].at("plane").at("p")[2].get<double>(), WithinAbs(30, 1e-6));
  const auto holes = ofType(r, "hole");
  REQUIRE(holes.size() == 1);
  CHECK_THAT(holes[0].at("diameter").get<double>(), WithinAbs(30, 1e-6));
  CHECK_THAT(holes[0].at("depth").get<double>(), WithinAbs(40, 1e-6));
  const auto fillets = ofType(r, "fillet");
  REQUIRE(fillets.size() == 1);
  CHECK_THAT(fillets[0].at("radius").get<double>(), WithinAbs(3, 1e-6));
  REQUIRE(fillets[0].at("edges").size() == 1);
  const Json& edge = fillets[0].at("edges")[0];
  CHECK_THAT(edge.at("p")[0].get<double>(), WithinAbs(100, 1e-6));
  CHECK_THAT(edge.at("p")[1].get<double>(), WithinAbs(60, 1e-6));
  CHECK_THAT(edge.at("size").get<double>(), WithinAbs(40, 1e-6));
  // Order of the tree: base, pockets, holes, then the fillets.
  CHECK(r.at("features").front().at("type") == "base");
  CHECK(r.at("features").back().at("type") == "fillet");
}

TEST_CASE("recognition: chamfered disc is a solid of revolution", "[recognize]") {
  Engine e;
  stepPart(e,
           document({feature("c", "cylinder", {{"radius", 20.0}, {"height", 30.0}, {"x", 0.0}, {"y", 0.0}, {"z", 0.0}, {"axis", "z"}, {"op", "add"}}),
                     feature("ch", "chamfer", {{"distance", 2.0}})}),
           "rev");
  const Json r = e.query("rev", {{"kind", "recognize"}});
  INFO(r.dump());
  CHECK(r.at("kind") == "revolve");
  const auto base = ofType(r, "base");
  REQUIRE(base.size() == 1);
  CHECK(base[0].at("method") == "revolve");
  CHECK_THAT(std::abs(base[0].at("axis").at("d")[2].get<double>()), WithinAbs(1, 1e-9));
  // Cylinder minus two chamfer rings (Pappus: triangle of area 2 at radius 20 - 2/3).
  CHECK_THAT(r.at("volume").get<double>(), WithinAbs(std::numbers::pi * 400 * 30 - 2 * 2 * std::numbers::pi * (20 - 2.0 / 3) * 2, 0.5));
}

TEST_CASE("recognition: counterbored blind hole and an equal-distance chamfer", "[recognize]") {
  Engine e;
  // Counterbore Ø16 × 5 over a Ø8 hole 15 deep (blind), from the top of the block; one chamfered vertical edge.
  Json ch = feature("ch", "chamfer", {{"distance", 2.0}});
  ch["refs"] = Json::array({{{"kind", "edge"}, {"p", {0, 0, 20}}, {"d", {0, 0, 1}}, {"size", 40}}});
  stepPart(e,
           document({block(),
                     feature("h1", "cylinder", {{"radius", 8.0}, {"height", 5.0}, {"x", 50.0}, {"y", 30.0}, {"z", 35.0}, {"axis", "z"}, {"op", "cut"}}),
                     feature("h2", "cylinder", {{"radius", 4.0}, {"height", 15.0}, {"x", 50.0}, {"y", 30.0}, {"z", 25.0}, {"axis", "z"}, {"op", "cut"}}), ch}),
           "cb");
  const Json r = e.query("cb", {{"kind", "recognize"}});
  INFO(r.dump());
  CHECK(r.at("kind") == "prism");
  auto holes = ofType(r, "hole");
  REQUIRE(holes.size() == 2);
  std::sort(holes.begin(), holes.end(), [](const Json& a, const Json& b) { return a.at("diameter") < b.at("diameter"); });
  CHECK_THAT(holes[0].at("diameter").get<double>(), WithinAbs(8, 1e-6));
  CHECK_THAT(holes[0].at("depth").get<double>(), WithinAbs(10, 1e-6));
  CHECK_THAT(holes[1].at("diameter").get<double>(), WithinAbs(16, 1e-6));
  CHECK_THAT(holes[1].at("depth").get<double>(), WithinAbs(5, 1e-6));
  const auto chamfers = ofType(r, "chamfer");
  REQUIRE(chamfers.size() == 1);
  CHECK_THAT(chamfers[0].at("distance").get<double>(), WithinAbs(2, 1e-6));
  // The core is the plain block: no pocket.
  CHECK(ofType(r, "pocket").empty());
}
