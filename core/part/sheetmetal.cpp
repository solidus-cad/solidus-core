// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Sheet metal workbench: base sheet (closed outline or open profile), edge flanges, cuts, sketched bend, flattening.
// Model described in core/part/sheet.hpp.
// Naming (provisional, see core/NAMING.md): rebuilt sheet bodies are named by rank, "<id>/sheet(k)";
// the cut (sheetCut) goes through combine() and keeps the names.
#include "analysis/projection.hpp"
#include "part/features.hpp"
#include "part/sheet.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <ShapeFix_Face.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Iterator.hxx>

#include <algorithm>
#include <cmath>
#include <limits>
#include <numbers>
#include <optional>

namespace cad {
namespace {

using V = gp_XYZ;
using Rigid = gp_Trsf;
using Poly2 = std::vector<std::pair<double, double>>;
constexpr double kPi = std::numbers::pi;

/// Opposite of a vector (gp_XYZ has no unary minus).
V operator-(const V& a) { return a.Reversed(); }

V unit(const V& a) {
  const double l = a.Modulus();
  return l > 0 ? a / l : a;
}
V apply(const Rigid& m, V p) {
  m.Transforms(p);
  return p;
}
V applyDir(const Rigid& m, const V& d) { return gp_Vec(d).Transformed(m).XYZ(); }
Rigid compose(const Rigid& a, const Rigid& b) { return a.Multiplied(b); }  // a ∘ b
Rigid translation(const V& v) {
  Rigid t;
  t.SetTranslation(gp_Vec(v));
  return t;
}
/// Rotation of angle `a` around the axis (c, u).
Rigid rotation(const V& c, const V& u, double a) {
  Rigid t;
  t.SetRotation(gp_Ax1(gp_Pnt(c), gp_Dir(u)), a);
  return t;
}
/// Frame (axes u, w, n, origin o) → world.
Rigid frameOf(const V& u, const V& w, const V& n, const V& o) {
  Rigid t;
  t.SetValues(u.X(), w.X(), n.X(), o.X(), u.Y(), w.Y(), n.Y(), o.Y(), u.Z(), w.Z(), n.Z(), o.Z());
  return t;
}

TopoDS_Shape moved(const TopoDS_Shape& shape, const Rigid& m) { return BRepBuilderAPI_Transform(shape, m, true, false).Shape(); }

/// Planar face of a 3D polygon.
TopoDS_Face polygonFace(const std::vector<V>& pts) {
  BRepBuilderAPI_MakeWire mk;
  for (size_t i = 0; i < pts.size(); i++) mk.Add(BRepBuilderAPI_MakeEdge(gp_Pnt(pts[i]), gp_Pnt(pts[(i + 1) % pts.size()])).Edge());
  return BRepBuilderAPI_MakeFace(mk.Wire(), true).Face();
}

TopoDS_Shape prism(const TopoDS_Shape& face, const V& d) { return BRepPrimAPI_MakePrism(face, gp_Vec(d), false, true).Shape(); }

/// Parallelepiped with origin `o` and edges a, b, c.
TopoDS_Shape slab(const V& o, const V& a, const V& b, const V& c) { return prism(polygonFace({o, o + a, o + a + b, o + b}), c); }

enum class Op { Fuse, Cut, Common };

TopoDS_Shape boolean(Op op, const TopoDS_Shape& a, const TopoDS_Shape& b) {
  TopoDS_Shape r;
  bool done = false;
  if (op == Op::Fuse) {
    BRepAlgoAPI_Fuse algo(a, b);
    done = algo.IsDone();
    if (done) r = algo.Shape();
  } else if (op == Op::Cut) {
    BRepAlgoAPI_Cut algo(a, b);
    done = algo.IsDone();
    if (done) r = algo.Shape();
  } else {
    BRepAlgoAPI_Common algo(a, b);
    done = algo.IsDone();
    if (done) r = algo.Shape();
  }
  if (!done) throw FeatureError("Opération booléenne de tôlerie impossible");
  ShapeUpgrade_UnifySameDomain unify(r, true, true, false);
  unify.Build();
  return unify.Shape();
}

/// Fusion of adjoining pieces.
TopoDS_Shape fuseAll(const std::vector<TopoDS_Shape>& shapes) {
  if (shapes.empty()) throw FeatureError("Aucune géométrie de tôle");
  TopoDS_Shape acc = shapes.front();
  for (size_t i = 1; i < shapes.size(); i++) acc = boolean(Op::Fuse, acc, shapes[i]);
  return acc;
}

double volume(const TopoDS_Shape& s) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g, false, false, false);
  return g.Mass();
}

double distanceTo(const V& p, const TopoDS_Shape& s) {
  BRepExtrema_DistShapeShape d(BRepBuilderAPI_MakeVertex(gp_Pnt(p)).Vertex(), s);
  return d.IsDone() ? d.Value() : std::numeric_limits<double>::infinity();
}

/// True if a small cube (half-side `h`, axes u, w, n) centred at `c` lies in the material: non-zero common volume.
bool insideBody(const TopoDS_Shape& body, const V& c, double h, const V& u, const V& w, const V& n) {
  const TopoDS_Shape cube = slab(c - u * h - w * h - n * h, u * (2 * h), w * (2 * h), n * (2 * h));
  BRepAlgoAPI_Common common(body, cube);
  return common.IsDone() && volume(common.Shape()) > 4 * h * h * h;
}

double area2(const Poly2& pts) {
  double a = 0;
  for (size_t i = 0; i < pts.size(); i++) {
    const auto& [x1, y1] = pts[i];
    const auto& [x2, y2] = pts[(i + 1) % pts.size()];
    a += x1 * y2 - x2 * y1;
  }
  return a / 2;
}

/// Chains polylines (in any order and direction) into closed loops.
std::vector<Poly2> chainLoops(std::vector<Poly2> left, double tol) {
  auto same = [&](const std::pair<double, double>& p, const std::pair<double, double>& q) {
    return std::hypot(p.first - q.first, p.second - q.second) < tol;
  };
  std::erase_if(left, [](const Poly2& p) { return p.size() < 2; });
  std::vector<Poly2> loops;
  while (!left.empty()) {
    Poly2 loop = left.front();
    left.erase(left.begin());
    for (;;) {
      const auto end = loop.back();
      if (loop.size() > 2 && same(end, loop.front())) break;
      auto it = std::find_if(left.begin(), left.end(), [&](const Poly2& p) { return same(p.front(), end) || same(p.back(), end); });
      if (it == left.end()) break;
      Poly2 next = *it;
      left.erase(it);
      if (!same(next.front(), end)) std::reverse(next.begin(), next.end());
      loop.insert(loop.end(), next.begin() + 1, next.end());
    }
    if (same(loop.back(), loop.front())) loop.pop_back();
    loops.push_back(std::move(loop));
  }
  return loops;
}

/// Planar face of an outer outline and holes (coplanar 3D polygons); orientation of the holes corrected by ShapeFix.
TopoDS_Face polygonFaceWithHoles(const std::vector<V>& outer, const std::vector<std::vector<V>>& holes) {
  auto wire = [](const std::vector<V>& pts) {
    BRepBuilderAPI_MakeWire mk;
    for (size_t i = 0; i < pts.size(); i++) {
      const gp_Pnt a(pts[i]), b(pts[(i + 1) % pts.size()]);
      if (a.Distance(b) > 1e-9) mk.Add(BRepBuilderAPI_MakeEdge(a, b).Edge());
    }
    return mk.Wire();
  };
  BRepBuilderAPI_MakeFace mk(wire(outer), true);
  for (const auto& h : holes) mk.Add(wire(h));
  ShapeFix_Face fix(mk.Face());
  fix.Perform();
  return fix.Face();
}

/// Geometry of a bend: centre, signed angle and zone description.
struct BendGeo {
  V center;
  double alpha;
  ZoneGeo geo;
};

BendGeo zoneGeo(const SheetState& s, const V& q, const V& u, double len, const V& w, const V& n, double angle, bool up,
                const Rigid& parent, double radius = -1) {
  // `radius` < 0: bend radius of the sheet (a hem has its own radius).
  const double T = s.thickness, R = radius >= 0 ? radius : s.radius, K = s.k;
  const double sgn = u.Crossed(w).Dot(n) > 0 ? 1 : -1;
  const V center = up ? q + n * R : q - n * (T + R);
  const double alpha = (up ? 1 : -1) * sgn * angle;
  ZoneGeo g;
  g.c = center;
  g.axis = alpha >= 0 ? u : -u;
  g.r0 = unit(q - center);
  g.q = q;
  g.u = u;
  g.w = w;
  g.n = n;
  g.len = len;
  g.angle = angle;
  g.neutral = R + K * T;
  // Neutral fibre: at K·T from the inner face (face of q if the bend rises, opposite face otherwise).
  g.depth = up ? K * T : T - K * T;
  g.toFlat = parent.Inverted();
  return {center, alpha, g};
}

/// Geometry of a zone after a rigid motion `m` of the folded part.
ZoneGeo movedGeo(const ZoneGeo& g, const Rigid& m) {
  ZoneGeo out = g;
  out.c = apply(m, g.c);
  out.q = apply(m, g.q);
  out.axis = applyDir(m, g.axis);
  out.r0 = applyDir(m, g.r0);
  out.u = applyDir(m, g.u);
  out.w = applyDir(m, g.w);
  out.n = applyDir(m, g.n);
  out.toFlat = compose(g.toFlat, m.Inverted());
  return out;
}

/// Bent sector: revolution of the end section of the plate.
TopoDS_Shape bendSector(const V& q, const V& u, double len, const V& n, double T, const V& center, double alpha) {
  const TopoDS_Face section = polygonFace({q, q + u * len, q + u * len - n * T, q - n * T});
  return BRepPrimAPI_MakeRevol(section, gp_Ax1(gp_Pnt(center), gp_Dir(alpha >= 0 ? u : -u)), std::abs(alpha), false).Shape();
}

/**
 * Cut of a bent zone brought back into the flat pattern: the part of the neutral fibre (cylinder of radius R + K·T)
 * inside the tool is unrolled (abscissa = angle × neutral radius, position along the axis kept), then extruded
 * through the whole thickness, limited to the flat band of the bend.
 */
std::optional<TopoDS_Shape> unrolledCut(const SheetState& s, const ZoneGeo& g, const TopoDS_Shape& tool) {
  const double T = s.thickness;
  const V p0 = g.c + g.r0 * g.neutral;
  const TopoDS_Edge edge = BRepBuilderAPI_MakeEdge(gp_Pnt(p0), gp_Pnt(p0 + g.u * g.len)).Edge();
  const TopoDS_Shape neutral = BRepPrimAPI_MakeRevol(edge, gp_Ax1(gp_Pnt(g.c), gp_Dir(g.axis)), g.angle, false).Shape();
  const TopoDS_Shape inside = BRepAlgoAPI_Common(neutral, tool).Shape();
  // Point on the neutral cylinder → (position along the edge, unrolled length).
  auto unroll = [&](const V& x) {
    const V v = x - g.c;
    const double along = v.Dot(g.u) - (g.q - g.c).Dot(g.u);
    const double axial = v.Dot(g.axis);
    const V radial = v - g.axis * axial;
    double phi = std::atan2(g.r0.Crossed(radial).Dot(g.axis), g.r0.Dot(radial));
    if (phi < -1e-9) phi += 2 * kPi;
    return std::make_pair(along, phi * g.neutral);
  };
  std::vector<std::vector<Poly2>> loopsOfFaces;
  for (TopExp_Explorer fx(inside, TopAbs_FACE); fx.More(); fx.Next()) {
    std::vector<Poly2> polylines;
    for (TopExp_Explorer ex(fx.Current(), TopAbs_EDGE); ex.More(); ex.Next()) {
      const BRepAdaptor_Curve ad(TopoDS::Edge(ex.Current()));
      const double u0 = ad.FirstParameter(), u1 = ad.LastParameter();
      const int count = ad.GetType() == GeomAbs_Line ? 1 : 32;
      Poly2 pts;
      for (int i = 0; i <= count; i++) pts.push_back(unroll(ad.Value(u0 + (u1 - u0) * i / count).XYZ()));
      polylines.push_back(std::move(pts));
    }
    loopsOfFaces.push_back(chainLoops(std::move(polylines), std::max(T * 1e-3, 1e-5)));
  }
  // Planar faces in the "unfolded" folded frame (extension of the original plate), then flat pattern.
  const double eps = std::max(T * 0.01, 1e-3);
  auto to3 = [&](const std::pair<double, double>& p) { return apply(g.toFlat, g.q + g.u * p.first + g.w * p.second + g.n * eps); };
  const V thick = applyDir(g.toFlat, g.n * -(T + 2 * eps));
  std::vector<TopoDS_Shape> prisms;
  for (std::vector<Poly2>& loops : loopsOfFaces) {
    std::erase_if(loops, [](const Poly2& l) { return l.size() < 3 || std::abs(area2(l)) <= 1e-9; });
    if (loops.empty()) continue;
    std::sort(loops.begin(), loops.end(), [](const Poly2& a, const Poly2& b) { return std::abs(area2(a)) > std::abs(area2(b)); });
    auto map3 = [&](const Poly2& l) {
      std::vector<V> out;
      for (const auto& p : l) out.push_back(to3(p));
      return out;
    };
    std::vector<std::vector<V>> holes;
    for (size_t i = 1; i < loops.size(); i++) holes.push_back(map3(loops[i]));
    prisms.push_back(prism(polygonFaceWithHoles(map3(loops[0]), holes), thick));
  }
  if (prisms.empty()) return std::nullopt;
  return fuseAll(prisms);
}

