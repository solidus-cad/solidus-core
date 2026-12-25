// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Rib: a wall of constant thickness built from the open chains of a sketch and extended up to the body.
//   - direction "parallel": the material spreads in the sketch plane, from the line toward the body (gusset of a
//     bracket drawn on its mid-plane); the thickness is normal to the plane;
//   - direction "normal": the material goes along the sketch normal, from the plane toward the body (rib in the
//     bottom of a pocket, sketched on its top plane); the thickness is in the plane, across the line.
// Thickness on both sides of the line (default) or on one side ("flip" chooses which).
// The chains are extended at both ends along their tangents, swept far away, thickened, then the slab is cut by the
// body: the pieces of the slab that touch the sketch line and stay inside the box of the body form the rib. When the
// first direction tried escapes the body (nothing stops it), the opposite direction is tried.
// Naming: faces by rank, "<id>/rib.<k>" (the rib has a fixed topology for a given line and body).
#include "part/features.hpp"
#include "part/surftools.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>

#include <algorithm>
#include <cmath>
#include <vector>

namespace cad {
namespace {

/// Ordered edges of a wire, with their start and end points and tangents (orientation applied).
struct Ends {
  gp_Pnt start, end;
  gp_Vec startTangent, endTangent;
};

Ends endsOf(const TopoDS_Wire& w) {
  std::vector<TopoDS_Edge> edges;
  for (BRepTools_WireExplorer ex(w); ex.More(); ex.Next()) edges.push_back(ex.Current());
  if (edges.empty()) throw FeatureError("Ligne de nervure vide");
  auto at = [](const TopoDS_Edge& e, bool first, gp_Pnt& p, gp_Vec& t) {
    BRepAdaptor_Curve c(e);
    const bool rev = e.Orientation() == TopAbs_REVERSED;
    const bool atFirst = first != rev;
    c.D1(atFirst ? c.FirstParameter() : c.LastParameter(), p, t);
    if (rev) t.Reverse();
  };
  Ends out;
  at(edges.front(), true, out.start, out.startTangent);
  at(edges.back(), false, out.end, out.endTangent);
  if (out.startTangent.Magnitude() < 1e-12 || out.endTangent.Magnitude() < 1e-12) throw FeatureError("Ligne de nervure dégénérée");
  out.startTangent.Normalize();
  out.endTangent.Normalize();
  return out;
}

/// The chain extended by `length` at both ends, along its end tangents.
TopoDS_Wire extended(const TopoDS_Wire& w, const Ends& e, double length) {
  BRepBuilderAPI_MakeWire mk;
  mk.Add(BRepBuilderAPI_MakeEdge(e.start.Translated(-e.startTangent * length), e.start).Edge());
  for (BRepTools_WireExplorer ex(w); ex.More(); ex.Next()) mk.Add(ex.Current());
  mk.Add(BRepBuilderAPI_MakeEdge(e.end, e.end.Translated(e.endTangent * length)).Edge());
  if (!mk.IsDone()) throw FeatureError("Impossible de prolonger la ligne de nervure");
  return mk.Wire();
}

/// Sample points along the chains (ends excluded): the pieces of the rib are those that contain one of them.
std::vector<gp_Pnt> samples(const std::vector<TopoDS_Wire>& wires) {
  std::vector<gp_Pnt> out;
  for (const TopoDS_Wire& w : wires)
    for (TopExp_Explorer ex(w, TopAbs_EDGE); ex.More(); ex.Next()) {
      BRepAdaptor_Curve c(TopoDS::Edge(ex.Current()));
      const double u0 = c.FirstParameter(), u1 = c.LastParameter();
      for (int k = 1; k < 20; k++) out.push_back(c.Value(u0 + (u1 - u0) * k / 20.0));
    }
  return out;
}

Bnd_Box boxOf(const TopoDS_Shape& s) {
  Bnd_Box b;
  BRepBndLib::Add(s, b, false);
  return b;
}

bool inside(const Bnd_Box& small, const Bnd_Box& big) {
  double a[6], b[6];
  small.Get(a[0], a[1], a[2], a[3], a[4], a[5]);
  big.Get(b[0], b[1], b[2], b[3], b[4], b[5]);
  return a[0] >= b[0] && a[1] >= b[1] && a[2] >= b[2] && a[3] <= b[3] && a[4] <= b[4] && a[5] <= b[5];
}

/// Rib pieces for one sweep direction, or nothing if they escape the body.
std::vector<TopoDS_Shape> ribPieces(const Body& body, const std::vector<TopoDS_Wire>& wires, const std::vector<gp_Vec>& sweeps,
                                    double reach, double thickness, int side, const std::vector<gp_Pnt>& marks) {
  std::vector<TopoDS_Shape> slabs;
  for (size_t i = 0; i < wires.size(); i++) {
    const Ends e = endsOf(wires[i]);
    BRepPrimAPI_MakePrism sweep(extended(wires[i], e, reach), sweeps[i] * reach, false, true);
    if (!sweep.IsDone()) throw FeatureError("La nervure a échoué");
    TopoDS_Shell shell;
    BRep_Builder b;
    b.MakeShell(shell);
    for (TopExp_Explorer ex(sweep.Shape(), TopAbs_FACE); ex.More(); ex.Next()) b.Add(shell, ex.Current());
    // side 0: both sides of the line; ±1: one side.
    slabs.push_back(side == 0 ? surf::thickSolid(surf::offsetShell(shell, thickness / 2), -thickness) : surf::thickSolid(shell, side * thickness));
  }
  BRepAlgoAPI_Cut cut(compoundOf(slabs), body.shape);
  if (!cut.IsDone() || cut.HasErrors()) throw FeatureError("La nervure a échoué");
  Bnd_Box limit = boxOf(body.shape);
  limit.Enlarge(thickness + 1e-3);
  std::vector<TopoDS_Shape> kept;
  bool escapes = false;
  for (const TopoDS_Shape& piece : surf::solidsOf(cut.Shape())) {
    BRepClass3d_SolidClassifier cls(piece);
    const bool touches = std::any_of(marks.begin(), marks.end(), [&](const gp_Pnt& p) {
      cls.Perform(p, 1e-4);
      return cls.State() == TopAbs_IN || cls.State() == TopAbs_ON;
    });
    if (!touches) continue;
    if (inside(boxOf(piece), limit)) kept.push_back(piece);
    else escapes = true;
  }
  if (escapes && kept.empty()) return {};
  return kept;
}

}  // namespace

FeatureOutput buildRib(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev || prev->kind != BodyKind::Solid) throw FeatureError("La nervure s'appuie sur un corps solide : créez-le d'abord");
  const SketchProfile& s = ctx.sketch("sketch");
  if (s.space) throw FeatureError("La nervure demande une esquisse plane");
  if (s.wires.empty()) throw FeatureError("L'esquisse ne contient aucune ligne ouverte : tracez la ligne de la nervure");
  const double t = ctx.positive("thickness");
  const bool normal = ctx.str("direction") == "normal";
  const int side = ctx.str("sides") == "one" ? (ctx.str("flip") == "yes" ? -1 : 1) : 0;
  const gp_Dir n = s.frame.Direction();
  const Bnd_Box bodyBox = boxOf(prev->shape);
  double x0, y0, z0, x1, y1, z1;
  bodyBox.Get(x0, y0, z0, x1, y1, z1);
  const gp_Pnt centre((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const double reach = (std::max(bodyReach(prev, s.frame.Location()), 1.0) + t + 1) * 2;

  // Sweep direction of each chain, toward the body by default: the sketch normal, or the in-plane normal of the chord.
  std::vector<gp_Vec> sweeps;
  for (const TopoDS_Wire& w : s.wires) {
    const Ends e = endsOf(w);
    gp_Vec d;
    if (normal) {
      d = gp_Vec(n);
    } else {
      gp_Vec chord(e.start, e.end);
      if (chord.Magnitude() < 1e-9) chord = e.startTangent;
      d = gp_Vec(n).Crossed(chord);
      if (d.Magnitude() < 1e-12) throw FeatureError("Ligne de nervure dégénérée");
      d.Normalize();
    }
    const gp_Pnt mid((e.start.XYZ() + e.end.XYZ()) / 2);
    if (d.Dot(gp_Vec(mid, centre)) < 0) d.Reverse();
    if (ctx.str("reverse") == "yes") d.Reverse();
    sweeps.push_back(d);
  }
  const std::vector<gp_Pnt> marks = samples(s.wires);
  std::vector<TopoDS_Shape> pieces = ribPieces(*prev, s.wires, sweeps, reach, t, side, marks);
  if (pieces.empty()) {
    // Nothing stops the rib on this side: the opposite direction.
    for (gp_Vec& d : sweeps) d.Reverse();
    pieces = ribPieces(*prev, s.wires, sweeps, reach, t, side, marks);
  }
  if (pieces.empty()) throw FeatureError("La nervure ne rencontre pas le corps : rapprochez la ligne du corps ou changez de direction");
  Body tool;
  tool.shape = compoundOf(pieces);
  nameByRank(ctx, tool.names, tool.shape, "rib");
  return combine(ctx, std::move(tool));
}

}  // namespace cad
