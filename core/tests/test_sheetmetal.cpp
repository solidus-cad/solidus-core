// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Advanced sheet metal: hems, jogs, louvres, corner reliefs, sheet from a solid. Volumes of the folded body and of
// the flat pattern checked against the closed-form values (bend allowance BA = θ (R + K T)).
#include "part/features.hpp"
#include "tests/fixtures.hpp"

#include <catch_amalgamated.hpp>

#include <BRepBndLib.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <Bnd_Box.hxx>
#include <TopExp_Explorer.hxx>

#include <cmath>
#include <numbers>
#include <string>

using namespace cad;
using namespace cad::test;
using Catch::Matchers::WithinAbs;
using Catch::Matchers::WithinRel;

namespace {

constexpr double kPi = std::numbers::pi;

Json line(const char* a, const char* b) { return {{"type", "line"}, {"p1", a}, {"p2", b}}; }

Json xyFrame(double z = 0) { return {{"origin", {0, 0, z}}, {"xDir", {1, 0, 0}}, {"yDir", {0, 1, 0}}, {"normal", {0, 0, 1}}}; }

/// Rectangle (x0, y0)–(x1, y1) in the XY plane: closed region.
Json rectSketch(std::string id, double x0, double y0, double x1, double y1) {
  Json f = feature(std::move(id), "sketch", {});
  Json chain = Json::array();
  for (const char* c : {"l1", "l2", "l3", "l4"}) chain.push_back({{"id", c}, {"reversed", false}});
  f["sketch"] = {{"frame", xyFrame()},
                 {"points", {{"a", {x0, y0}}, {"b", {x1, y0}}, {"c", {x1, y1}}, {"d", {x0, y1}}}},
                 {"curves", {{"l1", line("a", "b")}, {"l2", line("b", "c")}, {"l3", line("c", "d")}, {"l4", line("d", "a")}}},
                 {"regions", Json::array({{{"outer", {{"reverse", false}, {"curves", chain}}}, {"holes", Json::array()}}})},
                 {"chains", Json::array()}};
  return f;
}

/// One open line (x0, y0)–(x1, y1) in the plane `frame`.
Json lineSketch(std::string id, double x0, double y0, double x1, double y1, Json frame) {
  Json f = feature(std::move(id), "sketch", {});
  f["sketch"] = {{"frame", std::move(frame)},
                 {"points", {{"a", {x0, y0}}, {"b", {x1, y1}}}},
                 {"curves", {{"l1", line("a", "b")}}},
                 {"regions", Json::array()},
                 {"segments", Json::array({{{"id", "l1"}, {"a", {x0, y0}}, {"b", {x1, y1}}}})},
                 {"chains", Json::array({Json::array({{{"id", "l1"}, {"reversed", false}}})})}};
  return f;
}

/// Flat sheet 100 × 60, T = 2, R = 2, K = 0.5, z 0..2.
Json plate() {
  return feature("base", "sheetBase", {{"sketch", "sk"}, {"thickness", 2.0}, {"radius", 2.0}, {"kFactor", 0.5}, {"depth", 50.0}, {"depthMode", "oneSide"}, {"reverse", "no"}});
}

Json edgeRef(double x, double y, double z, double size) { return {{"kind", "edge"}, {"p", {x, y, z}}, {"size", size}}; }

std::string errorOf(const RecomputeOutput& r, const std::string& id) {
  for (const FeatureStatus& s : r.statuses)
    if (s.id == id) return s.ok ? "" : s.error;
  return "?";
}

int solids(const TopoDS_Shape& s) {
  int n = 0;
  for (TopExp_Explorer ex(s, TopAbs_SOLID); ex.More(); ex.Next()) n++;
  return n;
}

/// Volume of the flattened body (flat pattern × thickness).
double flatVolume(Engine& e, Json doc) {
  doc["features"].push_back(feature("flat", "sheetFlat", {}));
  doc["rollback"] = doc["features"].size();
  const RecomputeOutput r = e.recompute(doc);
  REQUIRE(errorOf(r, "flat") == "");
  return r.mass->volume;
}

void checkBody(Engine& e) {
  REQUIRE(e.partShape(""));
  CHECK(BRepCheck_Analyzer(*e.partShape("")).IsValid());
  CHECK(solids(*e.partShape("")) == 1);
}

}  // namespace