/**
 * Removes `tool` (folded frame) from the plates: each removed part is brought back into the flat pattern by the
 * inverse transform of its plate. The bent zones are only cut in the folded state, then carried over unrolled into
 * the flat pattern.
 */
void cutSheet(SheetState& s, const TopoDS_Shape& tool) {
  for (SheetState::Plate& p : s.plates) {
    const TopoDS_Shape common = boolean(Op::Common, moved(p.flat, p.fold), tool);
    if (volume(common) <= 1e-9) continue;
    const TopoDS_Shape back = moved(common, p.fold.Inverted());
    s.flat = boolean(Op::Cut, s.flat, back);
    p.flat = boolean(Op::Cut, p.flat, back);
  }
  for (SheetState::Zone& z : s.zones) {
    if (volume(boolean(Op::Common, z.folded, tool)) <= 1e-9) continue;
    z.folded = boolean(Op::Cut, z.folded, tool);
    const std::optional<TopoDS_Shape> flatTool = unrolledCut(s, z.geo, tool);
    if (!flatTool) continue;
    s.flat = boolean(Op::Cut, s.flat, *flatTool);
    z.flat = boolean(Op::Cut, z.flat, *flatTool);
  }
  for (SheetState::Form& f : s.forms) {
    const TopoDS_Shape back = moved(tool, f.fold.Inverted());
    if (volume(boolean(Op::Common, f.solid, back)) > 1e-9) f.solid = boolean(Op::Cut, f.solid, back);
  }
}

/// Folded body rebuilt from the plates, the bent zones and the stamped forms.
TopoDS_Shape foldedBody(const SheetState& s) {
  std::vector<TopoDS_Shape> parts;
  for (const auto& p : s.plates) parts.push_back(moved(p.flat, p.fold));
  for (const auto& z : s.zones) parts.push_back(z.folded);
  TopoDS_Shape body = fuseAll(parts);
  for (const auto& f : s.forms) body = boolean(Op::Fuse, boolean(Op::Cut, body, moved(f.window, f.fold)), moved(f.solid, f.fold));
  return body;
}

/// Extent of a shape along the axes (u, w, n) of a frame of origin `o`.
std::optional<std::pair<V, V>> extentIn(const TopoDS_Shape& shape, const V& o, const V& u, const V& w, const V& n) {
  Bnd_Box box;
  BRepBndLib::Add(moved(shape, frameOf(u, w, n, o).Inverted()), box, false);
  if (box.IsVoid()) return std::nullopt;
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  return std::make_pair(V(x0, y0, z0), V(x1, y1, z1));
}

V centroid(const TopoDS_Shape& shape) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(shape, g, false, false, false);
  return g.CentreOfMass().XYZ();
}

TopoDS_Shape cylinder(const V& base, const V& axis, double r, double h) {
  return BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(base), gp_Dir(axis)), r, h).Shape();
}

struct Params {
  double thickness, radius, k;
};

Params sheetParams(const BuildContext& ctx) {
  const double k = ctx.num("kFactor");
  if (k < 0 || k > 1) throw FeatureError("Le facteur K doit être compris entre 0 et 1");
  const double radius = ctx.num("radius");
  if (radius < 0) throw FeatureError("Le rayon de pliage ne peut pas être négatif");
  return {ctx.positive("thickness"), radius, k};
}

/// Edge of a plate: origin `q` on the face with normal `n`, direction `u` (length `len`), `w` outward.
struct EdgeFrame {
  V q, u;
  double len;
  V w, n;
};

struct BendResult {
  TopoDS_Shape foldedBend;
  std::optional<TopoDS_Shape> foldedPlate;
  TopoDS_Shape flatBend;
  std::optional<TopoDS_Shape> flatPlate;
  Rigid fold;
  ZoneGeo geo;
};

/**
 * Bend from an edge of a plate. "up": the bend turns toward `n` (the face carrying the edge is inside the bend).
 * `ext`: extension of the plate (not of the bend) before the start and after the end of the edge (corner closure).
 * `taper`: narrowing of the plate at its start and at its end, per unit of length (mitred hems).
 */
BendResult bendFrom(SheetState& s, const Rigid& parent, const EdgeFrame& e, double angle, bool up, double length,
                    std::pair<double, double> ext = {0, 0}, double radius = -1, std::pair<double, double> taper = {0, 0}) {
  const double T = s.thickness, R = radius >= 0 ? radius : s.radius, K = s.k;
  const double BA = angle * (R + K * T);
  const BendGeo bg = zoneGeo(s, e.q, e.u, e.len, e.w, e.n, angle, up, parent, radius);
  BendResult r;
  r.foldedBend = bendSector(e.q, e.u, e.len, e.n, T, bg.center, bg.alpha);
  const Rigid toFlat = parent.Inverted();
  const V thick = e.n * -T;
  r.flatBend = moved(slab(e.q, e.u * e.len, e.w * BA, thick), toFlat);
  r.fold = compose(rotation(bg.center, e.u, bg.alpha), compose(translation(e.w * -BA), parent));
  if (length > 1e-6) {
    if (e.len + ext.first + ext.second <= 1e-6) throw FeatureError("Fermeture de coin : bord trop court");
    const V p0 = e.q + e.w * BA - e.u * ext.first, p1 = e.q + e.w * BA + e.u * (e.len + ext.second);
    const TopoDS_Shape plate = prism(
        polygonFace({p0, p1, p1 + e.w * length - e.u * (taper.second * length), p0 + e.w * length + e.u * (taper.first * length)}), thick);
    r.flatPlate = moved(plate, toFlat);
    r.foldedPlate = moved(*r.flatPlate, r.fold);
  }
  r.geo = bg.geo;
  // Bend line: middle of the flat bend. Direction seen from above the flat pattern (frame normal).
  const V a = apply(toFlat, e.q + e.w * (BA / 2));
  const V b = apply(toFlat, e.q + e.u * e.len + e.w * (BA / 2));
  const V nFlat = applyDir(toFlat, e.n);
  s.bends.push_back({a, b, angle * 180 / kPi, nFlat.Dot(s.n) > 0 ? up : !up});
  return r;
}

/// Adds a bend and the plate that follows it to the body and to the flat pattern.
void addBend(SheetState& s, const BendResult& r, std::vector<TopoDS_Shape>& folded) {
  folded.push_back(r.foldedBend);
  if (r.foldedPlate) folded.push_back(*r.foldedPlate);
  // Piece-by-piece fusion: a compound of adjoining solids is not a valid boolean argument.
  s.flat = r.flatPlate ? fuseAll({s.flat, r.flatBend, *r.flatPlate}) : fuseAll({s.flat, r.flatBend});
  s.zones.push_back({r.flatBend, r.foldedBend, r.geo});
  if (r.flatPlate) s.plates.push_back({*r.flatPlate, r.fold});
}

/// Adds an elementary piece (bend, plate), its faces named by rank under the role `role`.
void addPiece(const BuildContext& ctx, std::vector<Body>& parts, const TopoDS_Shape& shape, const std::string& role) {
  Body b;
  b.shape = shape;
  nameByRank(ctx, b.names, shape, role);
  parts.push_back(std::move(b));
}

/// Faces left without a name (unexpected case): named by rank, so that the whole body is named.
void nameMissing(const BuildContext& ctx, Body& body, const std::string& role) {
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(body.shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++)
    if (!body.names.face(faces(i))) body.names.set(faces(i), ctx.name(role + "(" + std::to_string(i) + ")"));
}

/// Sheet body rebuilt from the state (sketched bend, flattening): named by rank, with the sheet state.
Body sheetBody(const BuildContext& ctx, const TopoDS_Shape& shape, SheetState s, std::shared_ptr<const Tool> tool = nullptr) {
  Body out;
  out.shape = shape;
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) out.names.set(faces(i), ctx.name("sheet(" + std::to_string(i) + ")"));
  out.sheet = std::make_shared<const SheetState>(std::move(s));
  out.tool = std::move(tool);
  return out;
}

/// Straight edge of the top or bottom of a flat part of the sheet: plate (fold), face normal `n` (outward of the face
/// carrying the edge), direction `u`, outward direction `w` (out of the material), end points `a`, `b`.
struct PlateEdge {
  Rigid fold;
  V a, b, u, w, n;
  double len;
};

PlateEdge plateEdge(const SheetState& s, const Body& prev, const TopoDS_Shape& edge, double tol, const char* what) {
  const double T = s.thickness;
  const BRepAdaptor_Curve ad(TopoDS::Edge(edge));
  if (ad.GetType() != GeomAbs_Line) throw FeatureError(std::string(what) + " : choisissez une arête droite");
  const V a = ad.Value(ad.FirstParameter()).XYZ();
  const V b = ad.Value(ad.LastParameter()).XYZ();
  const V u = unit(b - a);
  const V m = (a + b) * 0.5;
  for (const auto& p : s.plates) {
    const V mid = apply(p.fold, s.mid);
    const V nrm = applyDir(p.fold, s.n);
    const double h = (m - mid).Dot(nrm);
    if (std::abs(std::abs(h) - T / 2) > tol || std::abs(u.Dot(nrm)) > 1e-6) continue;
    if (distanceTo(m, moved(p.flat, p.fold)) > tol) continue;
    const V n = nrm * (h > 0 ? 1 : -1);
    V w = unit(u.Crossed(n));
    if (insideBody(prev.shape, m - n * (T / 2) + w * (T / 2), T / 4, u, w, n)) w = -w;
    return {p.fold, a, b, u, w, n, (b - a).Modulus()};
  }
  throw FeatureError(std::string(what) + " : choisissez une arête du dessus ou du dessous d'une partie plane de la tôle");
}

}  // namespace

