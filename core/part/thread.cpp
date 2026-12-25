// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Thread on a cylindrical face, inside (tapped bore) or outside (shaft):
//   - cosmetic: the body is unchanged, the thread is an attribute of the feature (thin lines in the view and on the
//     drawing, ISO 6410), like the tapped holes;
//   - modeled: helical groove with the ISO 60° profile, swept along a helix around the axis of the face and removed
//     from the body. Outside: from the major diameter down to the minor one; inside: from the bore out to the major
//     diameter. Where the face ends on the air (shaft end, bore mouth), the groove runs out one pitch beyond it.
// `prepared` (computed by the client from the standard and the size, @solidus-cad/sdk threadSpec): major diameter and
// pitch. Faces of the groove: "<id>/thread.<k>" (rank in the swept tool).
#include "part/features.hpp"
#include "part/surftools.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepClass3d_SolidClassifier.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRep_Tool.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <gp_Ax3.hxx>
#include <gp_Lin2d.hxx>

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>

namespace cad {
namespace {

constexpr double kPi = std::numbers::pi;
const double kTan30 = std::tan(kPi / 6);

/// Cylindrical face to thread: axis (origin at the lowest end of the face along it), radius, length along the axis,
/// and the side of the material (inside: bore).
struct Bore {
  gp_Ax1 axis;
  double radius = 0;
  double length = 0;
  bool inside = false;
};

Bore boreOf(const TopoDS_Face& face) {
  BRepAdaptor_Surface s(face, false);
  if (s.GetType() != GeomAbs_Cylinder) throw FeatureError("Le filetage se pose sur une face cylindrique");
  const gp_Cylinder cyl = s.Cylinder();
  const gp_Ax1 ax = cyl.Axis();
  const gp_Dir d = ax.Direction();
  double lo = std::numeric_limits<double>::max(), hi = -lo;
  for (TopExp_Explorer ex(face, TopAbs_EDGE); ex.More(); ex.Next()) {
    const TopoDS_Edge& e = TopoDS::Edge(ex.Current());
    if (BRep_Tool::Degenerated(e)) continue;
    BRepAdaptor_Curve c(e);
    for (int i = 0; i <= 16; i++) {
      const double h = gp_Vec(ax.Location(), c.Value(c.FirstParameter() + (c.LastParameter() - c.FirstParameter()) * i / 16)).Dot(gp_Vec(d));
      lo = std::min(lo, h);
      hi = std::max(hi, h);
    }
  }
  if (!(hi - lo > 1e-6)) throw FeatureError("Face cylindrique sans longueur");
  Bore b;
  b.axis = gp_Ax1(ax.Location().Translated(gp_Vec(d) * lo), d);
  b.radius = cyl.Radius();
  b.length = hi - lo;
  // Normal of the face (outward from the material) toward the axis: the material is around, this is a bore.
  gp_Pnt2d uv;
  const gp_Pnt p = surf::innerPoint(face, &uv);
  const gp_Vec n = surf::normalAt(face, uv);
  const gp_Vec radial = gp_Vec(ax.Location(), p) - gp_Vec(d) * gp_Vec(ax.Location(), p).Dot(gp_Vec(d));
  b.inside = n.Dot(radial) < 0;
  return b;
}

/// Is the point outside the solid (in the air)?
bool inAir(const TopoDS_Shape& solid, const gp_Pnt& p) {
  BRepClass3d_SolidClassifier c(solid, p, 1e-6);
  return c.State() == TopAbs_OUT;
}

/// Radial depth of the groove of an external ISO thread (h3 = 0.61343 P) and of an internal one (H1 = 0.54127 P).
double threadDepth(bool inside, double pitch) { return (inside ? 0.54127 : 0.61343) * pitch; }

}  // namespace

FeatureOutput buildThread(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps à fileter");
  const std::vector<TopoDS_Shape> faces = resolveRefs(ctx.feature().refs, *prev, TopAbs_FACE, "face");
  if (faces.size() != 1) throw FeatureError("Choisissez la face cylindrique à fileter");
  const Bore bore = boreOf(TopoDS::Face(faces.front()));

  const Json& prepared = ctx.feature().prepared;
  if (!prepared.is_object() || !prepared.contains("major") || !prepared.contains("pitch"))
    throw FeatureError("Filetage inconnu ou invalide");
  const double major = prepared.at("major").get<double>();
  const double pitch = prepared.at("pitch").get<double>();
  if (!(major > 0) || !(pitch > 0) || pitch >= major / 2) throw FeatureError("Filetage inconnu ou invalide");
  const double R = major / 2;
  const double depth = threadDepth(bore.inside, pitch);
  // The face must be close to the thread: bore between the minor and the major diameters, shaft about the major one.
  if (bore.inside ? (bore.radius >= R - 1e-6 || bore.radius < R - 1.5 * depth) : (bore.radius <= R - depth || bore.radius > R + 0.25 * pitch))
    throw FeatureError(bore.inside ? "Le diamètre du perçage ne correspond pas à ce filetage (avant-trou attendu)"
                                   : "Le diamètre de la face ne correspond pas au diamètre nominal de ce filetage");

  // Extent of the thread along the axis, from the start end.
  const double full = bore.length;
  const double length = ctx.str("lengthMode") == "length" ? std::min(ctx.positive("length"), full) : full;
  // End on the air on each side (sampled just beyond the face, inside the groove).
  const double probeR = bore.inside ? (bore.radius + R) / 2 : R - depth / 2;
  const gp_Dir d = bore.axis.Direction();
  const gp_Dir x = gp_Dir(std::abs(d.Z()) < 0.9 ? gp_Vec(d).Crossed(gp_Vec(0, 0, 1)) : gp_Vec(d).Crossed(gp_Vec(1, 0, 0)));
  const auto probe = [&](double z) { return bore.axis.Location().Translated(gp_Vec(d) * z + gp_Vec(x) * probeR); };
  const bool openLow = inAir(prev->shape, probe(-0.05 * pitch - 1e-3));
  const bool openHigh = inAir(prev->shape, probe(full + 0.05 * pitch + 1e-3));
  // Start end: an open end (the low one by default), reversed by `reverse`.
  bool fromLow = openLow || !openHigh;
  if (ctx.str("reverse") == "yes") fromLow = !fromLow;
  const double z0 = fromLow ? 0 : full - length;
  const double z1 = fromLow ? length : full;

  if (ctx.str("mode") != "modeled") {
    // Cosmetic: same body, the thread lives in the feature (view, drawing, CAM, quoting).
    Body out;
    out.shape = prev->shape;
    out.names = prev->names;
    out.kind = prev->kind;
    return out;
  }

  // Groove extended by one pitch beyond the ends that open on the air.
  const double a = z0 - ((z0 < 1e-9 && openLow) ? pitch : 0);
  const double b = z1 + ((z1 > full - 1e-9 && openHigh) ? pitch : 0);
  // Profile in the half-plane (x, d): width w(r) between 60° flanks, P/8 at the bottom of the groove.
  const double eps = 0.05 * pitch;
  double rIn, rOut, wIn, wOut;
  if (bore.inside) {
    rIn = bore.radius - eps;   // inside the bore (air)
    rOut = R;                  // root of the internal thread, flat P/8
    wOut = pitch / 8;
    wIn = wOut + 2 * (rOut - rIn) * kTan30;
  } else {
    rIn = R - depth;           // root of the external thread, flat P/8
    rOut = R + eps;            // outside the shaft (air)
    wIn = pitch / 8;
    wOut = wIn + 2 * (rOut - rIn) * kTan30;
  }
  if (std::max(wIn, wOut) >= pitch * 0.98) throw FeatureError("Profil de filetage invalide");
  const double rMid = (rIn + rOut) / 2;
  const gp_Pnt o = bore.axis.Location().Translated(gp_Vec(d) * a);
  const auto at = [&](double r, double z) { return o.Translated(gp_Vec(x) * r + gp_Vec(d) * z); };
  BRepBuilderAPI_MakePolygon poly(at(rIn, -wIn / 2), at(rOut, -wOut / 2), at(rOut, wOut / 2), at(rIn, wIn / 2), true);
  const TopoDS_Wire profile = poly.Wire();

  // Helix of radius rMid starting in the plane of the profile: line (u = angle, v = height) on the cylinder.
  const Handle(Geom_CylindricalSurface) cyl = new Geom_CylindricalSurface(gp_Ax3(o, d, x), rMid);
  const double turns = (b - a) / pitch;
  const gp_Dir2d dir2(2 * kPi, pitch);
  const double len2 = turns * std::hypot(2 * kPi, pitch);
  const Handle(Geom2d_TrimmedCurve) seg = GCE2d_MakeSegment(gp_Lin2d(gp_Pnt2d(0, 0), dir2), 0, len2);
  TopoDS_Edge helix = BRepBuilderAPI_MakeEdge(seg, cyl).Edge();
  BRepLib::BuildCurves3d(helix, 1e-6, GeomAbs_C2, 14, 400);
  const TopoDS_Wire spine = BRepBuilderAPI_MakeWire(helix).Wire();

  BRepOffsetAPI_MakePipeShell pipe(spine);
  pipe.SetMode(d);  // binormal mode: the profile stays in a plane through the axis
  pipe.Add(profile);
  pipe.Build();
  if (!pipe.IsDone() || !pipe.MakeSolid()) throw FeatureError("Le balayage hélicoïdal du filetage a échoué");
  Body tool;
  tool.shape = pipe.Shape();
  if (surf::volumeOf(tool.shape) < 0) tool.shape.Reverse();
  nameByRank(ctx, tool.names, tool.shape, "thread");
  return combine(ctx, std::move(tool), true);
}

}  // namespace cad