TEST_CASE("sheet hem: closed, open and teardrop on the front edge", "[sheet][hem]") {
  Engine e;
  const double T = 2, K = 0.5, len = 100, L = 10;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  const double v0 = 100 * 60 * T;
  auto hem = [&](const char* type, double gap, double radius, const char* position = "outside") {
    Json f = feature("hem", "sheetHem", {{"hemType", type}, {"length", L}, {"gap", gap}, {"hemRadius", radius}, {"direction", "same"}, {"position", position}});
    f["refs"] = Json::array({edgeRef(50, 0, 2, 100)});
    return f;
  };
  SECTION("closed") {
    const Json doc = document({sk, plate(), hem("closed", 0, 0)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "hem") == "");
    checkBody(e);
    // Half ring of radii 0..T, plus the return.
    CHECK_THAT(r.mass->volume, WithinRel(v0 + kPi * T * T / 2 * len + L * T * len, 1e-4));
    // The return lies on the top face: z 2..4.
    CHECK_THAT(flatVolume(e, doc), WithinRel(v0 + (kPi * K * T + L) * T * len, 1e-4));
    const FlatPatternData f = e.flatPattern("");
    REQUIRE(f.bends.size() == 1);
    CHECK_THAT(f.bends[0].angle, WithinAbs(180, 1e-6));
  }
  SECTION("open") {
    const double gap = 3, R = gap / 2;
    const Json doc = document({sk, plate(), hem("open", gap, 0)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "hem") == "");
    checkBody(e);
    CHECK_THAT(r.mass->volume, WithinRel(v0 + kPi * ((R + T) * (R + T) - R * R) / 2 * len + L * T * len, 1e-4));
    CHECK_THAT(flatVolume(e, doc), WithinRel(v0 + (kPi * (R + K * T) + L) * T * len, 1e-4));
  }
  SECTION("inside: the curl stays within the original outline") {
    const Json doc = document({sk, plate(), hem("open", 3, 0, "inside")});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "hem") == "");
    checkBody(e);
    const double R = 1.5;
    // The sheet is shortened by R + T under the curl.
    CHECK_THAT(r.mass->volume, WithinRel(v0 - (R + T) * T * len + kPi * ((R + T) * (R + T) - R * R) / 2 * len + L * T * len, 1e-4));
  }
  SECTION("teardrop") {
    const double R = 3, gap = 0.5, beta = kPi / 6;
    const Json doc = document({sk, plate(), hem("teardrop", gap, R)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "hem") == "");
    checkBody(e);
    const double Lt = (R * (1 + std::cos(beta)) - gap) / std::sin(beta);
    CHECK_THAT(r.mass->volume, WithinRel(v0 + (kPi + beta) * ((R + T) * (R + T) - R * R) / 2 * len + Lt * T * len, 1e-4));
    CHECK_THAT(flatVolume(e, doc), WithinRel(v0 + ((kPi + beta) * (R + K * T) + Lt) * T * len, 1e-4));
    CHECK_THAT(e.flatPattern("").bends.at(0).angle, WithinAbs(210, 1e-6));
  }
  SECTION("errors") {
    CHECK(errorOf(e.recompute(document({sk, plate(), hem("open", 0, 0)})), "hem") == "Ourlet ouvert : le jeu doit être positif");
    Json noEdge = hem("closed", 0, 0);
    noEdge["refs"] = Json::array();
    CHECK(errorOf(e.recompute(document({sk, plate(), noEdge})), "hem") == "Désignez au moins une arête de la tôle");
  }
}

TEST_CASE("sheet jog: two opposite bends from a sketch line", "[sheet][jog]") {
  Engine e;
  const double T = 2, R = 2, K = 0.5, offset = 10;
  const double BA = kPi / 2 * (R + K * T), m = offset - (2 * R + T);
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  auto jog = [&](double h) {
    return feature("jog", "sheetJog", {{"sketch", "ln"}, {"offset", h}, {"angle", 90.0}, {"direction", "same"}, {"flip", "no"}});
  };
  const Json ln = lineSketch("ln", 50, -5, 50, 65, xyFrame(2));
  const Json doc = document({sk, plate(), ln, jog(offset)});
  const RecomputeOutput r = e.recompute(doc);
  REQUIRE(errorOf(r, "jog") == "");
  checkBody(e);
  CHECK_THAT(r.mass->volume, WithinRel((100 - 2 * BA - m) * 60 * T + 2 * kPi / 4 * ((R + T) * (R + T) - R * R) * 60 + m * T * 60, 1e-4));
  // The moving side is parallel to the fixed one, its top face `offset` higher.
  Bnd_Box box;
  BRepBndLib::Add(*e.partShape(""), box, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z1, WithinAbs(T + offset, 1e-3));
  CHECK_THAT(z0, WithinAbs(0, 1e-3));
  // Flat pattern: the plate itself, two bend lines in opposite directions.
  CHECK_THAT(flatVolume(e, doc), WithinRel(100 * 60 * T, 1e-6));
  const FlatPatternData f = e.flatPattern("");
  REQUIRE(f.bends.size() == 2);
  CHECK(f.bends[0].up != f.bends[1].up);
  CHECK_THAT(std::abs(f.bends[1].a.X() - f.bends[0].a.X()), WithinAbs(BA + m, 1e-6));
  CHECK(errorOf(e.recompute(document({sk, plate(), ln, jog(5)})), "jog") == "Décrochement : la hauteur est trop faible pour ce rayon et cette épaisseur");
}

