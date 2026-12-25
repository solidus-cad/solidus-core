// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Wrap: the closed regions of a sketch (text of the sketch, logo, contours) rolled onto a cylindrical or conical face
// without stretching, then embossed (material added on the air side) or engraved (removed) by a depth.
// The sketch plane must be parallel to the axis of the face. Cylinder: a point of the sketch at abscissa s (across the
// axis, to the right when looking at the sketch from its normal) and height t (along the axis) goes to the point of the
// cylinder at the angle s / R from the line facing the sketch, at the height t: lengths across the axis are kept as arc
// lengths. Straight lines of the sketch become lines of the (angle, height) space of the cylinder (helices).
// Cone: the sketch plane is taken as the development of the cone laid flat along its line facing the sketch, apex at
// the projection of the apex. A point at distance ρ from that apex and at the angle φ from the axis goes to the point
// of the cone at the slant distance ρ from its apex, at the angle φ / sin(half-angle) around the axis: lengths and
// angles of the sketch are kept on the cone (isometry); a text stays the same size, its lines follow circles of the cone.
// Other surfaces (free-form faces) are not supported: they cannot be developed without stretching.
// Faces: "<id>/wrap(<region key>).<k>" (rank in the solid of the region).
#include "part/features.hpp"
#include "part/surftools.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepLib.hxx>
#include <BRepTools.hxx>
#include <BRepTools_WireExplorer.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <Geom2dAPI_PointsToBSpline.hxx>
#include <Geom2d_BSplineCurve.hxx>
#include <Geom2d_TrimmedCurve.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <ShapeFix_Face.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Shell.hxx>
#include <gp_Ax3.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <vector>