/// Base sheet: closed outline extruded by the thickness, or open profile bent and extruded.
FeatureOutput buildSheetBase(const BuildContext& ctx) {
  if (ctx.sheet()) throw FeatureError("La pièce a déjà une tôle de base (une seule tôle par pièce)");
  const Params params = sheetParams(ctx);
  const double T = params.thickness;
  const SketchProfile& sk = ctx.sketch("sketch");
  const bool reverse = ctx.str("reverse") == "yes";
  const V origin = sk.frame.Location().XYZ();
  const V n = sk.frame.Direction().XYZ();
  SheetState s;
  s.thickness = T;
  s.radius = params.radius;
  s.k = params.k;

  if (!sk.faces.empty()) {
    // Flat sheet: the outline (with its holes) extruded by the thickness.
    const V dir = n * (reverse ? -T : T);
    std::vector<TopoDS_Shape> faces(sk.faces.begin(), sk.faces.end());
    BRepPrimAPI_MakePrism mk(compoundOf(faces), gp_Vec(dir), false, true);
    Body tool;
    tool.shape = mk.Shape();
    // As for an extrusion: side face from the curve C "side(C)", faces of the region R "bottom(R)", "top(R)".
    for (size_t i = 0; i < sk.faces.size(); i++) {
      for (TopExp_Explorer ex(sk.faces[i], TopAbs_EDGE); ex.More(); ex.Next()) {
        const auto curve = sk.edgeCurves.find(ex.Current());
        if (curve == sk.edgeCurves.end()) continue;
        for (const TopoDS_Shape& f : mk.Generated(ex.Current()))
          if (f.ShapeType() == TopAbs_FACE) tool.names.set(f, ctx.name("side(" + curve->second + ")"));
      }
      const TopoDS_Shape bottom = mk.FirstShape(sk.faces[i]);
      const TopoDS_Shape top = mk.LastShape(sk.faces[i]);
      if (!bottom.IsNull()) tool.names.set(bottom, ctx.name("bottom(" + sk.regionKeys[i] + ")"));
      if (!top.IsNull()) tool.names.set(top, ctx.name("top(" + sk.regionKeys[i] + ")"));
    }
    nameMissing(ctx, tool, "sheet");
    s.origin = origin;
    s.x = sk.frame.XDirection().XYZ();
    s.y = sk.frame.YDirection().XYZ();
    s.n = n;
    s.mid = origin + dir * 0.5;
    s.plates.push_back({tool.shape, Rigid()});
    s.flat = tool.shape;
    Body out = combine(ctx, std::move(tool), false);
    out.sheet = std::make_shared<const SheetState>(std::move(s));
    return out;
  }

  // Sheet from profile: the polyline is a face of the sheet; the thickness is on one side, the depth along
  // the normal of the sketch.
  if (sk.polyline.empty())
    throw FeatureError("Esquisse vide : dessinez un contour fermé (tôle plane) ou une ligne brisée ouverte (tôle selon profil)");
  if (!sk.polylineLinesOnly)
    throw FeatureError("Tôle selon profil : seules les lignes sont prises en charge (les plis sont créés aux angles)");
  std::vector<V> pts;
  for (const gp_Pnt2d& p : sk.polyline) pts.push_back(sk.toWorld(p).XYZ());
  const double depth = ctx.positive("depth");
  const V u = n;
  // Symmetric extrusion: the depth is split on both sides of the sketch plane.
  if (ctx.str("depthMode") == "symmetric")
    for (V& p : pts) p -= u * (depth / 2);
  std::vector<V> dirs;
  std::vector<double> lens;
  for (size_t i = 1; i < pts.size(); i++) {
    dirs.push_back(unit(pts[i] - pts[i - 1]));
    lens.push_back((pts[i] - pts[i - 1]).Modulus());
  }
  auto side = [&](const V& d) { return unit(u.Crossed(d)) * (reverse ? -1 : 1); };  // side of the material
  struct Turn {
    double angle;
    bool up;
    double setback;
  };
  std::vector<Turn> turns;
  for (size_t i = 1; i < dirs.size(); i++) {
    const V& prev = dirs[i - 1];
    const V& d = dirs[i];
    const double angle = std::acos(std::clamp(prev.Dot(d), -1.0, 1.0));
    if (angle < 1e-6) throw FeatureError("Deux segments consécutifs sont alignés : fusionnez-les");
    if (angle > kPi - 1e-3) throw FeatureError("Pli à 180° impossible");
    const V nOut = -side(prev);
    const bool up = d.Dot(nOut) > 0;
    turns.push_back({angle, up, (up ? params.radius : params.radius + T) * std::tan(angle / 2)});
  }
  const V s0 = side(dirs[0]);
  const V x = dirs[0];
  s.origin = pts[0];
  s.x = x;
  s.y = s0.Crossed(x);
  s.n = s0;
  s.mid = pts[0] + s0 * (T / 2);
  auto straight = [&](size_t i) {
    return lens[i] - (i > 0 ? turns[i - 1].setback : 0) - (i < turns.size() ? turns[i].setback : 0);
  };
  for (size_t i = 0; i < lens.size(); i++)
    if (straight(i) < -1e-6) throw FeatureError("Segment " + std::to_string(i + 1) + " trop court pour les rayons de pliage");
  const TopoDS_Shape first = slab(pts[0], u * depth, x * straight(0), s0 * T);
  s.flat = first;
  s.plates.push_back({first, Rigid()});
  std::vector<TopoDS_Shape> folded{first};
  // Pieces named by rank along the profile: plate i "plate(i).k", bend i "bend(i).k".
  std::vector<Body> parts(1);
  parts[0].shape = first;
  nameByRank(ctx, parts[0].names, first, "plate(0)");
  Rigid parent;
  for (size_t i = 1; i + 1 < pts.size(); i++) {
    const Turn& t = turns[i - 1];
    const V& d = dirs[i - 1];
    const BendResult r = bendFrom(s, parent, {pts[i] - d * t.setback, u, depth, d, -side(d)}, t.angle, t.up, std::max(straight(i), 0.0));
    parent = r.fold;
    addBend(s, r, folded);
    addPiece(ctx, parts, r.foldedBend, "bend(" + std::to_string(i) + ")");
    if (r.foldedPlate) addPiece(ctx, parts, *r.foldedPlate, "plate(" + std::to_string(i) + ")");
  }
  std::vector<const Body*> ptrs;
  for (const Body& b : parts) ptrs.push_back(&b);
  Body tool = booleanNamed(ctx, ptrs, false, "sheet");
  nameMissing(ctx, tool, "sheet");
  Body out = combine(ctx, std::move(tool), false);
  out.sheet = std::make_shared<const SheetState>(std::move(s));
  return out;
}