TEST_CASE("sheet louvre: hood on a line, slit and hinge in the flat pattern", "[sheet][louvre]") {
  Engine e;
  const double T = 2, L = 40, W = 10, H = 4;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  const Json ln = lineSketch("ln", 30, 30, 70, 30, xyFrame(2));
  auto louvre = [&](double l) {
    return feature("lv", "sheetLouvre", {{"sketch", "ln"}, {"length", l}, {"width", W}, {"height", H}, {"direction", "same"}, {"flip", "no"}});
  };
  const Json doc = document({sk, plate(), ln, louvre(L)});
  const RecomputeOutput r = e.recompute(doc);
  REQUIRE(errorOf(r, "lv") == "");
  checkBody(e);
  // Window W × L removed; ramp (W T per unit length) and two end walls (trapezoid, minus the ramp section).
  const double ramp = W * T * L, ends = 2 * (W * (H + 2 * T) / 2 - W * T) * T;
  CHECK_THAT(r.mass->volume, WithinRel(100 * 60 * T - W * L * T + ramp + ends, 1e-4));
  Bnd_Box box;
  BRepBndLib::Add(*e.partShape(""), box, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(z1, WithinAbs(T + H, 1e-3));
  const FlatPatternData f = e.flatPattern("");
  REQUIRE(f.bends.size() == 1);
  CHECK_THAT(f.bends[0].angle, WithinAbs(std::atan2(H, W) * 180 / kPi, 1e-6));
  CHECK_THAT(std::hypot(f.bends[0].b.X() - f.bends[0].a.X(), f.bends[0].b.Y() - f.bends[0].a.Y()), WithinAbs(L, 1e-6));
  // The slit is a cut line of the outline, of length L, inside the plate.
  bool slit = false;
  for (size_t i = 0; i + 3 < f.outline.size(); i += 4) {
    const double len = std::hypot(f.outline[i + 2] - f.outline[i], f.outline[i + 3] - f.outline[i + 1]);
    if (std::abs(len - L) < 1e-3 && f.outline[i + 1] > 1 && f.outline[i + 1] < 59) slit = true;
  }
  CHECK(slit);
  CHECK_THAT(flatVolume(e, doc), WithinRel(100 * 60 * T, 1e-6));
  CHECK(errorOf(e.recompute(document({sk, plate(), lineSketch("ln", 80, 30, 120, 30, xyFrame(2)), louvre(L)})), "lv") ==
        "Persienne : la persienne dépasse de la partie plane de la tôle");
}

TEST_CASE("sheet corner relief: two edge flanges meeting at a corner", "[sheet][relief]") {
  Engine e;
  const double T = 2, R = 2, K = 0.5, Lf = 20, s = R + T;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  auto flanges = [&](const char* relief, double size) {
    Json f = feature("fl", "edgeFlange", {{"length", Lf}, {"angle", 90.0}, {"direction", "same"}, {"position", "materialInside"}, {"relief", "rect"},
                                          {"corner", "open"}, {"cornerRelief", relief}, {"cornerReliefSize", size}});
    f["refs"] = Json::array({edgeRef(50, 0, 2, 100), edgeRef(100, 30, 2, 60)});
    return f;
  };
  const double ringPerMm = kPi / 4 * ((R + T) * (R + T) - R * R), BA = kPi / 2 * (R + K * T);
  SECTION("tear: the flanges stop at the setback of the other one") {
    const Json doc = document({sk, plate(), flanges("tear", 0)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "fl") == "");
    checkBody(e);
    const double spans = (100 - s) + (60 - s);
    const double baseArea = 100 * 60 - spans * s - s * s;
    CHECK_THAT(r.mass->volume, WithinRel(baseArea * T + ringPerMm * spans + Lf * T * spans, 1e-4));
    CHECK_THAT(flatVolume(e, doc), WithinRel(baseArea * T + (BA + Lf) * T * spans, 1e-4));
  }
  SECTION("rectangular: square of setback + size") {
    const double d = 2, c = s + d;
    const Json doc = document({sk, plate(), flanges("rect", d)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "fl") == "");
    checkBody(e);
    const double spans = (100 - c) + (60 - c);
    const double baseArea = 100 * 60 - spans * s - c * c;
    CHECK_THAT(r.mass->volume, WithinRel(baseArea * T + ringPerMm * spans + Lf * T * spans, 1e-4));
    CHECK_THAT(flatVolume(e, doc), WithinRel(baseArea * T + (BA + Lf) * T * spans, 1e-4));
  }
  SECTION("round: a circle in the flat pattern") {
    const double d = 2, c = s + d;
    const Json doc = document({sk, plate(), flanges("round", d)});
    const RecomputeOutput r = e.recompute(doc);
    REQUIRE(errorOf(r, "fl") == "");
    checkBody(e);
    CHECK_FALSE(e.flatPattern("").circles.empty());
    // Strips of width s removed along both edges over their whole length, plus a quarter of the disc.
    const double spans = (100 - c) + (60 - c);
    const double baseArea = 100 * 60 - 160 * s + s * s - kPi * d * d / 4;
    CHECK_THAT(r.mass->volume, WithinRel(baseArea * T + ringPerMm * spans + Lf * T * spans, 1e-4));
    CHECK_THAT(flatVolume(e, doc), WithinRel(baseArea * T + (BA + Lf) * T * spans, 1e-4));
  }
}

TEST_CASE("sheet from a solid: shelled box unfolded", "[sheet][fromsolid]") {
  Engine e;
  const double T = 2, R = 2, K = 0.5, gap = 0.2, H = 40;
  Json shell = feature("sh", "shell", {{"thickness", T}, {"direction", "inside"}});
  shell["refs"] = Json::array({{{"kind", "face"}, {"p", {50, 30, 40}}, {"size", 6000}}});
  const Json conv = feature("sm", "sheetFromSolid", {{"radius", R}, {"kFactor", K}, {"gap", gap}});
  const Json doc = document({block(), shell, conv});
  const RecomputeOutput r = e.recompute(doc);
  REQUIRE(errorOf(r, "sm") == "");
  checkBody(e);
  const double s = R + T;
  const double base = (100 - 2 * s) * (60 - 2 * s) * T;
  const double bendLen = 2 * (100 - 2 * s) + 2 * (60 - 2 * s);
  const double widths = 2 * 100 + 2 * 60 - 4 * (T + gap);
  const double walls = widths * (H - s) * T;
  CHECK_THAT(r.mass->volume, WithinRel(base + kPi / 4 * ((R + T) * (R + T) - R * R) * bendLen + walls, 1e-4));
  // Outer faces kept: same bounding box as the box.
  Bnd_Box box;
  BRepBndLib::Add(*e.partShape(""), box, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  CHECK_THAT(x1 - x0, WithinAbs(100, 1e-3));
  CHECK_THAT(y1 - y0, WithinAbs(60, 1e-3));
  CHECK_THAT(z1 - z0, WithinAbs(H, 1e-3));
  CHECK_THAT(flatVolume(e, doc), WithinRel(base + kPi / 2 * (R + K * T) * T * bendLen + walls, 1e-4));
  CHECK(e.flatPattern("").bends.size() == 4);
  // A solid without constant thickness.
  CHECK(errorOf(e.recompute(document({block(), conv})), "sm") == "Tôle depuis un solide : il faut au moins deux parois d'épaisseur constante");
}

TEST_CASE("sheet hem: two adjacent edges are mitred at the corner", "[sheet][hem]") {
  Engine e;
  const double T = 2, K = 0.5, L = 10, g = 0.5;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  for (const char* position : {"outside", "inside"}) {
    for (const char* direction : {"same", "opposite"}) {
      INFO(position << " " << direction);
      Json hem = feature("hem", "sheetHem", {{"hemType", "open"}, {"length", L}, {"gap", 3.0}, {"direction", direction}, {"position", position}, {"miterGap", g}});
      hem["refs"] = Json::array({edgeRef(50, 0, 2, 100), edgeRef(100, 30, 2, 60)});
      const Json doc = document({sk, plate(), hem});
      const RecomputeOutput r = e.recompute(doc);
      REQUIRE(errorOf(r, "hem") == "");
      checkBody(e);
      const double R = 1.5, back = std::string(position) == "inside" ? R + T : 0;
      // Right angle: each bend stops at `back` + (g / 2) / sin 45°, each return narrows by 1 per unit of length.
      const double cut = back + g / 2 * std::sqrt(2.0), spans = 160 - 2 * cut;
      const double area = 100 * 60 - back * 160 + back * back;
      // No overlap: the volume of the folded body is the sum of its pieces.
      CHECK_THAT(r.mass->volume, WithinRel(area * T + kPi * ((R + T) * (R + T) - R * R) / 2 * spans + (spans * L - L * L) * T, 1e-4));
      CHECK_THAT(flatVolume(e, doc), WithinRel(area * T + kPi * (R + K * T) * T * spans + (spans * L - L * L) * T, 1e-4));
    }
  }
}

TEST_CASE("sheet hem: four edges, and a return that runs through a wall", "[sheet][hem]") {
  Engine e;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  auto hem = [&](double length) {
    Json h = feature("hem", "sheetHem", {{"hemType", "closed"}, {"length", length}, {"direction", "same"}, {"position", "inside"}});
    h["refs"] = Json::array({edgeRef(50, 0, 2, 100), edgeRef(100, 30, 2, 60), edgeRef(50, 60, 2, 100), edgeRef(0, 30, 2, 60)});
    return h;
  };
  REQUIRE(errorOf(e.recompute(document({sk, plate(), hem(10)})), "hem") == "");
  checkBody(e);
  CHECK(errorOf(e.recompute(document({sk, plate(), hem(40)})), "hem") == "Ourlet : le retour est trop long pour les coins de cette arête");
  // Flange on the back edge, hem on the front edge longer than the sheet: it meets the flange.
  Json fl = feature("fl", "edgeFlange", {{"length", 20.0}, {"angle", 90.0}, {"direction", "same"}});
  fl["refs"] = Json::array({edgeRef(50, 60, 2, 100)});
  Json one = feature("hem", "sheetHem", {{"hemType", "open"}, {"length", 70.0}, {"gap", 3.0}, {"direction", "same"}, {"position", "outside"}});
  one["refs"] = Json::array({edgeRef(50, 0, 2, 100)});
  CHECK(errorOf(e.recompute(document({sk, plate(), fl, one})), "hem") == "Ourlet : le retour traverse la pièce, réduisez sa longueur");
}

TEST_CASE("sheet louvre: kept by a later bend, on the fixed side and on the moving side", "[sheet][louvre]") {
  Engine e;
  const double T = 2, L = 20, W = 10, H = 4, R = 2, K = 0.5;
  const Json sk = rectSketch("sk", 0, 0, 100, 60);
  const double BA = kPi / 2 * (R + K * T), ends = 2 * (W * (H + 2 * T) / 2 - W * T) * T;
  const double bent = (100 - BA) * 60 * T + kPi / 4 * ((R + T) * (R + T) - R * R) * 60;
  const Json bendLine = lineSketch("bl", 50, -5, 50, 65, xyFrame(2));
  const Json bend = feature("bd", "sketchedBend", {{"sketch", "bl"}, {"angle", 90.0}, {"direction", "same"}, {"flip", "no"}});
  const Json lv = feature("lv", "sheetLouvre", {{"sketch", "ln"}, {"length", L}, {"width", W}, {"height", H}, {"direction", "same"}, {"flip", "no"}});
  for (double x : {10.0, 70.0}) {
    INFO("louvre at x = " << x);
    const RecomputeOutput r = e.recompute(document({sk, plate(), lineSketch("ln", x, 30, x + 20, 30, xyFrame(2)), lv, bendLine, bend}));
    REQUIRE(errorOf(r, "lv") == "");
    REQUIRE(errorOf(r, "bd") == "");
    checkBody(e);
    CHECK_THAT(r.mass->volume, WithinRel(bent + ends, 1e-4));
  }
  CHECK(errorOf(e.recompute(document({sk, plate(), lineSketch("ln", 40, 30, 60, 30, xyFrame(2)), lv, bendLine, bend})), "bd") ==
        "Pli sur ligne : la ligne traverse une persienne");
}
