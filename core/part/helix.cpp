// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Helical sweep and spring.
//   - helixSweep: a section (circle perpendicular to the wire, possibly a tube, or the closed regions of a sketch that
//     contains the axis) swept along a helix: cylindrical, conical (taper angle) or flat spiral, right or left hand.
//     Axis: normal of a plane through a point of that plane (circle), or a line / the H or V axis of the profile
//     sketch (sketch: the profile lies in a plane through the axis, its radius is that of its centroid).
//   - spring: helical compression spring (wire diameter, outside diameter, free length, active coils), ends open,
//     closed (one coil at pitch ≈ wire diameter at each end) or closed and ground flat (cut by the end planes).
// The section follows the helix in binormal mode (fixed binormal = the axis, as the modeled thread of thread.cpp):
// a screw motion of the section, without twisting. Faces: "<id>/helix.<k>", "<id>/spring.<k>" (rank in the tool).
#include "part/features.hpp"
#include "part/surftools.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <GCE2d_MakeSegment.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <TColgp_HArray1OfPnt.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Lin2d.hxx>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <limits>
#include <numbers>
#include <string>
#include <utility>
#include <vector>

namespace cad {
namespace {

constexpr double kPi = std::numbers::pi;
/// Most turns of a helix (size of the spine and time of the sweep).
constexpr double kMaxTurns = 200;
/// Samples per turn of an interpolated spine (variable pitch, flat spiral).
constexpr int kSamplesPerTurn = 32;
/// Width (in turns) of the pitch change between two zones of a variable pitch (spring ends).
constexpr double kBlend = 0.25;

gp_XYZ xyz(const Json& j) { return gp_XYZ(j.at(0).get<double>(), j.at(1).get<double>(), j.at(2).get<double>()); }

std::string mm(double v) {
  char buf[32];
  std::snprintf(buf, sizeof buf, "%.3g", v);
  return buf;
}

enum class Shape { Cylinder, Cone, Spiral };

/// Helix around the Z axis of `frame`, starting on its X axis at radius `radius`.
/// `zones`: (turns, pitch) one after the other; pitch = advance along the axis per turn, or growth of the radius per
/// turn for a flat spiral. The pitch changes linearly over kBlend turns around each zone boundary.
struct HelixSpec {
  gp_Ax3 frame;
  double radius = 0;
  std::vector<std::pair<double, double>> zones;
  Shape shape = Shape::Cylinder;
  double taper = 0;  // radians, conical helix: the radius grows by tan(taper) per unit of height
  bool left = false;

