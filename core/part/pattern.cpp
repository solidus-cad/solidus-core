// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mirror and patterns (linear, circular, on sketch points, along a curve, from a table): transformed copies of a feature's tool (or of the whole body), combined with the body
// using the operation of the original feature.
// Naming: face F of copy k is "<id>/copy<k>(F)" (k >= 1; the original keeps its names).
#include "part/features.hpp"
#include "part/meshbody.hpp"

#include <BRepAdaptor_CompCurve.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <Bnd_Box.hxx>
#include <GCPnts_AbscissaPoint.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Quaternion.hxx>
#include <gp_Trsf.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <optional>
#include <sstream>

namespace cad {
namespace {

/// Tool to repeat: that of a feature, or the whole body if no feature is chosen.
std::shared_ptr<const Tool> source(const BuildContext& ctx) {
  if (ctx.str("feature").empty()) {
    const Body* prev = ctx.prev();
    if (!prev) throw FeatureError("Aucun corps à répéter");
    return std::make_shared<const Tool>(Tool{prev->shape, prev->names, false});
  }
  return ctx.featureTool("feature");
}

/// Combines transformed copies of the source tool, with its operation (addition or removal).
Body repeat(const BuildContext& ctx, const std::vector<gp_Trsf>& copies) {
  const std::shared_ptr<const Tool> src = source(ctx);
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(src->shape, TopAbs_FACE, faces);
  std::vector<TopoDS_Shape> shapes;
  Body tool;
  // A mesh (whole mesh body repeated): its nodes are rewritten, a copy by BRepBuilderAPI_Transform would lose the move.
  const bool mesh = hasMeshFaces(src->shape);
  for (size_t k = 0; k < copies.size(); k++) {
    if (mesh) {
      Body source;
      source.shape = src->shape;
      shapes.push_back(transformMeshBody(source, copies[k]).shape);
      continue;
    }
    BRepBuilderAPI_Transform tr(src->shape, copies[k], true, false);
    shapes.push_back(tr.Shape());
    const std::string prefix = "copy" + std::to_string(k + 1) + "(";
    for (int i = 1; i <= faces.Extent(); i++)
      if (const std::string* n = src->names.face(faces(i))) tool.names.set(tr.ModifiedShape(faces(i)), ctx.name(prefix + *n + ")"));
  }
  tool.shape = compoundOf(shapes);
  return combine(ctx, std::move(tool), src->cut);
}

gp_Dir axis(const std::string& name, const gp_Dir& fallback) {
  if (name == "X") return gp::DX();
  if (name == "Y") return gp::DY();
  if (name == "Z") return gp::DZ();
  return fallback;
}

/// Rounds to the nearest value, like Math.round (halves toward +∞).
int count(const BuildContext& ctx, std::string_view key) {
  const int n = static_cast<int>(std::floor(ctx.num(key) + 0.5));
  if (n < 1 || n > 500) throw FeatureError("Le nombre d'occurrences doit être compris entre 1 et 500");
  return n;
}

/// Centre of the bounding box of the repeated tool (or of the whole body).
gp_Pnt sourceCentre(const BuildContext& ctx) {
  Bnd_Box box;
  BRepBndLib::Add(source(ctx)->shape, box);
  if (box.IsVoid()) throw FeatureError("Fonction à répéter vide");
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  return gp_Pnt((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
}

std::string mm(double v) {
  std::ostringstream o;
  o.precision(4);
  o << v;
  return o.str();
}

gp_XYZ xyz(const Json& j) { return gp_XYZ(j.at(0).get<double>(), j.at(1).get<double>(), j.at(2).get<double>()); }

}  // namespace

/// Mirror about a base or reference plane, offset by `offset`. The frame of the plane is resolved by the
/// client (reference planes: @solidus-cad/sdk) and received in `prepared.frame` = { origin, normal }.
FeatureOutput buildMirror(const BuildContext& ctx) {
  ctx.num("offset");
  const Json& prepared = ctx.feature().prepared;
  const auto frame = prepared.find("frame");
  if (frame == prepared.end()) throw FeatureError("Plan introuvable ou en erreur");
  gp_Trsf t;
  t.SetMirror(gp_Ax2(gp_Pnt(xyz(frame->at("origin"))), gp_Dir(xyz(frame->at("normal")))));
  return repeat(ctx, {t});
}

FeatureOutput buildLinearPattern(const BuildContext& ctx) {
  const gp_Vec d1 = gp_Vec(axis(ctx.str("direction"), gp::DX())) * (ctx.str("reverse") == "yes" ? -1 : 1);
  const int n1 = count(ctx, "count");
  const double s1 = ctx.num("spacing");
  const std::string second = ctx.str("direction2");
  const bool two = second == "X" || second == "Y" || second == "Z";
  const gp_Vec d2 = two ? gp_Vec(axis(second, gp::DX())) : gp_Vec(0, 0, 0);
  const int n2 = two ? count(ctx, "count2") : 1;
  const double s2 = two ? ctx.num("spacing2") : 0;
  std::vector<gp_Trsf> copies;
  for (int i = 0; i < n1; i++) {
    for (int j = 0; j < n2; j++) {
      if (i == 0 && j == 0) continue;
      gp_Trsf t;
      t.SetTranslation(d1 * (i * s1) + d2 * (j * s2));
      copies.push_back(t);
    }
  }
  if (copies.empty()) throw FeatureError("La matrice doit contenir au moins deux occurrences");
  return repeat(ctx, copies);
}

FeatureOutput buildCircularPattern(const BuildContext& ctx) {
  const gp_Dir ax = axis(ctx.str("axis"), gp::DZ());
  const int n = count(ctx, "count");
  if (n < 2) throw FeatureError("La matrice doit contenir au moins deux occurrences");
  const double total = ctx.num("angle");
  if (total <= 0 || total > 360) throw FeatureError("L'angle doit être compris entre 0 et 360°");
  // 360°: spread over the full turn; otherwise the last instance is at the given angle.
  const double step = (total >= 360 ? total / n : total / (n - 1)) * std::numbers::pi / 180;
  std::vector<gp_Trsf> copies;
  for (int k = 1; k < n; k++) {
    gp_Trsf t;
    t.SetRotation(gp_Ax1(gp::Origin(), ax), step * k);
    copies.push_back(t);
  }
  return repeat(ctx, copies);
}

/// Copies at each isolated point of a sketch, by translation from a reference point: centre of the feature projected
/// onto the sketch plane, first point of the sketch or origin of the sketch. A point at the reference is skipped
/// (the original is already there).
FeatureOutput buildSketchPattern(const BuildContext& ctx) {
  const SketchProfile& s = ctx.sketch("sketch");
  if (s.isolated.empty()) throw FeatureError("Placez des points isolés dans l'esquisse pour positionner les copies");
  if (s.isolated.size() > 500) throw FeatureError("Le nombre d'occurrences doit être compris entre 1 et 500");
  const std::string ref = ctx.str("reference");
  gp_Pnt base;
  if (ref == "first") base = s.toWorld(s.isolated.front().p);
  else if (ref == "origin") base = s.frame.Location();
  else {
    // Centre of the feature, brought back into the sketch plane: copies stay at the height of the original.
    const gp_Pnt c = sourceCentre(ctx);
    const gp_Vec n(s.frame.Direction());
    base = c.Translated(n * -gp_Vec(s.frame.Location(), c).Dot(n));
  }
  std::vector<gp_Trsf> copies;
  for (const SketchProfile::Point& pt : s.isolated) {
    const gp_Pnt p = s.toWorld(pt.p);
    if (p.Distance(base) < 1e-6) continue;
    gp_Trsf t;
    t.SetTranslation(gp_Vec(base, p));
    copies.push_back(t);
  }
  if (copies.empty()) throw FeatureError("Aucun point de l'esquisse ne diffère de la position d'origine");
  return repeat(ctx, copies);
}

/// Copies spread along the first chain of a sketch (2D or 3D): evenly over its length, or at a given pitch from
/// its start (or its end). The original is at the start of the curve; each copy is translated by the move of the
/// point of the curve, and turned like its tangent if the orientation follows the curve.
FeatureOutput buildCurvePattern(const BuildContext& ctx) {
  const SketchProfile& path = ctx.sketch("path");
  if (path.wires.empty()) throw FeatureError("L'esquisse ne contient aucune courbe à suivre");
  const BRepAdaptor_CompCurve c(path.wires.front());
  const double len = GCPnts_AbscissaPoint::Length(c);
  if (len < 1e-6) throw FeatureError("Courbe de longueur nulle");
  const int n = count(ctx, "count");
  if (n < 2) throw FeatureError("La répétition doit contenir au moins deux occurrences");
  const double u0 = c.FirstParameter();
  const double u1 = c.LastParameter();
  const bool closed = c.Value(u0).Distance(c.Value(u1)) < 1e-6;
  double step;
  if (ctx.str("spacingMode") == "pitch") {
    step = ctx.positive("spacing");
    if (step * (n - 1) > len + 1e-6)
      throw FeatureError("Les copies dépassent la courbe : " + std::to_string(n) + " occurrences au pas de " + mm(step) +
                         " mm demandent " + mm(step * (n - 1)) + " mm, la courbe en mesure " + mm(len));
  } else {
    // Closed curve: the last copy would land on the original, the turn is shared out in n.
    step = closed ? len / n : len / (n - 1);
  }
  const bool reverse = ctx.str("reverse") == "yes";
  const bool follow = ctx.str("orientation") == "tangent";
  auto at = [&](double s, gp_Pnt& p, gp_Vec& t) {
    s = std::clamp(s, 0.0, len);
    const double from = reverse ? len - s : s;
    double u = from <= 0 ? u0 : (from >= len ? u1 : u0);
    if (from > 0 && from < len) {
      GCPnts_AbscissaPoint ap(c, from, u0);
      if (!ap.IsDone()) throw FeatureError("Position sur la courbe introuvable");
      u = ap.Parameter();
    }
    c.D1(u, p, t);
    if (reverse) t.Reverse();
  };
  gp_Pnt p0;
  gp_Vec t0;
  at(0, p0, t0);
  std::vector<gp_Trsf> copies;
  for (int k = 1; k < n; k++) {
    gp_Pnt pk;
    gp_Vec tk;
    at(k * step, pk, tk);
    gp_Trsf t;
    if (follow && t0.Magnitude() > 1e-9 && tk.Magnitude() > 1e-9) {
      gp_Trsf rot;
      if (path.space) {
        rot.SetRotation(gp_Quaternion(t0, tk));
      } else {
        // Plane curve: turn about the sketch normal (also for a half turn, where the shortest rotation is undefined).
        const gp_Dir nz = path.frame.Direction();
        rot.SetRotation(gp_Ax1(gp::Origin(), nz), t0.AngleWithRef(tk, gp_Vec(nz)));
      }
      gp_Trsf toOrigin, toPoint;
      toOrigin.SetTranslation(gp_Vec(p0.XYZ()).Reversed());
      toPoint.SetTranslation(gp_Vec(pk.XYZ()));
      t = toPoint * rot * toOrigin;
    } else {
      t.SetTranslation(gp_Vec(p0, pk));
    }
    copies.push_back(t);
  }
  return repeat(ctx, copies);
}

/// Copies at the positions of a table (`prepared.tables.positions`: rows X, Y, Z and optionally an angle), entered by
/// hand or pasted from a spreadsheet. "relative": each row moves the original by (X, Y, Z); "absolute": each row is the
/// position of the copy's reference point, the centre of the original. The angle turns the copy about an axis parallel
/// to X, Y or Z through the centre of the original. A row that leaves the original in place is skipped.
FeatureOutput buildTablePattern(const BuildContext& ctx) {
  const std::vector<std::vector<double>> rows = paramTable(ctx, "positions");
  if (rows.empty()) throw FeatureError("Saisissez au moins une position dans le tableau");
  if (rows.size() > 500) throw FeatureError("Le nombre d'occurrences doit être compris entre 1 et 500");
  const bool absolute = ctx.str("reference") == "absolute";
  const gp_Dir ax = axis(ctx.str("axis"), gp::DZ());
  const gp_Pnt c = sourceCentre(ctx);
  std::vector<gp_Trsf> copies;
  for (size_t k = 0; k < rows.size(); k++) {
    const std::vector<double>& row = rows[k];
    const std::string line = "Tableau des positions, ligne " + std::to_string(k + 1);
    if (row.size() < 3) throw FeatureError(line + " : X, Y et Z sont nécessaires");
    for (size_t i = 0; i < row.size() && i < 4; i++)
      if (!std::isfinite(row[i])) throw FeatureError(line + " : valeur invalide");
    gp_Vec move(row[0], row[1], row[2]);
    if (absolute) move -= gp_Vec(c.XYZ());
    const double angle = row.size() > 3 ? row[3] * std::numbers::pi / 180 : 0;
    if (move.Magnitude() < 1e-9 && std::abs(angle) < 1e-12) continue;
    gp_Trsf rot, shift;
    rot.SetRotation(gp_Ax1(c, ax), angle);
    shift.SetTranslation(move);
    copies.push_back(shift * rot);
  }
  if (copies.empty()) throw FeatureError("Aucune ligne du tableau ne diffère de la position d'origine");
  return repeat(ctx, copies);
}

}  // namespace cad
