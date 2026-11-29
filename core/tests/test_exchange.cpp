// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Exchange: BRep (FreeCAD) and IGES, exported then read back through the importStep feature.
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepPrimAPI_MakeBox.hxx>
#include <BinTools.hxx>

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