  double turns() const {
    double n = 0;
    for (const auto& z : zones) n += z.first;
    return n;
  }
  /// Pitch at `t` turns from the start.
  double pitchAt(double t) const {
    double b = 0;
    for (size_t k = 0; k < zones.size(); k++) {
      const double end = b + zones[k].first;
      if (k + 1 < zones.size() && t > end - kBlend / 2 && t < end + kBlend / 2) {
        const double s = (t - (end - kBlend / 2)) / kBlend;
        return zones[k].second + (zones[k + 1].second - zones[k].second) * s;
      }
      if (t <= end || k + 1 == zones.size()) return zones[k].second;
      b = end;
    }
    return zones.back().second;
  }
};

/// Helix as a wire. Constant pitch on a cylinder or a cone: exact line in the (angle, generatrix) plane of the surface,
/// as the thread; otherwise curve interpolated through kSamplesPerTurn points per turn.
TopoDS_Wire helixWire(const HelixSpec& h) {
  const double n = h.turns();
  const double sign = h.left ? -1 : 1;
  const gp_Ax3& f = h.frame;
  if (h.zones.size() == 1 && h.shape != Shape::Spiral) {
    const double p = h.zones.front().second;
    Handle(Geom_Surface) surface;
    double dv = p;  // advance along the generatrix per turn
    if (h.shape == Shape::Cone && std::abs(h.taper) > 1e-9) {
      surface = new Geom_ConicalSurface(f, h.taper, h.radius);
      dv = p / std::cos(h.taper);
    } else {
      surface = new Geom_CylindricalSurface(f, h.radius);
    }
    const gp_Dir2d dir(sign * 2 * kPi, dv);
    const double len = n * std::hypot(2 * kPi, dv);
    const Handle(Geom2d_TrimmedCurve) seg = GCE2d_MakeSegment(gp_Lin2d(gp_Pnt2d(0, 0), dir), 0, len);
    TopoDS_Edge edge = BRepBuilderAPI_MakeEdge(seg, surface).Edge();
    BRepLib::BuildCurves3d(edge, 1e-6, GeomAbs_C2, 14, std::max(400, int(std::ceil(n * 4))));
    return BRepBuilderAPI_MakeWire(edge).Wire();
  }
  const int count = std::max(8, int(std::ceil(n * kSamplesPerTurn)));
  Handle(TColgp_HArray1OfPnt) pts = new TColgp_HArray1OfPnt(1, count + 1);
  double advance = 0, tPrev = 0;
  for (int i = 0; i <= count; i++) {
    const double t = n * i / count;
    // Pitch piecewise linear in t: trapezoids on sub-steps (exact on the zone and blend boundaries, multiples of 1/8 turn).
    if (i > 0) {
      constexpr int sub = 4;
      for (int k = 0; k < sub; k++) {
        const double a = tPrev + (t - tPrev) * k / sub, b = tPrev + (t - tPrev) * (k + 1) / sub;
        advance += (h.pitchAt(a) + h.pitchAt(b)) / 2 * (b - a);
      }
    }
    tPrev = t;
    const double z = h.shape == Shape::Spiral ? 0 : advance;
    const double r = h.shape == Shape::Spiral ? h.radius + advance : h.shape == Shape::Cone ? h.radius + z * std::tan(h.taper) : h.radius;
    const double a = sign * 2 * kPi * t;
    pts->SetValue(i + 1, f.Location().Translated(gp_Vec(f.XDirection()) * (r * std::cos(a)) + gp_Vec(f.YDirection()) * (r * std::sin(a)) +
                                                 gp_Vec(f.Direction()) * z));
  }
  GeomAPI_Interpolate interp(pts, false, 1e-7);
  interp.Perform();
  if (!interp.IsDone()) throw FeatureError("Construction de l'hélice impossible");
  return BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(interp.Curve()).Edge()).Wire();
}

/// Start point and unit tangent of the spine.
std::pair<gp_Pnt, gp_Dir> spineStart(const TopoDS_Wire& spine) {
  TopExp_Explorer ex(spine, TopAbs_EDGE);
  BRepAdaptor_Curve c(TopoDS::Edge(ex.Current()));
  gp_Pnt p;
  gp_Vec v;
  c.D1(c.FirstParameter(), p, v);
  return {p, gp_Dir(v)};
}

/// Solid swept by a closed wire along the spine, the binormal fixed on the axis (screw motion of the section).
TopoDS_Shape sweepWire(const TopoDS_Wire& spine, const gp_Dir& axis, const TopoDS_Wire& section) {
  BRepOffsetAPI_MakePipeShell pipe(spine);
  pipe.SetMode(axis);
  pipe.Add(section);
  pipe.Build();
  if (!pipe.IsDone() || !pipe.MakeSolid())
    throw FeatureError("Le balayage hélicoïdal a échoué (section trop grande pour le pas ou le diamètre ?)");
  TopoDS_Shape s = pipe.Shape();
  if (surf::volumeOf(s) < 0) s.Reverse();
  return s;
}

TopoDS_Shape cut(const TopoDS_Shape& a, const TopoDS_Shape& b) {
  BRepAlgoAPI_Cut op(a, b);
  if (!op.IsDone() || op.HasErrors()) throw FeatureError("Le balayage hélicoïdal a échoué (opération booléenne)");
  return op.Shape();
}

/// Circle of diameter `d` perpendicular to the spine at its start, swept; `inner` > 0: tube.
TopoDS_Shape circleSweep(const TopoDS_Wire& spine, const gp_Dir& axis, double d, double inner) {
  const auto [p, t] = spineStart(spine);
  const auto ring = [&](double dia) {
    return BRepBuilderAPI_MakeWire(BRepBuilderAPI_MakeEdge(gp_Circ(gp_Ax2(p, t), dia / 2)).Edge()).Wire();
  };
  TopoDS_Shape s = sweepWire(spine, axis, ring(d));
  if (inner > 0) s = cut(s, sweepWire(spine, axis, ring(inner)));
  return s;
}

/// Axis of the helix from a plane (`prepared.frame`) and a centre (cx, cy) in it; X: start direction, turned by the
/// start angle. The helix advances along the normal (reverse: the other way).
gp_Ax3 planeAxis(const BuildContext& ctx, double startAngle) {
  const Json& prepared = ctx.feature().prepared;
  const auto frame = prepared.find("frame");
  ctx.num("offset");
  if (frame == prepared.end()) throw FeatureError("Plan introuvable ou en erreur");
  const gp_Dir xDir(xyz(frame->at("xDir")));
  const gp_Dir yDir(xyz(frame->at("yDir")));
  gp_Dir n(xyz(frame->at("normal")));
  const gp_Pnt o = gp_Pnt(xyz(frame->at("origin"))).Translated(gp_Vec(xDir) * ctx.num("cx") + gp_Vec(yDir) * ctx.num("cy"));
  if (ctx.str("reverse") == "yes") n.Reverse();
  gp_Ax3 ax(o, n, xDir);
  ax.Rotate(gp_Ax1(o, n), startAngle);
  return ax;
}

/// Lead angle of a helix of pitch `p` at radius `r`: the section of a wire of diameter d perpendicular to the helix
/// spans d / cos(lead) along the axis.
double axialSpan(double d, double p, double r) { return d * std::hypot(1.0, p / (2 * kPi * r)); }

void checkTurns(double n) {
  if (!(n > 0.01)) throw FeatureError("Le nombre de tours doit être positif");
  if (n > kMaxTurns) throw FeatureError("Hélice limitée à " + std::to_string(int(kMaxTurns)) + " tours (" + mm(n) + " demandés)");
}

}  // namespace