namespace cad {
namespace {

constexpr double kPi = std::numbers::pi;

/// Cylinder or cone of the target face, with the frame of the wrap: origin on the axis (cylinder: facing the sketch;
/// cone: location of the cone), X toward the sketch.
struct Roll {
  gp_Pnt origin;
  gp_Dir axis, toward, right;
  /// Cylinder: radius; cone: radius of the circle through `origin` (reference radius).
  double radius = 0;
  bool cone = false;
  /// Cone: signed half-angle (positive when the radius grows along `axis`), apex.
  double semi = 0;
  gp_Pnt apex;
  /// The material is around the face (bore): the air side is toward the axis.
  bool inside = false;
};

/// Parameters (angle, height) on the cylinder, or (angle, distance along the line from the reference circle) on the
/// cone, of a point of the sketch plane.
gp_Pnt2d unrolled(const Roll& r, const gp_Pnt& p) {
  if (!r.cone) {
    const gp_Vec v(r.origin, p);
    return gp_Pnt2d(v.Dot(gp_Vec(r.right)) / r.radius, v.Dot(gp_Vec(r.axis)));
  }
  // Development: polar coordinates around the apex, the angle measured from the line facing the sketch.
  const double sigma = r.semi > 0 ? 1 : -1;
  const gp_Vec w(r.apex, p);
  const double x = w.Dot(gp_Vec(r.right)), y = sigma * w.Dot(gp_Vec(r.axis));
  const double rho = std::hypot(x, y);
  const double phi = std::atan2(x, y);
  return gp_Pnt2d(phi / std::sin(std::abs(r.semi)), sigma * rho - r.radius / std::sin(r.semi));
}

/// Surface of the wrap shifted toward the air by `shift` (same frame and parameters, so `unrolled` applies).
Handle(Geom_Surface) shiftedSurface(const Roll& r, double shift) {
  const gp_Ax3 frame(r.origin, r.axis, r.toward);
  if (!r.cone) return new Geom_CylindricalSurface(frame, r.radius + shift);
  // Parallel cone: same half-angle, radius changed by shift / cos(half-angle) at the reference circle.
  const double r0 = r.radius + shift / std::cos(r.semi);
  if (r0 <= 1e-6) throw FeatureError("Gravure plus profonde que le rayon du cylindre");
  return new Geom_ConicalSurface(frame, r.semi, r0);
}

/// Edge of the sketch carried onto the wrap surface `cyl` (same frame): exact line for a straight edge on a cylinder,
/// B-spline through sampled points otherwise.
TopoDS_Edge rolledEdge(const Roll& r, const Handle(Geom_Surface)& cyl, const TopoDS_Edge& e) {
  BRepAdaptor_Curve c(e);
  const double f = c.FirstParameter(), l = c.LastParameter();
  const bool forward = e.Orientation() != TopAbs_REVERSED;
  const gp_Pnt2d a = unrolled(r, c.Value(forward ? f : l));
  const gp_Pnt2d b = unrolled(r, c.Value(forward ? l : f));
  Handle(Geom2d_Curve) curve;
  if (c.GetType() == GeomAbs_Line && !r.cone) {
    if (a.Distance(b) < 1e-9) return {};
    curve = GCE2d_MakeSegment(a, b).Value();
  } else {
    const int n = 32;
    TColgp_Array1OfPnt2d pts(1, n + 1);
    for (int i = 0; i <= n; i++) {
      const double t = forward ? f + (l - f) * i / n : l - (l - f) * i / n;
      pts.SetValue(i + 1, unrolled(r, c.Value(t)));
    }
    curve = Geom2dAPI_PointsToBSpline(pts, 3, 8, GeomAbs_C2, 1e-6).Curve();
  }
  TopoDS_Edge out = BRepBuilderAPI_MakeEdge(curve, cyl, curve->FirstParameter(), curve->LastParameter()).Edge();
  BRepLib::BuildCurves3d(out, 1e-6);
  return out;
}

/// Wire of the sketch carried onto the cylinder, edges in their order around the wire.
TopoDS_Wire rolledWire(const Roll& r, const Handle(Geom_Surface)& cyl, const TopoDS_Wire& w) {
  BRepBuilderAPI_MakeWire mk;
  for (BRepTools_WireExplorer ex(w); ex.More(); ex.Next()) {
    const TopoDS_Edge e = rolledEdge(r, cyl, TopoDS::Edge(ex.Current().Oriented(ex.Orientation())));
    if (!e.IsNull()) mk.Add(e);
  }
  if (!mk.IsDone()) throw FeatureError("Un contour de l'esquisse n'a pas pu être enroulé");
  return mk.Wire();
}

/// Region of the sketch carried onto the wrap surface shifted by `shift` (outline and holes).
TopoDS_Face rolledFace(const Roll& r, double shift, const TopoDS_Face& region) {
  const Handle(Geom_Surface) cyl = shiftedSurface(r, shift);
  const TopoDS_Wire outer = BRepTools::OuterWire(region);
  BRepBuilderAPI_MakeFace mk(cyl, rolledWire(r, cyl, outer), true);
  for (TopExp_Explorer ex(region, TopAbs_WIRE); ex.More(); ex.Next())
    if (!ex.Current().IsSame(outer)) mk.Add(rolledWire(r, cyl, TopoDS::Wire(ex.Current())));
  if (!mk.IsDone()) throw FeatureError("Un contour de l'esquisse n'a pas pu être enroulé");
  ShapeFix_Face fix(mk.Face());
  fix.FixOrientation();
  fix.Perform();
  return fix.Face();
}

}  // namespace

FeatureOutput buildWrap(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps sur lequel enrouler");
  const SketchProfile& s = ctx.sketch("sketch");
  if (s.space) throw FeatureError("L'enroulement demande une esquisse plane");
  if (s.faces.empty()) throw FeatureError("L'esquisse ne contient aucun contour fermé");
  const std::vector<TopoDS_Shape> picked = resolveRefs(ctx.feature().refs, *prev, TopAbs_FACE, "face");
  if (picked.size() != 1) throw FeatureError("Choisissez la face cylindrique ou conique sur laquelle enrouler");
  const TopoDS_Face target = TopoDS::Face(picked.front());
  BRepAdaptor_Surface surf(target, false);
  if (surf.GetType() != GeomAbs_Cylinder && surf.GetType() != GeomAbs_Cone)
    throw FeatureError("L'enroulement se fait sur une face cylindrique ou conique");
  const double depth = ctx.positive("depth");
  const bool engrave = ctx.str("mode") == "engrave";

  Roll r;
  r.cone = surf.GetType() == GeomAbs_Cone;
  const gp_Ax1 axis = r.cone ? surf.Cone().Axis() : surf.Cylinder().Axis();
  r.axis = axis.Direction();
  const gp_Dir n = s.frame.Direction();
  if (std::abs(n.Dot(r.axis)) > 1e-3) throw FeatureError("Le plan de l'esquisse doit être parallèle à l'axe du cylindre");
  r.toward = gp_Dir(gp_Vec(n) - gp_Vec(r.axis) * n.Dot(r.axis));
  r.right = r.axis.Crossed(r.toward);
  const gp_Pnt a = axis.Location();
  if (r.cone) {
    const gp_Cone cone = surf.Cone();
    r.radius = cone.RefRadius();
    r.semi = cone.SemiAngle();
    r.apex = cone.Apex();
    r.origin = a;
  } else {
    r.radius = surf.Cylinder().Radius();
    // Origin: the point of the axis level with the origin of the sketch.
    r.origin = a.Translated(gp_Vec(r.axis) * gp_Vec(a, s.frame.Location()).Dot(gp_Vec(r.axis)));
  }
  {
    gp_Pnt2d uv;
    const gp_Pnt p = surf::innerPoint(target, &uv);
    const gp_Vec radial = gp_Vec(a, p) - gp_Vec(r.axis) * gp_Vec(a, p).Dot(gp_Vec(r.axis));
    r.inside = surf::normalAt(target, uv).Dot(radial) < 0;
  }
  if (!r.cone && engrave && depth >= r.radius && !r.inside) throw FeatureError("Gravure plus profonde que le rayon du cylindre");

  // Extent across the axis: at most one turn.
  double umin = 1e300, umax = -1e300;
  for (const TopoDS_Face& f : s.faces)
    for (TopExp_Explorer ex(f, TopAbs_VERTEX); ex.More(); ex.Next()) {
      const double u = unrolled(r, BRep_Tool::Pnt(TopoDS::Vertex(ex.Current()))).X();
      umin = std::min(umin, u);
      umax = std::max(umax, u);
    }
  if (umax - umin >= 2 * kPi - 1e-6) throw FeatureError("Le contour fait plus d'un tour du cylindre");

  // Outward = toward the air. Emboss: from just under the face out by the depth; engrave: from just above it, in.
  const double out = r.inside ? -1 : 1;
  const double eps = std::min(0.01, depth / 10);
  const double shift = out * (engrave ? eps : -eps);
  const double offset = (engrave ? -out : out) * (depth + eps);
  if (!r.cone && r.radius + shift + std::min(offset, 0.0) <= 1e-6) throw FeatureError("Gravure plus profonde que le rayon du cylindre");

  std::vector<TopoDS_Shape> solids;
  Body tool;
  for (size_t i = 0; i < s.faces.size(); i++) {
    const TopoDS_Face face = rolledFace(r, shift, s.faces[i]);
    TopoDS_Shell shell;
    BRep_Builder b;
    b.MakeShell(shell);
    b.Add(shell, face);
    // The offset follows the normal of the face (its orientation was fixed from the wire): signed against the radial.
    gp_Pnt2d uv;
    const gp_Pnt p = surf::innerPoint(face, &uv);
    const gp_Vec nf = surf::normalAt(face, uv);
    const gp_Vec radial = gp_Vec(r.origin, p) - gp_Vec(r.axis) * gp_Vec(r.origin, p).Dot(gp_Vec(r.axis));
    const double sign = nf.Dot(radial) >= 0 ? 1 : -1;
    const TopoDS_Shape solid = surf::thickSolid(shell, sign * offset);
    const std::string key = i < s.regionKeys.size() ? s.regionKeys[i] : std::to_string(i);
    nameByRank(ctx, tool.names, solid, "wrap(" + key + ")");
    solids.push_back(solid);
  }
  tool.shape = compoundOf(solids);
  return combine(ctx, std::move(tool), engrave);
}

}  // namespace cad