/// Edge flange on one or more straight edges of the top or bottom of the sheet.
FeatureOutput buildEdgeFlange(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!ctx.sheet() || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (ctx.sheet()->flattened) throw FeatureError("La tôle est mise à plat : placez le bord tombé avant la mise à plat");
  if (!hasRefs(ctx, TopAbs_EDGE)) throw FeatureError("Désignez au moins une arête de la tôle");
  // Length: typed, or « up to a vertex » (group "upToVertex"): each flange stops at the height of the vertex along
  // its own direction, read again at each recomputation; the side of the bend is the one the vertex is on.
  const bool toVertex = ctx.str("lengthMode") == "upToVertex";
  std::optional<V> target;
  if (toVertex) {
    const std::vector<GroupRef> picked = resolveGroup(ctx, TopAbs_VERTEX, "upToVertex");
    if (picked.empty()) throw FeatureError("Choisissez le sommet d'arrivée");
    target = BRep_Tool::Pnt(TopoDS::Vertex(picked.front().shape)).XYZ();
  }
  const double length = toVertex ? 0 : ctx.positive("length");
  const double deg = ctx.num("angle");
  if (deg <= 0 || deg >= 180) throw FeatureError("L'angle doit être compris entre 0 et 180° (exclus)");
  const double angle = deg * kPi / 180;
  const bool upParam = ctx.str("direction") != "opposite";
  const double T = ctx.sheet()->thickness;
  const double R = ctx.sheet()->radius;
  // Position of the bend relative to the edge: bend outside (the sheet is not shortened), material inside
  // (outer face of the flange in line with the edge) or outside (inner face in line with the edge).
  std::string position = ctx.str("position");
  if (position.empty()) position = "bendOutside";
  const double setback = position == "materialInside" ? R + T : position == "materialOutside" ? R : 0;
  const double offStart = ctx.str("offsetStart").empty() ? 0 : ctx.num("offsetStart");
  const double offEnd = ctx.str("offsetEnd").empty() ? 0 : ctx.num("offsetEnd");
  if (offStart < 0 || offEnd < 0) throw FeatureError("Les retraits ne peuvent pas être négatifs");
  std::string relief = ctx.str("relief");
  if (relief.empty()) relief = "rect";
  std::string corner = ctx.str("corner");
  if (corner.empty()) corner = "open";
  if (corner != "open" && std::abs(deg - 90) > 1e-6) throw FeatureError("Fermeture de coin : seulement pour des bords à 90°");
  // Corner relief between two designated edges meeting at an open corner: "tear" (the flanges stop at the setback of
  // the other one, the corner square under the bends is removed), "rect" (square of setback + size), "round" (edge
  // strips up to the bends and disc of radius `size` centred on the corner of the bend lines). The flanges are shortened accordingly.
  std::string cornerRelief = ctx.str("cornerRelief");
  if (cornerRelief.empty() || corner != "open") cornerRelief = "none";
  const double reliefSize = ctx.str("cornerReliefSize").empty() ? T : ctx.num("cornerReliefSize");
  if (reliefSize < 0) throw FeatureError("La taille du dégagement d'angle ne peut pas être négative");
  const double tol = std::max(refTolerance(prev), T * 0.02);
  const std::vector<TopoDS_Shape> edges = resolveRefs(ctx, *prev, TopAbs_EDGE);
  SheetState s = *ctx.sheet();
  std::vector<TopoDS_Shape> folded;
  // Named body: the removals and the addition of the flanges go through booleans with history (names kept).
  Body body = *prev;
  body.tool = nullptr;
  body.sheet = nullptr;
  // Flange pieces named by the designated edge (topological name in the previous body): "bend(A).k", "flange(A).k".
  std::vector<Body> parts;
  TopTools_IndexedMapOfShape prevEdges;
  TopExp::MapShapes(prev->shape, TopAbs_EDGE, prevEdges);
  const std::vector<std::string> prevEdgeNames = prev->names.edgeNames(prev->shape);
  auto edgeKey = [&](size_t k) {
    const int i = prevEdges.FindIndex(edges[k]);
    return i > 0 && size_t(i) <= prevEdgeNames.size() ? prevEdgeNames[size_t(i) - 1] : "e" + std::to_string(k);
  };

  // End points of the edges, to locate the corners (two designated edges that touch).
  std::vector<std::array<V, 2>> ends;
  for (const TopoDS_Shape& edge : edges) {
    const BRepAdaptor_Curve ad(TopoDS::Edge(edge));
    ends.push_back({ad.Value(ad.FirstParameter()).XYZ(), ad.Value(ad.LastParameter()).XYZ()});
  }
  // Extension of each plate at its ends: overlap (the first edge covers the second) or butt
  // (each up to the mid-thickness of the other).
  std::vector<std::array<double, 2>> ext(edges.size(), {0, 0});
  if (corner != "open") {
    for (size_t i = 0; i < edges.size(); i++)
      for (size_t j = i + 1; j < edges.size(); j++)
        for (int ei = 0; ei < 2; ei++)
          for (int ej = 0; ej < 2; ej++) {
            if ((ends[i][ei] - ends[j][ej]).Modulus() >= tol) continue;
            ext[i][ei] = corner == "overlap" ? R + T - setback : R + T / 2 - setback;
            ext[j][ej] = corner == "overlap" ? R - setback : R + T / 2 - setback;
          }
  }
  std::vector<std::array<double, 2>> shorten(edges.size(), {0, 0});
  if (cornerRelief != "none") {
    std::vector<TopoDS_Shape> reliefCuts;
    const double eps = std::max(T * 0.01, 1e-3);
    for (size_t i = 0; i < edges.size(); i++)
      for (size_t j = i + 1; j < edges.size(); j++)
        for (int ei = 0; ei < 2; ei++)
          for (int ej = 0; ej < 2; ej++) {
            if ((ends[i][ei] - ends[j][ej]).Modulus() >= tol) continue;
            if ((ei == 0 ? offStart : offEnd) > 1e-6 || (ej == 0 ? offStart : offEnd) > 1e-6) continue;
            const PlateEdge pi = plateEdge(s, *prev, edges[i], tol, "Bord tombé");
            const PlateEdge pj = plateEdge(s, *prev, edges[j], tol, "Bord tombé");
            if (pi.n.Dot(pj.n) < 1 - 1e-6) continue;
            const V c = ends[i][ei], n = pi.n;
            const V da = ei == 0 ? pi.u : -pi.u, db = ej == 0 ? pj.u : -pj.u;
            const double cut = setback + (cornerRelief == "tear" ? 0 : reliefSize);
            shorten[i][ei] = shorten[j][ej] = cut;
            const V thick = n * -(T + 2 * eps);
            if (cornerRelief == "round" && setback > 1e-6) {
              // Edge strips up to the start of the bends: nothing left standing out beside the disc.
              reliefCuts.push_back(slab(c + n * eps, da * cut, db * setback, thick));
              reliefCuts.push_back(slab(c + n * eps, da * setback, db * cut, thick));
            } else {
              const double square = cornerRelief == "rect" ? cut : setback;
              if (square > 1e-6) reliefCuts.push_back(slab(c + n * eps, da * square, db * square, thick));
            }
            if (cornerRelief == "round" && reliefSize > 1e-6)
              reliefCuts.push_back(cylinder(c + (da + db) * setback + n * eps, -n, reliefSize, T + 2 * eps));
          }
    for (const TopoDS_Shape& c : reliefCuts) {
      cutSheet(s, c);
      Body cut;
      cut.shape = c;
      body = booleanNamed(ctx, {&body, &cut}, true, "cornerRelief");
    }
  }
  for (size_t k = 0; k < edges.size(); k++) {
    const BRepAdaptor_Curve ad(TopoDS::Edge(edges[k]));
    const V a = ad.Value(ad.FirstParameter()).XYZ();
    const V b = ad.Value(ad.LastParameter()).XYZ();
    if (ad.GetType() != GeomAbs_Line) throw FeatureError("Bord tombé : choisissez une arête droite");
    const V u = unit(b - a);
    const double len = (b - a).Modulus();
    const V m = (a + b) * 0.5;
    // Plate carrying the edge: the edge lies on its upper or lower face, parallel to its plane.
    std::optional<std::pair<Rigid, V>> found;
    for (const auto& p : s.plates) {
      const V mid = apply(p.fold, s.mid);
      const V nrm = applyDir(p.fold, s.n);
      const double h = (m - mid).Dot(nrm);
      if (std::abs(std::abs(h) - T / 2) > tol || std::abs(u.Dot(nrm)) > 1e-6) continue;
      if (distanceTo(m, moved(p.flat, p.fold)) > tol) continue;
      found = std::make_pair(p.fold, nrm * (h > 0 ? 1 : -1));
      break;
    }
    if (!found) throw FeatureError("Bord tombé : choisissez une arête du dessus ou du dessous d'une partie plane de la tôle");
    const V n = found->second;
    V w = unit(u.Crossed(n));
    // `w` must point out of the material: the point just beyond the edge, at mid-thickness, is outside the body.
    if (insideBody(prev->shape, m - n * (T / 2) + w * (T / 2), T / 4, u, w, n)) w = -w;
    const double span = len - offStart - offEnd - shorten[k][0] - shorten[k][1];
    if (span <= 1e-6) throw FeatureError("Les retraits sont plus longs que l'arête");
    const double eps = std::max(T * 0.01, 1e-3);
    const V start = a + u * (offStart + shorten[k][0]);
    std::vector<TopoDS_Shape> cuts;
    // Shortening of the plate under the flange (material inside / outside).
    if (setback > 0) cuts.push_back(slab(start - w * setback + n * eps, u * span, w * (setback + eps), n * -(T + 2 * eps)));
    // Bend reliefs at the ends of a flange shorter than the edge: width T, depth R + T.
    if (relief != "none") {
      const double depth = setback + R + T;
      struct End {
        V at, dir;
        double room;
      };
      std::vector<End> reliefs;
      if (offStart > 1e-6) reliefs.push_back({start, -u, offStart});
      if (offEnd > 1e-6) reliefs.push_back({start + u * span, u, offEnd});
      for (const End& e : reliefs) {
        const double w0 = std::min(T, e.room);
        const double straightPart = relief == "round" ? depth - w0 / 2 : depth;
        cuts.push_back(slab(e.at - w * straightPart + n * eps, e.dir * w0, w * (straightPart + eps), n * -(T + 2 * eps)));
        if (relief == "round") {
          const V c = e.at + e.dir * (w0 / 2) - w * straightPart;
          cuts.push_back(cylinder(c + n * eps, -n, w0 / 2, T + 2 * eps));
        }
      }
    }
    // Removals (shortening, reliefs) before the addition of the flange: they do not touch the new bend.
    for (const TopoDS_Shape& c : cuts) {
      cutSheet(s, c);
      Body cut;
      cut.shape = c;
      body = booleanNamed(ctx, {&body, &cut}, true, "relief");
    }
    // Straight length « up to a vertex »: from the end of the bend along the direction of the flange, on the side
    // given by the parameter if the vertex lies beyond the bend there, otherwise on the other side.
    bool up = upParam;
    double flangeLength = length;
    if (target) {
      const V q = start - w * setback;
      auto reach = [&](bool side) {
        const BendGeo bg = zoneGeo(s, q, u, span, w, n, angle, side, found->first);
        const Rigid rot = rotation(bg.center, u, bg.alpha);
        return (*target - apply(rot, q)).Dot(applyDir(rot, w));
      };
      flangeLength = reach(up);
      if (flangeLength <= 1e-6) {
        up = !up;
        flangeLength = reach(up);
      }
      if (flangeLength <= 1e-6) throw FeatureError("Le sommet d'arrivée n'est pas au-delà du pli : choisissez un sommet plus loin");
    }
    // Corner extensions, only at the ends without setback.
    const BendResult r = bendFrom(s, found->first, {start - w * setback, u, span, w, n}, angle, up, flangeLength,
                                  {offStart > 1e-6 ? 0 : ext[k][0], offEnd > 1e-6 ? 0 : ext[k][1]});
    addBend(s, r, folded);
    const std::string key = edgeKey(k);
    addPiece(ctx, parts, r.foldedBend, "bend(" + key + ")");
    if (r.foldedPlate) addPiece(ctx, parts, *r.foldedPlate, "flange(" + key + ")");
  }
  std::vector<const Body*> ptrs;
  for (const Body& b : parts) ptrs.push_back(&b);
  const Body tool = booleanNamed(ctx, ptrs, false, "flange");
  Body result = booleanNamed(ctx, {&body, &tool}, false, "flange");
  nameMissing(ctx, result, "sheet");
  result.sheet = std::make_shared<const SheetState>(std::move(s));
  result.tool = std::make_shared<const Tool>(Tool{tool.shape, tool.names, false});
  return result;
}

/**
 * Closed corner: the end face (across the thickness) of a flat part of the sheet is extended in its plane up to the
 * neighbouring perpendicular part, which closes the corner between two walls folded from different features (e.g. the
 * side of an open-profile base flange and an edge flange). "overlap": the extended wall covers the edge of the other
 * one, which is shortened (gap on its side); "butt": the extended wall stops against the inner face of the other one,
 * at the gap. The extensions are carried over into the flat pattern. No face designated: every corner found.
 * The neighbouring wall only has to share part of the height of the end face (a tall wall against a low side).
 * Two walls that both stop short of the corner (two edge flanges of a flat sheet meeting at its corner) are both
 * extended: the designated one (the first found, automatic) up to the outer face of the other in overlap, up to its
 * inner face in butt, the other one the other way round.
 * Designation: an end face, or any face touching it (the face of the wall, its bend): every corner of that wall.
 * Corner relief ("rect"): where the bend of the extended wall meets the bend of the other wall, the end of the other
 * bend is removed over the band of the first one (square relief in the flat pattern, no bend end sticking out).
 */