FeatureOutput buildHelixSweep(const BuildContext& ctx) {
  const std::string shapeKey = ctx.str("shape");
  const Shape shape = shapeKey == "conical" ? Shape::Cone : shapeKey == "spiral" ? Shape::Spiral : Shape::Cylinder;
  const bool spiral = shape == Shape::Spiral;
  // Definition: two of pitch, height (spiral: growth of the radius) and turns.
  const std::string def = ctx.str("definition");
  double pitch, height, turns;
  if (def == "pitchTurns") {
    pitch = ctx.positive("pitch");
    turns = ctx.positive("turns");
    height = pitch * turns;
  } else if (def == "heightTurns") {
    height = ctx.positive("height");
    turns = ctx.positive("turns");
    pitch = height / turns;
  } else {
    pitch = ctx.positive("pitch");
    height = ctx.positive("height");
    turns = height / pitch;
  }
  checkTurns(turns);
  const double taper = shape == Shape::Cone ? ctx.num("taper") * kPi / 180 : 0;
  if (std::abs(taper) >= kPi / 3) throw FeatureError("L'angle de conicité doit rester entre -60° et 60°");
  const double startAngle = ctx.has("startAngle") ? ctx.num("startAngle") * kPi / 180 : 0;

  HelixSpec h;
  h.shape = shape;
  h.taper = taper;
  h.left = ctx.str("hand") == "left";
  h.zones = {{turns, pitch}};

  Body tool;
  if (ctx.str("section") == "sketch") {
    // Profile drawn in a plane through the axis: the helix passes through the centroid of its regions.
    const SketchProfile& s = ctx.sketch("sketch");
    if (s.faces.empty()) throw FeatureError("L'esquisse de section ne contient aucun contour fermé");
    gp_Ax1 axis = revolveAxis(ctx, s);
    if (ctx.str("reverse") == "yes") axis.Reverse();
    const gp_Pnt a0 = axis.Location();
    const gp_Vec d(axis.Direction());
    GProp_GProps props;
    for (const TopoDS_Face& f : s.faces) BRepGProp::SurfaceProperties(f, props);
    const gp_Pnt c = props.CentreOfMass();
    const double ac = gp_Vec(a0, c).Dot(d);
    const gp_Vec radial = gp_Vec(a0, c) - d * ac;
    if (radial.Magnitude() < 1e-6) throw FeatureError("Le profil doit être d'un seul côté de l'axe de l'hélice");
    const gp_Dir x(radial);
    // Extent of the profile along the axis and away from it.
    double amin = std::numeric_limits<double>::max(), amax = -amin, rmin = amin, rmax = -amin;
    for (const TopoDS_Face& f : s.faces)
      for (TopExp_Explorer ex(f, TopAbs_EDGE); ex.More(); ex.Next()) {
        BRepAdaptor_Curve cv(TopoDS::Edge(ex.Current()));
        for (int i = 0; i <= 32; i++) {
          const gp_Vec v(a0, cv.Value(cv.FirstParameter() + (cv.LastParameter() - cv.FirstParameter()) * i / 32));
          const double along = v.Dot(d);
          const double r = (v - d * along).Dot(gp_Vec(x));
          amin = std::min(amin, along);
          amax = std::max(amax, along);
          rmin = std::min(rmin, r);
          rmax = std::max(rmax, r);
        }
      }
    if (rmin <= 1e-6) throw FeatureError("Le profil coupe l'axe de l'hélice : placez-le d'un seul côté de l'axe");
    const double span = spiral ? rmax - rmin : amax - amin;
    if (span >= pitch)
      throw FeatureError("Le pas (" + mm(pitch) + " mm) doit dépasser la taille du profil " + (spiral ? "le long du rayon" : "le long de l'axe") +
                         " (" + mm(span) + " mm) : sinon les spires se recoupent");
    if (shape == Shape::Cone && rmin + height * std::tan(taper) <= 1e-6)
      throw FeatureError("La conicité fait passer le profil par l'axe : réduisez l'angle ou la hauteur");
    const double rc = gp_Vec(a0, c).Dot(gp_Vec(x));
    h.radius = rc;
    h.frame = gp_Ax3(a0.Translated(d * ac), axis.Direction(), x);
    const TopoDS_Wire spine = helixWire(h);
    std::vector<TopoDS_Shape> solids;
    for (const TopoDS_Face& f : s.faces) {
      const TopoDS_Wire outer = BRepTools::OuterWire(f);
      TopoDS_Shape region = sweepWire(spine, axis.Direction(), outer);
      for (TopExp_Explorer ex(f, TopAbs_WIRE); ex.More(); ex.Next())
        if (!ex.Current().IsSame(outer)) region = cut(region, sweepWire(spine, axis.Direction(), TopoDS::Wire(ex.Current())));
      solids.push_back(region);
    }
    tool.shape = solids.size() == 1 ? solids.front() : TopoDS_Shape(compoundOf(solids));
  } else {
    const double D = ctx.positive("diameter");
    const double d = ctx.positive("wire");
    const double inner = ctx.has("inner") ? ctx.num("inner") : 0;
    if (inner < 0 || inner >= d) throw FeatureError("Le diamètre intérieur doit être compris entre 0 et le diamètre de section");
    const double R = D / 2;
    if (R <= d / 2) throw FeatureError("Le diamètre de l'hélice doit dépasser le diamètre de section");
    if (spiral) {
      if (pitch <= d) throw FeatureError("Le pas de la spirale (" + mm(pitch) + " mm) doit dépasser le diamètre de section (" + mm(d) + " mm)");
    } else {
      const double rMin = shape == Shape::Cone ? std::min(R, R + height * std::tan(taper)) : R;
      if (rMin <= d / 2) throw FeatureError("La conicité fait passer la section par l'axe : réduisez l'angle ou la hauteur");
      const double span = axialSpan(d, pitch, rMin);
      if (span >= pitch)
        throw FeatureError("Le pas (" + mm(pitch) + " mm) doit dépasser l'encombrement de la section le long de l'axe (" + mm(span) +
                           " mm) : sinon les spires se recoupent");
    }
    h.radius = R;
    h.frame = planeAxis(ctx, startAngle);
    tool.shape = circleSweep(helixWire(h), h.frame.Direction(), d, inner);
  }
  nameByRank(ctx, tool.names, tool.shape, "helix");
  return combine(ctx, std::move(tool));
}

