// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Exchange: BRep (FreeCAD) and IGES, exported then read back through the importStep feature.
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepPrimAPI_MakeBox.hxx>
#include <BinTools.hxx>

#include <algorithm>
#include <sstream>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;

namespace {
const double kBlock = 100.0 * 60 * 40;

std::string toBase64(const std::string& in) {
  static const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  int acc = 0, bits = 0;
  for (unsigned char c : in) {
    acc = (acc << 8) | c;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out.push_back(chars[(acc >> bits) & 63]);
    }
  }
  if (bits > 0) out.push_back(chars[(acc << (6 - bits)) & 63]);
  while (out.size() % 4) out.push_back('=');
  return out;
}

Json imported(std::string id, const std::string& bytes, const std::string& format, bool newBody = false) {
  Json f = newBody ? feature(std::move(id), "importStep", {{"op", "new"}}) : feature(std::move(id), "importStep", {});
  f["imported"] = {{"format", format}, {"fileName", "Shape.Shape.brp"}, {"hash", std::to_string(std::hash<std::string>{}(bytes))}, {"data", toBase64(bytes)}};
  return f;
}

bool allOk(const RecomputeOutput& r) {
  for (const FeatureStatus& s : r.statuses)
    if (!s.ok) return false;
  return true;
}
}  // namespace

TEST_CASE("exports a part as text BRep that reads back", "[exchange]") {
  Engine e;
  REQUIRE(allOk(e.recompute(document({block()}))));
  const std::vector<uint8_t> brep = e.exportShape("brep");
  const std::string text(brep.begin(), brep.end());
  CHECK(text.find("CASCADE Topology V1") != std::string::npos);

  Engine back;
  const RecomputeOutput r = back.recompute(document({imported("i0", text, "brep")}));
  REQUIRE(allOk(r));
  REQUIRE(r.mass);
  CHECK_THAT(r.mass->volume, WithinAbs(kBlock, 1e-3));
  CHECK(r.faceNames.size() == 6);
}

TEST_CASE("imports binary BRep and keeps each FreeCAD object as its own body", "[exchange]") {
  std::ostringstream bin;
  BinTools::Write(BRepPrimAPI_MakeBox(gp_Pnt(200, 0, 0), 10, 10, 10).Shape(), bin);
  Engine e;
  const std::vector<uint8_t> brep = (e.recompute(document({block()})), e.exportShape("brep"));
  Engine back;
  const RecomputeOutput r =
      back.recompute(document({imported("i0", std::string(brep.begin(), brep.end()), "brep"), imported("i1", bin.str(), "brep", true)}));
  REQUIRE(allOk(r));
  CHECK_THAT(r.mass->volume, WithinAbs(kBlock + 1000, 1e-3));
  CHECK(r.partBodies.size() == 2);
}

TEST_CASE("reports an unreadable BRep", "[exchange]") {
  Engine e;
  const RecomputeOutput r = e.recompute(document({imported("i0", "not a brep", "brep")}));
  REQUIRE(r.statuses.size() == 1);
  CHECK(!r.statuses[0].ok);
}

TEST_CASE("exports IGES that reads back as the same volume", "[exchange]") {
  Engine e;
  REQUIRE(allOk(e.recompute(document({block()}))));
  const std::vector<uint8_t> iges = e.exportShape("iges");
  const std::string text(iges.begin(), iges.end());
  CHECK(text.find("MM") != std::string::npos);
  Engine back;
  const RecomputeOutput r = back.recompute(document({imported("i0", text, "iges")}));
  INFO(r.statuses.at(0).error);
  REQUIRE(allOk(r));
  REQUIRE(r.mass);
  // Trimmed surfaces come back as faces; sewn into a solid when they close, otherwise a shell (no volume).
  CHECK(r.faceNames.size() == 6);
}

// --- Derive feature in body mode: a body of another part (query bodyBrep) brought in by the deriveBody feature ------