FeatureOutput buildSheetCorner(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!ctx.sheet() || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (ctx.sheet()->flattened) throw FeatureError("La tôle est mise à plat : placez le coin fermé avant la mise à plat");
  std::string mode = ctx.str("mode");
  if (mode.empty()) mode = "overlap";
  const double gap = ctx.str("gap").empty() ? 0 : ctx.num("gap");
  if (gap < 0) throw FeatureError("Le jeu ne peut pas être négatif");
  SheetState s = *ctx.sheet();
  const double T = s.thickness, R = s.radius;
  if (gap >= T) throw FeatureError("Le jeu doit être inférieur à l'épaisseur");
  std::string relief = ctx.str("relief");
  if (relief.empty()) relief = "rect";
  const double tol = std::max(refTolerance(prev), T * 0.02);
  const double openReach = R + 2 * T + tol;  // reach of an open corner left by the bends
  const bool designated = hasRefs(ctx, TopAbs_FACE);
  struct Corner {
    TopoDS_Face face;  // end face of the plate (in the plate solid, not merged with the neighbouring faces)
    size_t plate, other;
    V c, d, np;     // face centre, outward normal of the face, normal of its plate
    double delta;   // distance from the face to the mid-plane of the neighbouring wall
    bool mutual;    // the neighbouring wall stops short of this plate: it is extended too
  };
  // Candidates: the planar end faces (across the thickness) of every plate, with the wall they meet when extended.
  std::vector<Corner> candidates;
  for (size_t i = 0; i < s.plates.size(); i++) {
    const auto& p = s.plates[i];
    const TopoDS_Shape pf = moved(p.flat, p.fold);
    const V np = applyDir(p.fold, s.n);
    for (TopExp_Explorer fx(pf, TopAbs_FACE); fx.More(); fx.Next()) {
      const TopoDS_Face face = TopoDS::Face(fx.Current());
      const BRepAdaptor_Surface surf(face);
      if (surf.GetType() != GeomAbs_Plane) continue;
      V d = surf.Plane().Axis().Direction().XYZ();
      if (face.Orientation() == TopAbs_REVERSED) d = -d;
      if (std::abs(np.Dot(d)) > 1e-6) continue;
      GProp_GProps g;
      BRepGProp::SurfaceProperties(face, g);
      const V c = g.CentreOfMass().XYZ();
      const V u = unit(d.Crossed(np));
      const auto e = extentIn(face, c, u, d, np);
      if (!e || std::abs(e->second.Z() - e->first.Z() - T) > tol) continue;
      // Face where a bend starts: not a wall end.
      if (std::any_of(s.zones.begin(), s.zones.end(), [&](const SheetState::Zone& z) { return distanceTo(c, z.folded) <= tol; })) continue;
      std::optional<Corner> best;
      for (size_t j = 0; j < s.plates.size(); j++) {
        if (j == i) continue;
        const auto& q = s.plates[j];
        const V nq = applyDir(q.fold, s.n);
        if (std::abs(std::abs(nq.Dot(d)) - 1) > 1e-6) continue;
        const double delta = (apply(q.fold, s.mid) - c).Dot(d);
        if (delta <= T / 2 - tol || (best && delta >= best->delta)) continue;
        const auto qe = extentIn(moved(q.flat, q.fold), c, u, d, np);
        if (!qe) continue;
        // Common height along the end face.
        if (std::min(e->second.X(), qe->second.X()) - std::max(e->first.X(), qe->first.X()) <= tol) continue;
        // Across: the neighbour passes in front of the plate, or stops short of it by at most a bend.
        const double apart = std::max(qe->first.Z() - e->second.Z(), e->first.Z() - qe->second.Z());
        if (apart > openReach) continue;
        if (delta > openReach && apart > tol) continue;
        best = Corner{face, i, j, c, d, np, delta, apart > tol};
      }
      if (best) candidates.push_back(*best);
    }
  }
  const double inner = -T / 2 - gap, outer = T / 2;  // extension beyond the mid-plane of the neighbour
  auto reachOf = [&](const Corner& k) { return k.delta + (mode == "butt" ? inner : outer); };
  std::vector<size_t> chosen;
  auto choose = [&](size_t k) {
    if (std::find(chosen.begin(), chosen.end(), k) == chosen.end()) chosen.push_back(k);
  };
  if (designated) {
    bool tooClose = false;
    for (const TopoDS_Shape& shape : resolveRefs(ctx, *prev, TopAbs_FACE)) {
      const TopoDS_Face face = TopoDS::Face(shape);
      const BRepAdaptor_Surface surf(face);
      // End face of a wall: the candidate in the same plane that it touches.
      std::optional<size_t> direct;
      if (surf.GetType() == GeomAbs_Plane) {
        // Normal of the plane only (the orientation of the face in the body is not needed: coplanar and touching).
        const V d = surf.Plane().Axis().Direction().XYZ();
        const V o = surf.Plane().Location().XYZ();
        for (size_t k = 0; k < candidates.size() && !direct; k++) {
          const Corner& c = candidates[k];
          if (std::abs(c.d.Dot(d)) < 1 - 1e-6 || std::abs((c.c - o).Dot(d)) > tol) continue;
          BRepExtrema_DistShapeShape dist(face, c.face);
          if (dist.IsDone() && dist.Value() <= tol) direct = k;
        }
      }
      if (direct) {
        if (reachOf(candidates[*direct]) <= 1e-6 && !candidates[*direct].mutual)
          tooClose = true;
        else
          choose(*direct);
        continue;
      }
      // Face of a wall, bend, end face of the other wall: the corners it touches.
      for (size_t k = 0; k < candidates.size(); k++) {
        BRepExtrema_DistShapeShape dist(face, candidates[k].face);
        if (dist.IsDone() && dist.Value() <= tol && (candidates[k].mutual || reachOf(candidates[k]) > 1e-6)) choose(k);
      }
    }
    if (chosen.empty() && tooClose) throw FeatureError("Coin fermé : le coin est déjà fermé");
    if (chosen.empty()) throw FeatureError("Coin fermé : aucune paroi perpendiculaire en face de cette face");
  } else {
    // Automatic: only the walls close to the face (corners left open by the bends).
    for (size_t k = 0; k < candidates.size(); k++) {
      const Corner& c = candidates[k];
      const double r = c.mutual ? c.delta + outer : reachOf(c);
      if (r > 1e-6 && r <= openReach) choose(k);
    }
  }

  // Extensions: a corner with a neighbour stopping short is closed once, with the end face of the neighbour.
  struct Job {
    size_t k;
    double reach;
    bool cut;  // overlap: the neighbour is shortened under the extension
  };
  std::vector<Job> jobs;
  std::vector<bool> done(candidates.size(), false);
  for (size_t k : chosen) {
    if (done[k]) continue;
    done[k] = true;
    const Corner& a = candidates[k];
    if (!a.mutual) {
      jobs.push_back({k, reachOf(a), mode != "butt"});
      continue;
    }
    // End face of the neighbour that faces this plate, at this corner.
    std::optional<size_t> partner;
    double bestDist = 0;
    for (size_t m = 0; m < candidates.size(); m++) {
      const Corner& b = candidates[m];
      if (m == k || !b.mutual || b.plate != a.other || b.other != a.plate) continue;
      BRepExtrema_DistShapeShape dist(a.face, b.face);
      if (!dist.IsDone() || dist.Value() > 2 * openReach || (partner && dist.Value() >= bestDist)) continue;
      partner = m;
      bestDist = dist.Value();
    }
    const bool full = mode != "butt";
    jobs.push_back({k, a.delta + (full ? outer : inner), false});
    if (partner) {
      done[*partner] = true;
      jobs.push_back({*partner, candidates[*partner].delta + (full ? inner : outer), false});
    }
  }

  Body body = *prev;
  body.tool = nullptr;
  body.sheet = nullptr;
  std::vector<Body> parts;
  const double eps = std::max(T * 0.01, 1e-3);
  for (size_t n = 0; n < jobs.size(); n++) {
    const Corner& co = candidates[jobs[n].k];
    const double reach = jobs[n].reach;
    if (reach <= 1e-6) continue;
    const V u = unit(co.d.Crossed(co.np));
    const auto e = *extentIn(co.face, co.c, u, co.d, co.np);
    if (relief != "none" && !co.mutual) {
      // Bend that carries the plate: zone along the corner direction, touching the plate.
      const TopoDS_Shape pf = moved(s.plates[co.plate].flat, s.plates[co.plate].fold);
      const SheetState::Zone* bend = nullptr;
      for (const auto& z : s.zones)
        if (std::abs(std::abs(z.geo.u.Dot(co.d)) - 1) < 1e-6) {
          BRepExtrema_DistShapeShape dist(z.folded, pf);
          if (dist.IsDone() && dist.Value() <= tol) {
            bend = &z;
            break;
          }
        }
      if (bend) {
        // Frame: d (towards the corner), np (plate normal), b (in the plate plane, towards its bend).
        V b = unit(co.d.Crossed(co.np));
        if ((centroid(bend->folded) - co.c).Dot(b) < 0) b = -b;
        const auto pe = *extentIn(pf, co.c, b, co.d, co.np);
        const double start = pe.second.X();  // edge of the plate on the bend side
        // Inner side of the bend: towards its centre of curvature.
        const double side = (bend->geo.c - co.c).Dot(co.np) > 0 ? 1 : -1;
        const double n0 = side * (T / 2 + R), n1 = -side * (T / 2 + eps);
        const TopoDS_Shape box = slab(co.c + b * start + co.np * std::min(n0, n1), co.d * (co.delta + T / 2 + eps), co.np * std::abs(n1 - n0),
                                      b * (R + 2 * T + eps));
        if (volume(boolean(Op::Common, prev->shape, box)) > 1e-9) {
          cutSheet(s, box);
          Body cut;
          cut.shape = box;
          body = booleanNamed(ctx, {&body, &cut}, true, "relief");
        }
      }
    }
    if (jobs[n].cut) {
      // Overlap: the neighbouring wall is shortened under the extension, plus the gap on both sides.
      const V o = co.c + u * e.first.X() + co.d * eps + co.np * (e.first.Z() - gap);
      const TopoDS_Shape cutter = slab(o, u * (e.second.X() - e.first.X()), co.d * (reach + eps), co.np * (e.second.Z() - e.first.Z() + 2 * gap));
      cutSheet(s, cutter);
      Body cut;
      cut.shape = cutter;
      body = booleanNamed(ctx, {&body, &cut}, true, "corner");
    }
    const TopoDS_Shape ext = prism(co.face, co.d * reach);
    SheetState::Plate& p = s.plates[co.plate];
    const TopoDS_Shape extFlat = moved(ext, p.fold.Inverted());
    p.flat = fuseAll({p.flat, extFlat});
    s.flat = fuseAll({s.flat, extFlat});
    addPiece(ctx, parts, ext, "corner(" + std::to_string(n) + ")");
  }
  if (parts.empty()) throw FeatureError("Coin fermé : le coin est déjà fermé");
  std::vector<const Body*> ptrs;
  for (const Body& b : parts) ptrs.push_back(&b);
  const Body tool = booleanNamed(ctx, ptrs, false, "corner");
  Body result = booleanNamed(ctx, {&body, &tool}, false, "corner");
  nameMissing(ctx, result, "sheet");
  result.sheet = std::make_shared<const SheetState>(std::move(s));
  result.tool = std::make_shared<const Tool>(Tool{tool.shape, tool.names, false});
  return result;
}

/// Normal cut through the sketch plane, through the whole sheet; carried over into the flat pattern plate by plate.
FeatureOutput buildSheetCut(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!ctx.sheet() || !prev) throw FeatureError("Créez d'abord une tôle de base");
  const SketchProfile& sk = ctx.sketch("sketch");
  if (sk.faces.empty()) throw FeatureError("L'esquisse ne contient aucun contour fermé");
  const V n = sk.frame.Direction().XYZ();
  const double reach = (std::max(bodyReach(prev, sk.frame.Location()), 1.0) + 1) * 2;
  std::vector<TopoDS_Shape> faces(sk.faces.begin(), sk.faces.end());
  Body tool;
  tool.shape = prism(moved(compoundOf(faces), translation(n * (-reach / 2))), n * reach);
  SheetState s = sheetAfterCut(*ctx.sheet(), tool.shape);
  Body out = combine(ctx, std::move(tool), true);
  out.sheet = std::make_shared<const SheetState>(std::move(s));
  return out;
}

namespace {

/// Result of a bend on a line: line point (folded, on the face), directions, and the new fold of the moving side.
struct LineBend {
  V a0, u, w, n;  // folded frame, before the bend: point of the line on the face, line, moving side, face normal
  Rigid plateFold, movingFold;
  double BA;
};

/**
 * Bend on the line (A, B) of the plate parallel to the plane of normal `ns`, under the line (the face on the side of
 * `ns`). Moving side: `side` if given (direction in the plane), else u × n (flipped if `flip`). `radius` < 0: sheet
 * radius. `what`: name of the feature for the messages.
 */
LineBend bendOnLine(SheetState& s, const V& A, const V& B, const V& ns, double angle, bool up, bool flip, std::optional<V> side,
                    double tol, const char* what) {
  const double T = s.thickness, R = s.radius, K = s.k;
  const double deg = angle * 180 / kPi;
  // Plate parallel to the sketch plane, under the line.
  int index = -1;
  V n = ns, face;
  for (size_t i = 0; i < s.plates.size(); i++) {
    const auto& p = s.plates[i];
    const V nrm = applyDir(p.fold, s.n);
    const double c = nrm.Dot(ns);
    if (std::abs(std::abs(c) - 1) > 1e-6) continue;
    const V mid = apply(p.fold, s.mid);
    const V nn = nrm * (c > 0 ? 1 : -1);
    const V fc = mid + nn * (T / 2);
    const V m = (A + B) * 0.5;
    const V proj = m - nn * (m - fc).Dot(nn);
    if (distanceTo(proj, moved(p.flat, p.fold)) > tol) continue;
    index = int(i);
    n = nn;
    face = fc;
    break;
  }
  if (index < 0)
    throw FeatureError(std::string(what) + " : tracez la ligne sur un plan parallèle à une partie plane de la tôle, au-dessus d'elle");
  auto onFace = [&](const V& P) { return P - n * (P - face).Dot(n); };
  const V a0 = onFace(A);
  const V u = unit(onFace(B) - a0);
  V w = unit(u.Crossed(n)) * (flip ? -1 : 1);  // towards the moving side
  if (side && w.Dot(*side) < 0) w = -w;
  const double BA = angle * (R + K * T);

  const SheetState::Plate plate = s.plates[size_t(index)];
  const TopoDS_Shape plateF = moved(plate.flat, plate.fold);
  const auto ext = extentIn(plateF, a0, u, w, n);
  if (!ext) throw FeatureError("Plaque vide");
  double L = 0;
  for (int i = 1; i <= 3; i++) L = std::max({L, std::abs(ext->first.Coord(i)), std::abs(ext->second.Coord(i))});
  L = L * 2 + 10;
  const double eps = std::max(T * 0.01, 1e-3);
  auto region = [&](double w0, double w1) {
    return boolean(Op::Common, plateF, slab(a0 - u * L + w * w0 + n * eps, u * (2 * L), w * (w1 - w0), n * -(T + 2 * eps)));
  };
  const TopoDS_Shape fixedF = region(-L, -BA / 2);
  const TopoDS_Shape zoneF = region(-BA / 2, BA / 2);
  const TopoDS_Shape movingF = region(BA / 2, L);
  if (volume(zoneF) < 1e-9 || volume(movingF) < 1e-9 || volume(fixedF) < 1e-9)
    throw FeatureError(std::string(what) + " : la ligne doit traverser la partie plane, loin de ses bords");
  // Bend length: extent of the bent zone along the line.
  const auto zext = *extentIn(zoneF, a0, u, w, n);
  const V q = a0 + u * zext.first.X() + w * (-BA / 2);
  const double len = zext.second.X() - zext.first.X();
  const BendGeo bg = zoneGeo(s, q, u, len, w, n, angle, up, plate.fold);
  const TopoDS_Shape foldedZone = bendSector(q, u, len, n, T, bg.center, bg.alpha);

  const Rigid toFlat = plate.fold.Inverted();
  const Rigid newFold = compose(rotation(bg.center, u, bg.alpha), compose(translation(w * -BA), plate.fold));
  const Rigid motion = compose(newFold, toFlat);
  // What is attached to the moving side (in the flat pattern) follows the bend.
  const V aFlat = apply(toFlat, a0);
  const V wFlat = applyDir(toFlat, w);
  auto mobile = [&](const TopoDS_Shape& shape) { return (centroid(shape) - aFlat).Dot(wFlat) > 0; };
  for (size_t i = 0; i < s.plates.size(); i++)
    if (int(i) != index && mobile(s.plates[i].flat)) s.plates[i].fold = compose(motion, s.plates[i].fold);
  for (auto& z : s.zones) {
    if (!mobile(z.flat)) continue;
    z.folded = moved(z.folded, motion);
    z.geo = movedGeo(z.geo, motion);
  }
  for (auto& f : s.forms) {
    // Extent of the form across the bend line, in the flat pattern.
    const auto fe = extentIn(f.window, aFlat, applyDir(toFlat, u), wFlat, applyDir(toFlat, n));
    if (!fe || fe->second.Y() <= -BA / 2 + 1e-6) continue;
    if (fe->first.Y() >= BA / 2 - 1e-6) {
      f.fold = compose(motion, f.fold);
      continue;
    }
    // Astride the line: only a problem if the form is on the bent plate itself.
    if (volume(boolean(Op::Common, f.window, moved(zoneF, toFlat))) > 1e-9)
      throw FeatureError(std::string(what) + " : la ligne traverse une persienne");
    if (mobile(f.window)) f.fold = compose(motion, f.fold);
  }
  s.plates.erase(s.plates.begin() + index);
  s.plates.insert(s.plates.begin() + index, {{moved(fixedF, toFlat), plate.fold}, {moved(movingF, toFlat), newFold}});
  s.zones.push_back({moved(zoneF, toFlat), foldedZone, bg.geo});
  const V nFlat = applyDir(toFlat, n);
  s.bends.push_back({apply(toFlat, a0 + u * zext.first.X()), apply(toFlat, a0 + u * zext.second.X()), deg, nFlat.Dot(s.n) > 0 ? up : !up});
  return {a0, u, w, n, plate.fold, newFold, BA};
}

}  // namespace