FeatureOutput buildSpring(const BuildContext& ctx) {
  const double d = ctx.positive("wire");
  const double Dout = ctx.positive("outerDiameter");
  const double L0 = ctx.positive("freeLength");
  const double na = ctx.positive("activeCoils");
  const std::string ends = ctx.str("ends");
  const double D = Dout - d;  // mean diameter (axis of the wire)
  if (D <= d) throw FeatureError("Le diamètre extérieur doit dépasser deux fois le diamètre du fil");
  const bool closed = ends == "closed" || ends == "closedGround";
  const bool ground = ends == "closedGround";
  // Closed coils: pitch just above the wire (2 % clearance), so that the swept solid does not touch itself.
  const double pc = 1.02 * axialSpan(d, d, D / 2);
  // Height of the wire axis: free length minus the wire (open, closed) or the free length itself (ground: cut flat).
  const double axisHeight = ground ? L0 : L0 - d;
  const double activeHeight = axisHeight - (closed ? 2 * pc : 0);
  const double p = activeHeight / na;
  if (!(p > 0) || axialSpan(d, p, D / 2) >= p)
    throw FeatureError("Longueur libre trop courte : le pas des spires actives (" + mm(p) + " mm) doit dépasser le diamètre du fil (" + mm(d) +
                       " mm)");
  checkTurns(na + (closed ? 2 : 0));

  HelixSpec h;
  h.radius = D / 2;
  h.left = ctx.str("hand") == "left";
  if (closed)
    h.zones = {{1, pc}, {na, p}, {1, pc}};
  else
    h.zones = {{na, p}};
  const double startAngle = ctx.has("startAngle") ? ctx.num("startAngle") * kPi / 180 : 0;
  gp_Ax3 frame = planeAxis(ctx, startAngle);
  // The wire rests on the plane: its axis starts half a wire above it (ground: on it, the half below is ground off).
  if (!ground) frame.Translate(gp_Vec(frame.Direction()) * (d / 2));
  h.frame = frame;

  Body tool;
  tool.shape = circleSweep(helixWire(h), frame.Direction(), d, 0);
  if (ground) {
    // Grinding: everything below the plane and above the free length goes.
    const double big = (Dout + d) * 2 + L0;
    const gp_Ax3 base = planeAxis(ctx, 0);
    const gp_Vec n(base.Direction()), xv(base.XDirection()), yv(base.YDirection());
    const gp_Pnt c = base.Location();
    const auto slab = [&](double z0) {
      const gp_Pnt corner = c.Translated(-xv * big - yv * big + n * z0);
      return BRepPrimAPI_MakeBox(gp_Ax2(corner, base.Direction(), base.XDirection()), 2 * big, 2 * big, big).Shape();
    };
    tool.shape = cut(cut(tool.shape, slab(-big)), slab(L0));
  }
  nameByRank(ctx, tool.names, tool.shape, "spring");
  return combine(ctx, std::move(tool));
}

}  // namespace cad