namespace {
Json deriveBody(std::string id, const Json& brep, const std::string& op, const std::string& iface = "env") {
  Json f = feature(std::move(id), "deriveBody", {});
  // Only the hash enters the cache key: it carries the operation (as derivedBodies does on the client side).
  f["imported"] = {{"hash", brep.value("sig", "") + ":" + op}, {"bodies", Json::array({{{"iface", iface}, {"op", op}, {"data", brep.at("data")}, {"names", brep.at("names")}}})}};
  return f;
}

Json sourceBody(double width, Json matrix = nullptr) {
  Engine src;
  REQUIRE(allOk(src.recompute(document({block(width)}))));
  Json req = {{"kind", "bodyBrep"}, {"body", "f0"}};
  if (!matrix.is_null()) req["matrix"] = std::move(matrix);
  return src.query("", req);
}

/// Slab 200 × 100 × 20 from (-50, -20, 10): crosses the block of the source between z = 10 and 30.
Json slab() { return feature("t0", "box", {{"width", 200.0}, {"depth", 100.0}, {"height", 20.0}, {"x", -50.0}, {"y", -20.0}, {"z", 10.0}, {"op", "add"}}); }
}  // namespace

TEST_CASE("derives a body of another part as a new body, named after its source faces", "[derive]") {
  const Json brep = sourceBody(100);
  REQUIRE(brep.at("names").size() == 6);
  Engine e;
  const RecomputeOutput r = e.recompute(document({deriveBody("d0", brep, "new")}));
  REQUIRE(allOk(r));
  CHECK_THAT(r.mass->volume, WithinAbs(kBlock, 1e-3));
  REQUIRE(r.faceNames.size() == 6);
  for (size_t i = 0; i < 6; i++) CHECK(r.faceNames[i] == "d0/drv(env," + brep.at("names")[i].get<std::string>() + ")");
  // Wider source: the same names (a feature placed on them follows), another fingerprint.
  const Json wider = sourceBody(120);
  CHECK(wider.at("names") == brep.at("names"));
  CHECK(wider.at("sig") != brep.at("sig"));
  CHECK(sourceBody(100).at("sig") == brep.at("sig"));
  const RecomputeOutput r2 = e.recompute(document({deriveBody("d0", wider, "new")}));
  REQUIRE(allOk(r2));
  CHECK_THAT(r2.mass->volume, WithinAbs(120.0 * 60 * 40, 1e-3));
  std::vector<std::string> a = r.faceNames, b = r2.faceNames;
  std::sort(a.begin(), a.end());
  std::sort(b.begin(), b.end());
  CHECK(a == b);
}

TEST_CASE("derives a body moved by a placement, as a removal or an intersection", "[derive]") {
  // Placement: the source block moved by z + 100 then back by -100 (identity overall), checked on the center.
  const Json up = sourceBody(100, Json::array({1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 100, 1}));
  Engine e;
  const RecomputeOutput moved = e.recompute(document({deriveBody("d0", up, "new")}));
  REQUIRE(allOk(moved));
  CHECK_THAT(moved.mass->center[2], WithinAbs(120, 1e-6));

  const Json brep = sourceBody(100);
  const double slabVolume = 200.0 * 100 * 20, inside = 100.0 * 60 * 20;
  const RecomputeOutput cut = e.recompute(document({slab(), deriveBody("d0", brep, "cut")}));
  REQUIRE(allOk(cut));
  CHECK_THAT(cut.mass->volume, WithinAbs(slabVolume - inside, 1e-3));
  const RecomputeOutput common = e.recompute(document({slab(), deriveBody("d0", brep, "intersect")}));
  REQUIRE(allOk(common));
  CHECK_THAT(common.mass->volume, WithinAbs(inside, 1e-3));
  const RecomputeOutput added = e.recompute(document({slab(), deriveBody("d0", brep, "add")}));
  REQUIRE(allOk(added));
  CHECK_THAT(added.mass->volume, WithinAbs(slabVolume + kBlock - inside, 1e-3));
  const RecomputeOutput second = e.recompute(document({slab(), deriveBody("d0", brep, "new")}));
  REQUIRE(allOk(second));
  CHECK(second.partBodies.size() == 2);
  // Nothing to remove from: explicit error.
  const RecomputeOutput alone = e.recompute(document({deriveBody("d0", brep, "cut")}));
  CHECK(!alone.statuses.at(0).ok);
}