/**
 * Sketched bend: a sketch line drawn on a flat part of the sheet (parallel plane) becomes the axis of a bend
 * (line at the middle of the bent zone). The moving side rotates around the bend, with everything attached to it.
 * The body is rebuilt from the sheet: the Part features applied before are lost.
 */
FeatureOutput buildSketchedBend(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  const SheetState* sheet = ctx.sheet();
  if (!sheet || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (sheet->flattened) throw FeatureError("La tôle est mise à plat : placez le pli avant la mise à plat");
  const double deg = ctx.num("angle");
  if (deg <= 0 || deg >= 180) throw FeatureError("L'angle doit être compris entre 0 et 180° (exclus)");
  const double angle = deg * kPi / 180;
  const bool up = ctx.str("direction") != "opposite";
  const bool flip = ctx.str("flip") == "yes";
  const SketchProfile& sk = ctx.sketch("sketch");
  if (sk.segments.empty()) throw FeatureError("Pli sur ligne : l'esquisse doit contenir une ligne");
  const V A = sk.toWorld(sk.segments.front().a).XYZ();
  const V B = sk.toWorld(sk.segments.front().b).XYZ();
  const double tol = std::max(refTolerance(prev), sheet->thickness * 0.02);
  SheetState s = *sheet;
  bendOnLine(s, A, B, sk.frame.Direction().XYZ(), angle, up, flip, std::nullopt, tol, "Pli sur ligne");
  const TopoDS_Shape body = foldedBody(s);
  return sheetBody(ctx, body, std::move(s));
}

/**
 * Jog: two opposite bends from a sketch line on a flat part of the sheet. The first bend is on the line (middle of
 * its bent zone), the second one follows after a straight part computed so that the moving side ends parallel to the
 * fixed side, its face `offset` away (distance between the faces of the same side: (2R + T)(1 − cos θ) + m sin θ).
 */
FeatureOutput buildSheetJog(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  const SheetState* sheet = ctx.sheet();
  if (!sheet || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (sheet->flattened) throw FeatureError("La tôle est mise à plat : placez le décrochement avant la mise à plat");
  const double deg = ctx.str("angle").empty() ? 90 : ctx.num("angle");
  if (deg <= 0 || deg > 90) throw FeatureError("Décrochement : l'angle doit être compris entre 0 et 90°");
  const double angle = deg * kPi / 180;
  const double offset = ctx.positive("offset");
  const bool up = ctx.str("direction") != "opposite";
  const bool flip = ctx.str("flip") == "yes";
  const SketchProfile& sk = ctx.sketch("sketch");
  if (sk.segments.empty()) throw FeatureError("Décrochement : l'esquisse doit contenir une ligne");
  const V A = sk.toWorld(sk.segments.front().a).XYZ();
  const V B = sk.toWorld(sk.segments.front().b).XYZ();
  const double T = sheet->thickness, R = sheet->radius;
  const double m = (offset - (2 * R + T) * (1 - std::cos(angle))) / std::sin(angle);
  if (m <= T * 0.05) throw FeatureError("Décrochement : la hauteur est trop faible pour ce rayon et cette épaisseur");
  const double tol = std::max(refTolerance(prev), T * 0.02);
  SheetState s = *sheet;
  const LineBend first = bendOnLine(s, A, B, sk.frame.Direction().XYZ(), angle, up, flip, std::nullopt, tol, "Décrochement");
  // Second line: on the moving plate, BA + m beyond the first line in the flat pattern; same face, opposite direction.
  const Rigid toFlat = first.plateFold.Inverted();
  const V aFlat = apply(toFlat, first.a0), uFlat = applyDir(toFlat, first.u), wFlat = applyDir(toFlat, first.w);
  const V nFlat = applyDir(toFlat, first.n);
  const V p = aFlat + uFlat * ((B - A).Dot(first.u) / 2) + wFlat * (first.BA + m);  // middle of the line
  const V A2 = apply(first.movingFold, p), B2 = apply(first.movingFold, p + uFlat);
  bendOnLine(s, A2, B2, applyDir(first.movingFold, nFlat), angle, !up, false, applyDir(first.movingFold, wFlat), tol, "Décrochement");
  const TopoDS_Shape body = foldedBody(s);
  return sheetBody(ctx, body, std::move(s));
}

/// Flattening: the body becomes the flat pattern (delete the feature to fold it back).
FeatureOutput buildSheetFlat(const BuildContext& ctx) {
  const SheetState* sheet = ctx.sheet();
  if (!sheet) throw FeatureError("Créez d'abord une tôle de base");
  SheetState s = *sheet;
  s.flattened = true;
  return sheetBody(ctx, sheet->flat, std::move(s));
}

/**
 * Hem: the edge of the sheet is folded back on itself (180°). "closed": the return lies against the sheet (inner
 * radius 0); "open": inner gap `gap` (inner radius gap / 2); "teardrop": inner radius `hemRadius`, bent by 210° so
 * that the return comes back towards the sheet, its end `gap` away from it (straight length computed).
 * Position "outside": the hem is added beyond the edge; "inside": the outer face of the curl is in line with the edge.
 * The hem is a bend of the sheet state: exact in the flat pattern (bend line, angle 180° or 210°).
 * Two designated edges meeting at a corner: the returns are mitred on the bisector, `miterGap` apart, and the bends
 * stop where they would run into each other.
 */
FeatureOutput buildSheetHem(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!ctx.sheet() || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (ctx.sheet()->flattened) throw FeatureError("La tôle est mise à plat : placez l'ourlet avant la mise à plat");
  if (!hasRefs(ctx, TopAbs_EDGE)) throw FeatureError("Désignez au moins une arête de la tôle");
  SheetState s = *ctx.sheet();
  const double T = s.thickness;
  std::string type = ctx.str("hemType");
  if (type.empty()) type = "closed";
  const double gap = ctx.str("gap").empty() ? 0 : ctx.num("gap");
  if (gap < 0) throw FeatureError("Le jeu ne peut pas être négatif");
  double radius = 0, angle = kPi, length = 0;
  if (type == "closed") {
    length = ctx.positive("length");
  } else if (type == "open") {
    if (gap <= 1e-6) throw FeatureError("Ourlet ouvert : le jeu doit être positif");
    radius = gap / 2;
    length = ctx.positive("length");
  } else if (type == "teardrop") {
    radius = ctx.positive("hemRadius");
    const double beta = kPi / 6;
    angle = kPi + beta;
    // Inner face of the return: from height R (1 + cos β) above the face, going down at β; its end stops `gap` above.
    length = (radius * (1 + std::cos(beta)) - gap) / std::sin(beta);
    if (length <= T * 0.1) throw FeatureError("Ourlet en goutte : le jeu est trop grand pour ce rayon");
  } else {
    throw FeatureError("Type d'ourlet inconnu");
  }
  const bool up = ctx.str("direction") != "opposite";
  const bool inside = ctx.str("position") == "inside";
  const double setback = inside ? radius + T : 0;
  const double tol = std::max(refTolerance(prev), T * 0.02);
  const std::vector<TopoDS_Shape> edges = resolveRefs(ctx, *prev, TopAbs_EDGE);
  Body body = *prev;
  body.tool = nullptr;
  body.sheet = nullptr;
  std::vector<Body> parts;
  std::vector<TopoDS_Shape> folded;
  TopTools_IndexedMapOfShape prevEdges;
  TopExp::MapShapes(prev->shape, TopAbs_EDGE, prevEdges);
  const std::vector<std::string> prevEdgeNames = prev->names.edgeNames(prev->shape);
  const double miterGap = ctx.str("miterGap").empty() ? 0.5 : ctx.num("miterGap");
  if (miterGap < 0) throw FeatureError("Le jeu ne peut pas être négatif");
  std::vector<PlateEdge> frames;
  for (const TopoDS_Shape& edge : edges) frames.push_back(plateEdge(s, *prev, edge, tol, "Ourlet"));
  // Corners between two designated edges of the same face: shortening of the bends, taper of the returns.
  std::vector<std::array<double, 2>> shorten(edges.size(), {0, 0}), taper(edges.size(), {0, 0});
  for (size_t i = 0; i < edges.size(); i++)
    for (size_t j = i + 1; j < edges.size(); j++) {
      if (frames[i].n.Dot(frames[j].n) < 1 - 1e-6) continue;
      for (int ei = 0; ei < 2; ei++)
        for (int ej = 0; ej < 2; ej++) {
          const V ci = ei == 0 ? frames[i].a : frames[i].b, cj = ej == 0 ? frames[j].a : frames[j].b;
          if ((ci - cj).Modulus() >= tol) continue;
          const V di = ei == 0 ? frames[i].u : -frames[i].u, dj = ej == 0 ? frames[j].u : -frames[j].u;
          const double half = std::acos(std::clamp(di.Dot(dj), -1.0, 1.0)) / 2;  // half angle between the edges
          if (half < 1e-3 || half > kPi / 2 - 1e-3) continue;
          const double cot = 1 / std::tan(half);
          const bool convex = frames[i].w.Dot(dj) < 0;
          // Convex corner: the returns meet over the sheet. Re-entrant corner: the curls meet outside.
          const double cut = (convex ? setback : radius + T - setback) * cot + miterGap / 2 / std::sin(half);
          shorten[i][ei] = shorten[j][ej] = cut;
          if (convex) taper[i][ei] = taper[j][ej] = cot;
        }
    }
  for (size_t k = 0; k < edges.size(); k++) {
    const PlateEdge& e = frames[k];
    const double span = e.len - shorten[k][0] - shorten[k][1];
    // Projection of the return on the sheet: a teardrop return is inclined, the miter follows its projection.
    const double slope = std::abs(std::cos(angle));
    const std::pair<double, double> miter{taper[k][0] * slope, taper[k][1] * slope};
    if (span - length * (miter.first + miter.second) <= 1e-3) throw FeatureError("Ourlet : le retour est trop long pour les coins de cette arête");
    // The hem curls towards the face of the edge ("same") or towards the other face.
    const V n = up ? e.n : -e.n;
    const V q0 = up ? e.a : e.a - e.n * T;
    if (setback > 0) {
      const double eps = std::max(T * 0.01, 1e-3);
      const TopoDS_Shape cut = slab(e.a - e.w * setback + e.n * eps, e.u * e.len, e.w * (setback + eps), e.n * -(T + 2 * eps));
      cutSheet(s, cut);
      Body c;
      c.shape = cut;
      body = booleanNamed(ctx, {&body, &c}, true, "relief");
    }
    const BendResult r = bendFrom(s, e.fold, {q0 - e.w * setback + e.u * shorten[k][0], e.u, span, e.w, n}, angle, true, length, {0, 0}, radius, miter);
    // The return lies over the sheet: it must not run into another wall.
    if (r.foldedPlate && volume(boolean(Op::Common, body.shape, *r.foldedPlate)) > 1e-6 * length * span * T + 1e-9)
      throw FeatureError("Ourlet : le retour traverse la pièce, réduisez sa longueur");
    addBend(s, r, folded);
    const int i = prevEdges.FindIndex(edges[k]);
    const std::string key = i > 0 && size_t(i) <= prevEdgeNames.size() ? prevEdgeNames[size_t(i) - 1] : "e" + std::to_string(k);
    addPiece(ctx, parts, r.foldedBend, "hemBend(" + key + ")");
    if (r.foldedPlate) addPiece(ctx, parts, *r.foldedPlate, "hem(" + key + ")");
  }
  std::vector<const Body*> ptrs;
  for (const Body& b : parts) ptrs.push_back(&b);
  const Body tool = booleanNamed(ctx, ptrs, false, "hem");
  Body result = booleanNamed(ctx, {&body, &tool}, false, "hem");
  nameMissing(ctx, result, "sheet");
  result.sheet = std::make_shared<const SheetState>(std::move(s));
  result.tool = std::make_shared<const Tool>(Tool{tool.shape, tool.names, false});
  return result;
}

/**
 * Louvre: stamped form posed on each line of the sketch (on a flat part of the sheet, parallel plane). The line gives
 * the centre and the direction of the slit; the hood (length along the line, width across, height at the slit) is
 * raised from the hinge line, closed at both ends. In the flat pattern: the slit (cut line) and the hinge (form line).
 */
FeatureOutput buildSheetLouvre(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  const SheetState* sheet = ctx.sheet();
  if (!sheet || !prev) throw FeatureError("Créez d'abord une tôle de base");
  if (sheet->flattened) throw FeatureError("La tôle est mise à plat : placez la persienne avant la mise à plat");
  const double L = ctx.positive("length"), W = ctx.positive("width"), H = ctx.positive("height");
  const double T = sheet->thickness;
  if (H <= T * 1.05) throw FeatureError("Persienne : la hauteur doit dépasser l'épaisseur de la tôle");
  if (L <= 4 * T) throw FeatureError("Persienne : la longueur doit dépasser quatre fois l'épaisseur");
  const bool down = ctx.str("direction") == "opposite";
  const bool flip = ctx.str("flip") == "yes";
  const SketchProfile& sk = ctx.sketch("sketch");
  if (sk.segments.empty()) throw FeatureError("Persienne : l'esquisse doit contenir au moins une ligne");
  const V ns = sk.frame.Direction().XYZ();
  const double tol = std::max(refTolerance(prev), T * 0.02);
  const double eps = std::max(T * 0.01, 1e-3);
  SheetState s = *sheet;
  Body body = *prev;
  body.tool = nullptr;
  body.sheet = nullptr;
  std::vector<Body> parts;
  for (size_t k = 0; k < sk.segments.size(); k++) {
    const V A = sk.toWorld(sk.segments[k].a).XYZ(), B = sk.toWorld(sk.segments[k].b).XYZ();
    const V mid = (A + B) * 0.5;
    // Plate under the line, face on the side of the sketch normal.
    std::optional<size_t> index;
    V n, face;
    for (size_t i = 0; i < s.plates.size() && !index; i++) {
      const auto& p = s.plates[i];
      const V nrm = applyDir(p.fold, s.n);
      const double c = nrm.Dot(ns);
      if (std::abs(std::abs(c) - 1) > 1e-6) continue;
      const V nn = nrm * (c > 0 ? 1 : -1);
      const V fc = apply(p.fold, s.mid) + nn * (T / 2);
      if (distanceTo(mid - nn * (mid - fc).Dot(nn), moved(p.flat, p.fold)) > tol) continue;
      index = i;
      n = nn;
      face = fc;
    }
    if (!index) throw FeatureError("Persienne : tracez la ligne sur un plan parallèle à une partie plane de la tôle, au-dessus d'elle");
    const SheetState::Plate& plate = s.plates[*index];
    if (down) {
      n = -n;
      face = face + n * T;
    }
    const V o = mid - n * (mid - face).Dot(n);
    const V u = unit((B - mid) - n * (B - mid).Dot(n));
    const V w = unit(u.Crossed(n)) * (flip ? -1 : 1);  // from the slit towards the hinge
    // Frame (o, u, w, n): sheet in z −T..0, slit along w = 0, hinge along w = W.
    auto at = [&](double x, double y, double z) { return o + u * x + w * y + n * z; };
    const TopoDS_Shape window = slab(at(-L / 2, 0, eps), u * L, w * W, n * -(T + 2 * eps));
    const TopoDS_Shape plateF = moved(plate.flat, plate.fold);
    if (volume(boolean(Op::Common, plateF, window)) < L * W * T * (1 - 1e-6))
      throw FeatureError("Persienne : la persienne dépasse de la partie plane de la tôle");
    // Hood: ramp from the hinge (top face) up to the slit at height H, and two end walls of thickness T.
    const TopoDS_Shape ramp = prism(polygonFace({at(-L / 2, W, 0), at(-L / 2, 0, H), at(-L / 2, 0, H - T), at(-L / 2, W, -T)}), u * L);
    auto endWall = [&](double x0) { return prism(polygonFace({at(x0, 0, -T), at(x0, W, -T), at(x0, W, 0), at(x0, 0, H)}), u * T); };
    Body cut;
    cut.shape = window;
    body = booleanNamed(ctx, {&body, &cut}, true, "louvre");
    const std::string key = sk.segments[k].id;
    addPiece(ctx, parts, ramp, "louvre(" + key + ")");
    addPiece(ctx, parts, endWall(-L / 2), "louvreEnd(" + key + ").0");
    addPiece(ctx, parts, endWall(L / 2 - T), "louvreEnd(" + key + ").1");
    // Flat pattern: slit (cut) and hinge (form line, angle of the ramp), on the face of the plate.
    const Rigid toFlat = plate.fold.Inverted();
    s.forms.push_back({moved(window, toFlat), moved(fuseAll({ramp, endWall(-L / 2), endWall(L / 2 - T)}), toFlat), plate.fold});
    s.lances.push_back({apply(toFlat, at(-L / 2, 0, 0)), apply(toFlat, at(L / 2, 0, 0))});
    const V nFlat = applyDir(toFlat, n);
    s.bends.push_back({apply(toFlat, at(-L / 2, W, 0)), apply(toFlat, at(L / 2, W, 0)), std::atan2(H, W) * 180 / kPi, nFlat.Dot(s.n) > 0});
  }
  std::vector<const Body*> ptrs;
  for (const Body& b : parts) ptrs.push_back(&b);
  const Body tool = booleanNamed(ctx, ptrs, false, "louvre");
  Body result = booleanNamed(ctx, {&body, &tool}, false, "louvre");
  nameMissing(ctx, result, "sheet");
  result.sheet = std::make_shared<const SheetState>(std::move(s));
  result.tool = std::make_shared<const Tool>(Tool{tool.shape, tool.names, false});
  return result;
}

/**
 * Sheet metal from a solid of constant thickness (shell): the planar faces are paired into walls (two opposite faces
 * at the thickness T, the smallest such distance), the base is the wall carrying the designated edges (no edge: the
 * largest wall, bent along all its neighbours). Each neighbouring wall becomes a bend of radius R from the base, the
 * outer faces kept in place (setback (R + T) tan(θ / 2)); at the corners between two walls, the first one keeps the
 * corner and the second one stops at its inner face plus the rip gap. Holes of the walls are carried over. The result
 * is a sheet body (flat pattern, bends); the walls must all be attached to the base (one level of bends).
 */
FeatureOutput buildSheetFromSolid(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (ctx.sheet()) throw FeatureError("La pièce est déjà une tôle");
  if (!prev || prev->shape.IsNull()) throw FeatureError("Tôle depuis un solide : créez d'abord un solide (coque d'épaisseur constante)");
  const double K = ctx.num("kFactor");
  if (K < 0 || K > 1) throw FeatureError("Le facteur K doit être compris entre 0 et 1");
  const double R = ctx.num("radius");
  if (R < 0) throw FeatureError("Le rayon de pliage ne peut pas être négatif");
  const double gap = ctx.str("gap").empty() ? 0 : ctx.num("gap");
  if (gap < 0) throw FeatureError("Le jeu ne peut pas être négatif");
  const TopoDS_Shape& solid = prev->shape;
  const double tol = std::max(refTolerance(prev), 1e-4);

  struct PFace {
    TopoDS_Face face;
    V n, c;  // outward normal, centroid
    double area;
  };
  std::vector<PFace> faces;
  TopTools_IndexedMapOfShape faceMap;
  TopExp::MapShapes(solid, TopAbs_FACE, faceMap);
  std::vector<int> faceIndex(size_t(faceMap.Extent()) + 1, -1);
  for (int i = 1; i <= faceMap.Extent(); i++) {
    const TopoDS_Face f = TopoDS::Face(faceMap(i));
    const BRepAdaptor_Surface surf(f);
    if (surf.GetType() != GeomAbs_Plane) continue;
    V n = surf.Plane().Axis().Direction().XYZ();
    if (f.Orientation() == TopAbs_REVERSED) n = -n;
    GProp_GProps g;
    BRepGProp::SurfaceProperties(f, g);
    faceIndex[size_t(i)] = int(faces.size());
    faces.push_back({f, n, g.CentreOfMass().XYZ(), g.Mass()});
  }
  // Opposite faces with material between them, facing each other.
  struct Pair {
    size_t a, b;
    double d;
  };
  std::vector<Pair> pairs;
  for (size_t i = 0; i < faces.size(); i++)
    for (size_t j = i + 1; j < faces.size(); j++) {
      if (faces[i].n.Dot(faces[j].n) > -1 + 1e-6) continue;
      const double d = (faces[j].c - faces[i].c).Dot(-faces[i].n);
      if (d <= tol) continue;
      BRepExtrema_DistShapeShape dist(faces[i].face, faces[j].face);
      if (!dist.IsDone() || std::abs(dist.Value() - d) > tol) continue;
      pairs.push_back({i, j, d});
    }
  if (pairs.empty()) throw FeatureError("Tôle depuis un solide : aucune paroi d'épaisseur constante (faites d'abord une coque)");
  const double T = std::min_element(pairs.begin(), pairs.end(), [](const Pair& x, const Pair& y) { return x.d < y.d; })->d;
  struct Wall {
    size_t outer, inner;  // footprint (larger face) and the other one
    V mid, n;             // point of the mid-plane, normal of the footprint (outward)
  };
  std::vector<Wall> walls;
  std::vector<int> wallOf(faces.size(), -1);
  for (const Pair& p : pairs) {
    if (std::abs(p.d - T) > std::max(tol, T * 1e-3) || wallOf[p.a] >= 0 || wallOf[p.b] >= 0) continue;
    const size_t big = faces[p.a].area >= faces[p.b].area ? p.a : p.b, other = big == p.a ? p.b : p.a;
    wallOf[p.a] = wallOf[p.b] = int(walls.size());
    walls.push_back({big, other, faces[big].c - faces[big].n * (T / 2), faces[big].n});
  }
  if (walls.size() < 2) throw FeatureError("Tôle depuis un solide : il faut au moins deux parois d'épaisseur constante");
  // Neighbouring walls: a common edge between their faces.
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(solid, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  auto wallsOfEdge = [&](const TopoDS_Shape& edge) {
    std::vector<int> out;
    const int i = edgeFaces.FindIndex(edge);
    if (i <= 0) return out;
    for (const TopoDS_Shape& f : edgeFaces(i)) {
      const int fi = faceMap.FindIndex(f);
      const int k = fi > 0 ? faceIndex[size_t(fi)] : -1;
      const int w = k >= 0 ? wallOf[size_t(k)] : -1;
      if (w >= 0 && std::find(out.begin(), out.end(), w) == out.end()) out.push_back(w);
    }
    return out;
  };
  std::vector<std::pair<int, int>> bendPairs;
  auto addPair = [&](int x, int y) {
    const std::pair<int, int> key{std::min(x, y), std::max(x, y)};
    if (std::find(bendPairs.begin(), bendPairs.end(), key) == bendPairs.end()) bendPairs.push_back(key);
  };
  int base = -1;
  auto areaOf = [&](int w) { return faces[walls[size_t(w)].outer].area; };
  if (hasRefs(ctx, TopAbs_EDGE)) {
    for (const TopoDS_Shape& e : resolveRefs(ctx, *prev, TopAbs_EDGE)) {
      const std::vector<int> ws = wallsOfEdge(e);
      if (ws.size() != 2) throw FeatureError("Tôle depuis un solide : désignez des arêtes entre deux parois");
      addPair(ws[0], ws[1]);
    }
    std::vector<int> count(walls.size(), 0);
    for (const auto& [x, y] : bendPairs) count[size_t(x)]++, count[size_t(y)]++;
    for (int w = 0; w < int(walls.size()); w++)
      if (base < 0 || count[size_t(w)] > count[size_t(base)] || (count[size_t(w)] == count[size_t(base)] && areaOf(w) > areaOf(base))) base = w;
  } else {
    for (int w = 0; w < int(walls.size()); w++)
      if (base < 0 || areaOf(w) > areaOf(base)) base = w;
    for (int i = 1; i <= edgeFaces.Extent(); i++) {
      const std::vector<int> ws = wallsOfEdge(edgeFaces.FindKey(i));
      if (ws.size() == 2 && (ws[0] == base || ws[1] == base)) addPair(ws[0], ws[1]);
    }
  }
  std::vector<int> children;
  for (const auto& [x, y] : bendPairs) {
    if (x != base && y != base) throw FeatureError("Tôle depuis un solide : les plis doivent relier la base à ses parois (un seul niveau de plis)");
    children.push_back(x == base ? y : x);
  }
  if (children.empty()) throw FeatureError("Tôle depuis un solide : aucune paroi voisine de la base");
  for (int w = 0; w < int(walls.size()); w++)
    if (w != base && std::find(children.begin(), children.end(), w) == children.end())
      throw FeatureError("Tôle depuis un solide : chaque paroi doit être reliée à la base par un pli désigné");

  const Wall& bw = walls[size_t(base)];
  const PFace& bf = faces[bw.outer];
  const V nP = -bw.n;  // towards the walls
  SheetState s;
  s.thickness = T;
  s.radius = R;
  s.k = K;
  s.origin = bf.c;
  s.n = nP;
  {
    const BRepAdaptor_Curve ad(TopoDS::Edge(TopExp_Explorer(bf.face, TopAbs_EDGE).Current()));
    V x = ad.Value(ad.LastParameter()).XYZ() - ad.Value(ad.FirstParameter()).XYZ();
    x = x - nP * x.Dot(nP);
    if (x.Modulus() < 1e-9) x = std::abs(nP.X()) < 0.9 ? V(1, 0, 0).Crossed(nP) : V(0, 1, 0).Crossed(nP);
    s.x = unit(x);
    s.y = nP.Crossed(s.x);
  }
  s.mid = bf.c + nP * (T / 2);
  TopoDS_Shape baseFlat = prism(bf.face, nP * T);
  double reach = 0;
  {
    Bnd_Box box;
    BRepBndLib::Add(solid, box, false);
    reach = std::sqrt(box.SquareExtent()) * 2 + 10;
  }
  // Geometry of each bend: outer corner line, directions, angle, setback.
  struct Junction {
    int wall;
    V line, u, w, d, m;  // point of the outer corner line, its direction, towards the wall in the base plane, along the wall, wall outer normal
    double angle, setback;
  };
  std::vector<Junction> js;
  for (int c : children) {
    const Wall& cw = walls[size_t(c)];
    // Outer face of the wall: the one turned away from the base.
    const PFace& f0 = faces[cw.outer];
    const PFace& f1 = faces[cw.inner];
    const PFace& outer = (bf.c - f0.c).Dot(f0.n) < 0 ? f0 : f1;
    const V m = outer.n;
    const V u = unit(nP.Crossed(m));
    V w = unit(u.Crossed(nP));
    if ((cw.mid - bf.c).Dot(w) < 0) w = -w;
    const double wm = w.Dot(m);
    if (std::abs(wm) < 1e-6) throw FeatureError("Tôle depuis un solide : paroi parallèle à la base");
    const V line = bf.c + w * ((outer.c - bf.c).Dot(m) / wm);
    V d = unit(m.Crossed(u));
    if ((cw.mid - line).Dot(d) < 0) d = -d;
    if (d.Dot(nP) <= 1e-6) throw FeatureError("Tôle depuis un solide : les parois doivent être du côté intérieur de la base");
    const double angle = std::acos(std::clamp(w.Dot(d), -1.0, 1.0));
    if (angle <= 1e-3 || angle >= kPi - 1e-3) throw FeatureError("Tôle depuis un solide : angle de pli hors limites");
    js.push_back({c, line, u, w, d, m, angle, (R + T) * std::tan(angle / 2)});
  }
  // Base trimmed under each bend.
  for (const Junction& j : js) {
    const V o = j.line - j.w * j.setback - j.u * reach - nP * reach;
    baseFlat = boolean(Op::Cut, baseFlat, slab(o, j.u * (2 * reach), j.w * reach, nP * (2 * reach)));
  }
  s.plates.push_back({baseFlat, Rigid()});
  s.flat = baseFlat;
  std::vector<TopoDS_Shape> folded;
  const double eps = std::max(T * 0.01, 1e-3);
  for (size_t i = 0; i < js.size(); i++) {
    const Junction& j = js[i];
    const V q = j.line + nP * T - j.w * j.setback;
    // Extent of the trimmed base along the bend line, and of the wall.
    const TopoDS_Shape strip = boolean(Op::Common, baseFlat, slab(q - j.u * reach - j.w * (T * 0.05) + nP * eps, j.u * (2 * reach), j.w * (T * 0.05), nP * -(T + 2 * eps)));
    const auto be = extentIn(strip, q, j.u, j.w, nP);
    const Wall& cw = walls[size_t(j.wall)];
    const auto we = extentIn(faces[cw.outer].face, q, j.u, j.w, nP);
    if (!be || !we) throw FeatureError("Tôle depuis un solide : pli impossible entre la base et une paroi");
    double c0 = we->first.X(), c1 = we->second.X();
    // Rips: against a wall across the end treated before, stop at its inner face plus the gap.
    for (size_t k = 0; k < i; k++) {
      const Junction& o = js[k];
      if (std::abs(o.m.Dot(j.u)) < 0.9) continue;
      const double x = (o.line - q).Dot(j.u);
      if (std::abs(x - c1) < T * 0.5) c1 = x - T - gap;
      if (std::abs(x - c0) < T * 0.5) c0 = x + T + gap;
    }
    const double b0 = std::max(be->first.X(), c0), b1 = std::min(be->second.X(), c1);
    if (b1 - b0 <= 1e-6) throw FeatureError("Tôle depuis un solide : pli impossible entre la base et une paroi");
    const V q0 = q + j.u * b0;
    const double BA = j.angle * (R + K * T);
    const BendGeo bg = zoneGeo(s, q0, j.u, b1 - b0, j.w, nP, j.angle, true, Rigid());
    const Rigid fold = compose(rotation(bg.center, j.u, bg.alpha), translation(j.w * -BA));
    const V S = apply(fold, q0 + j.w * BA), dd = applyDir(fold, j.w);
    double length = 0;
    for (size_t f : {cw.outer, cw.inner})
      for (TopExp_Explorer ex(faces[f].face, TopAbs_VERTEX); ex.More(); ex.Next())
        length = std::max(length, (BRep_Tool::Pnt(TopoDS::Vertex(ex.Current())).XYZ() - S).Dot(dd));
    if (length <= 1e-6) throw FeatureError("Tôle depuis un solide : paroi trop courte pour ce rayon de pliage");
    const BendResult r = bendFrom(s, Rigid(), {q0, j.u, b1 - b0, j.w, nP}, j.angle, true, length, {b0 - c0, c1 - b1});
    addBend(s, r, folded);
  }
  // Holes of the walls (inner outlines of their faces), through the folded plates.
  for (const Junction& j : js) {
    const Wall& cw = walls[size_t(j.wall)];
    const TopoDS_Face& f = faces[cw.outer].face;
    const TopoDS_Wire outerWire = BRepTools::OuterWire(f);
    const BRepAdaptor_Surface surf(f);
    for (TopExp_Explorer ex(f, TopAbs_WIRE); ex.More(); ex.Next()) {
      if (ex.Current().IsSame(outerWire)) continue;
      BRepBuilderAPI_MakeFace mk(surf.Plane(), TopoDS::Wire(ex.Current()));
      if (!mk.IsDone()) continue;
      ShapeFix_Face fix(mk.Face());
      fix.Perform();
      const V nf = faces[cw.outer].n;
      cutSheet(s, prism(moved(fix.Face(), translation(nf * eps)), nf * -(T + 2 * eps)));
    }
  }
  const TopoDS_Shape body = foldedBody(s);
  return sheetBody(ctx, body, std::move(s));
}

SheetState sheetAfterCut(const SheetState& sheet, const TopoDS_Shape& tool) {
  SheetState s = sheet;
  // Compound tool (regions of a sketch, copies of a pattern): each element separately, since overlapping elements
  // do not form a valid boolean argument.
  std::vector<TopoDS_Shape> parts;
  if (tool.ShapeType() == TopAbs_COMPOUND)
    for (TopoDS_Iterator it(tool); it.More(); it.Next()) parts.push_back(it.Value());
  else
    parts.push_back(tool);
  for (const TopoDS_Shape& t : parts) {
    if (!s.flattened) {
      cutSheet(s, t);
      continue;
    }
    // After a flattening, the tool is in the frame of the flat pattern.
    if (volume(boolean(Op::Common, s.flat, t)) <= 1e-9) continue;
    s.flat = boolean(Op::Cut, s.flat, t);
    for (SheetState::Plate& p : s.plates) p.flat = boolean(Op::Cut, p.flat, t);
    for (SheetState::Zone& z : s.zones) z.flat = boolean(Op::Cut, z.flat, t);
  }
  return s;
}

FlatPatternData flatPattern(const SheetState& s) {
  // World → flat pattern frame.
  const Rigid toFrame = frameOf(s.x, s.y, s.n, s.origin).Inverted();
  const ProjectedView view = projectShape(moved(s.flat, toFrame), "top");
  FlatPatternData out;
  out.outline = view.visible;
  out.circles = view.circles;
  // Lances (louvre slits): cut lines without width.
  for (const auto& [a, b] : s.lances) {
    const V p = apply(toFrame, a), q = apply(toFrame, b);
    out.outline.insert(out.outline.end(), {float(p.X()), float(p.Y()), float(q.X()), float(q.Y())});
  }
  for (const SheetState::Bend& b : s.bends) out.bends.push_back({apply(toFrame, b.a), apply(toFrame, b.b), b.angle, b.up});
  out.bounds = view.bounds;
  out.thickness = s.thickness;
  out.radius = s.radius;
  out.kFactor = s.k;
  return out;
}

}  // namespace cad
