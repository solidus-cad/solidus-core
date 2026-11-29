// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "analysis/recognize.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <GeomAPI_ProjectPointOnSurf.hxx>
#include <Geom_Surface.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <gp_Ax3.hxx>
#include <gp_Circ.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Lin.hxx>
#include <gp_Pln.hxx>
#include <gp_Sphere.hxx>
#include <gp_Torus.hxx>

#include <algorithm>
#include <cmath>
#include <map>
#include <memory>
#include <numbers>
#include <optional>
#include <vector>

namespace cad {
namespace {

constexpr double kPi = std::numbers::pi;
/// Angular tolerance of the comparisons (radians): directions of axes and normals read from a STEP file.
constexpr double kAngle = 1e-5;

Json xyz(const gp_XYZ& p) { return Json::array({p.X(), p.Y(), p.Z()}); }

double areaOf(const TopoDS_Shape& s) {
  GProp_GProps g;
  BRepGProp::SurfaceProperties(s, g);
  return g.Mass();
}

double volumeOf(const TopoDS_Shape& s) {
  GProp_GProps g;
  BRepGProp::VolumeProperties(s, g);
  return std::abs(g.Mass());
}

std::vector<TopoDS_Face> facesOf(const TopoDS_Shape& s) {
  std::vector<TopoDS_Face> out;
  TopTools_IndexedMapOfShape map;
  TopExp::MapShapes(s, TopAbs_FACE, map);
  for (int i = 1; i <= map.Extent(); i++) out.push_back(TopoDS::Face(map(i)));
  return out;
}

std::vector<TopoDS_Edge> edgesOf(const TopoDS_Shape& s) {
  std::vector<TopoDS_Edge> out;
  TopTools_IndexedMapOfShape map;
  TopExp::MapShapes(s, TopAbs_EDGE, map);
  for (int i = 1; i <= map.Extent(); i++) out.push_back(TopoDS::Edge(map(i)));
  return out;
}

bool parallel(const gp_Dir& a, const gp_Dir& b) { return std::abs(a.Dot(b)) > 1 - kAngle; }
bool perpendicular(const gp_Dir& a, const gp_Dir& b) { return std::abs(a.Dot(b)) < kAngle; }

/// Direction with its largest component positive (a stable sign for the axes and extrusion directions).
gp_Dir canonical(gp_Dir d) {
  const double x = d.X(), y = d.Y(), z = d.Z();
  const double m = std::abs(x) >= std::abs(y) && std::abs(x) >= std::abs(z) ? x : std::abs(y) >= std::abs(z) ? y : z;
  if (m < 0) d.Reverse();
  return d;
}

gp_Pnt edgeMid(const TopoDS_Edge& e, gp_Vec* tangent = nullptr) {
  BRepAdaptor_Curve c(e);
  gp_Pnt p;
  gp_Vec v;
  c.D1((c.FirstParameter() + c.LastParameter()) / 2, p, v);
  if (tangent) *tangent = v;
  return p;
}

double edgeLength(const TopoDS_Edge& e) {
  GProp_GProps g;
  BRepGProp::LinearProperties(e, g);
  return g.Mass();
}

/// Outward normal of the face at the point of its surface closest to `p`.
std::optional<gp_Dir> normalNear(const TopoDS_Face& f, const gp_Pnt& p) {
  const Handle(Geom_Surface) s = BRep_Tool::Surface(f);
  if (s.IsNull()) return std::nullopt;
  GeomAPI_ProjectPointOnSurf proj(p, s);
  if (!proj.NbPoints()) return std::nullopt;
  double u, v;
  proj.LowerDistanceParameters(u, v);
  gp_Pnt q;
  gp_Vec du, dv;
  s->D1(u, v, q, du, dv);
  const gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-14) return std::nullopt;
  gp_Dir d(n);
  if (f.Orientation() == TopAbs_REVERSED) d.Reverse();
  return d;
}

/// A point of the face (center of its parameter box) and the outward normal there.
std::optional<std::pair<gp_Pnt, gp_Dir>> facePoint(const TopoDS_Face& f) {
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  BRepAdaptor_Surface s(f);
  gp_Pnt p;
  gp_Vec du, dv;
  s.D1((u0 + u1) / 2, (v0 + v1) / 2, p, du, dv);
  const gp_Vec n = du.Crossed(dv);
  if (n.Magnitude() < 1e-14) return std::nullopt;
  gp_Dir d(n);
  if (f.Orientation() == TopAbs_REVERSED) d.Reverse();
  return std::make_pair(p, d);
}

double uSpan(const TopoDS_Face& f) {
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  return u1 - u0;
}

double vSpan(const TopoDS_Face& f) {
  double u0, u1, v0, v1;
  BRepTools::UVBounds(f, u0, u1, v0, v1);
  return v1 - v0;
}

/// Faces on the other side of each edge of `f`.
std::vector<std::pair<TopoDS_Edge, TopoDS_Face>> neighbours(const TopoDS_Face& f, const TopTools_IndexedDataMapOfShapeListOfShape& edgeFaces) {
  std::vector<std::pair<TopoDS_Edge, TopoDS_Face>> out;
  for (const TopoDS_Edge& e : edgesOf(f)) {
    const int i = edgeFaces.FindIndex(e);
    if (!i) continue;
    for (const TopoDS_Shape& g : edgeFaces(i))
      if (!g.IsSame(f)) out.emplace_back(e, TopoDS::Face(g));
  }
  return out;
}

bool sameAxis(const gp_Ax1& a, const gp_Ax1& b, double tol) {
  return parallel(a.Direction(), b.Direction()) && gp_Lin(a).Distance(b.Location()) < tol;
}

/// Faces removed by the defeaturing (history kept to follow the other faces).
struct Removal {
  std::unique_ptr<BRepAlgoAPI_Defeaturing> algo;
  TopoDS_Shape result;
};

std::optional<Removal> removeFaces(const TopoDS_Shape& s, const std::vector<TopoDS_Face>& faces) {
  if (faces.empty()) return std::nullopt;
  Removal r;
  r.algo = std::make_unique<BRepAlgoAPI_Defeaturing>();
  try {
    r.algo->SetShape(s);
    for (const TopoDS_Face& f : faces) r.algo->AddFaceToRemove(f);
    r.algo->SetRunParallel(false);
    r.algo->SetToFillHistory(true);
    r.algo->Build();
    if (!r.algo->IsDone() || r.algo->HasErrors()) return std::nullopt;
    r.result = r.algo->Shape();
  } catch (const Standard_Failure&) {
    return std::nullopt;
  }
  int solids = 0;
  for (TopExp_Explorer ex(r.result, TopAbs_SOLID); ex.More(); ex.Next()) solids++;
  if (solids != 1 || !BRepCheck_Analyzer(r.result).IsValid() || volumeOf(r.result) <= 0) return std::nullopt;
  return r;
}

/// Faces of the result that come from `f` (itself when it was not touched).
std::vector<TopoDS_Shape> images(const Removal& r, const TopoDS_Shape& f) {
  if (r.algo->IsDeleted(f)) return {};
  std::vector<TopoDS_Shape> out;
  for (const TopoDS_Shape& m : r.algo->Modified(f)) out.push_back(m);
  if (out.empty()) out.push_back(f);
  return out;
}

/// Removes groups of faces: all at once, otherwise the groups that can be removed one by one from the original shape.
/// Returns the removal and the indices of the groups removed.
std::optional<Removal> removeGroups(const TopoDS_Shape& s, const std::vector<std::vector<TopoDS_Face>>& groups, std::vector<size_t>& removed) {
  auto all = [&](const std::vector<size_t>& which) {
    std::vector<TopoDS_Face> faces;
    for (const size_t g : which) faces.insert(faces.end(), groups[g].begin(), groups[g].end());
    return removeFaces(s, faces);
  };
  std::vector<size_t> every(groups.size());
  for (size_t i = 0; i < groups.size(); i++) every[i] = i;
  removed.clear();
  if (groups.empty()) return std::nullopt;
  if (std::optional<Removal> r = all(every)) {
    removed = every;
    return r;
  }
  std::vector<size_t> alone;
  for (size_t i = 0; i < groups.size(); i++)
    if (removeFaces(s, groups[i])) alone.push_back(i);
  if (alone.empty()) return std::nullopt;
  if (std::optional<Removal> r = all(alone)) {
    removed = alone;
    return r;
  }
  return std::nullopt;
}

// --- Fillets and chamfers ------------------------------------------------------------------------------------------

struct Blend {
  TopoDS_Face face;
  bool chamfer = false;
  /// Radius (fillet) or distance (chamfer).
  double size = 0;
  /// The two faces it joins.
  TopoDS_Face a, b;
};

std::vector<Blend> findBlends(const TopoDS_Shape& s, double tol) {
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  std::vector<Blend> out;
  const double tangent = std::cos(0.5 * kPi / 180);
  for (const TopoDS_Face& f : facesOf(s)) {
    BRepAdaptor_Surface surf(f);
    const GeomAbs_SurfaceType type = surf.GetType();
    if (type == GeomAbs_Cylinder || type == GeomAbs_Torus) {
      // A fillet: less than half a turn, tangent to (at least) two other faces along its edges.
      const double span = type == GeomAbs_Cylinder ? uSpan(f) : vSpan(f);
      if (span > kPi + 1e-6) continue;
      std::vector<TopoDS_Face> rails;
      for (const auto& [e, g] : neighbours(f, edgeFaces)) {
        const gp_Pnt p = edgeMid(e);
        const std::optional<gp_Dir> n1 = normalNear(f, p), n2 = normalNear(g, p);
        if (!n1 || !n2 || n1->Dot(*n2) < tangent) continue;
        if (std::none_of(rails.begin(), rails.end(), [&](const TopoDS_Face& r) { return r.IsSame(g); })) rails.push_back(g);
      }
      if (rails.size() != 2) continue;
      const double r = type == GeomAbs_Cylinder ? surf.Cylinder().Radius() : surf.Torus().MinorRadius();
      out.push_back({f, false, r, rails[0], rails[1]});
    } else if (type == GeomAbs_Plane) {
      // An equal-distance chamfer: two parallel straight edges bordering planar faces at the same angle, close together.
      const gp_Dir n = surf.Plane().Axis().Direction();
      struct Side {
        TopoDS_Edge e;
        TopoDS_Face g;
        double angle, length;
        gp_Lin line;
      };
      std::vector<Side> sides;
      for (const auto& [e, g] : neighbours(f, edgeFaces)) {
        BRepAdaptor_Curve c(e);
        if (c.GetType() != GeomAbs_Line) continue;
        BRepAdaptor_Surface gs(g);
        if (gs.GetType() != GeomAbs_Plane) continue;
        const gp_Pnt p = edgeMid(e);
        const std::optional<gp_Dir> n1 = normalNear(f, p), n2 = normalNear(g, p);
        if (!n1 || !n2) continue;
        const double a = n1->Angle(*n2);
        if (a < 5 * kPi / 180 || a > 85 * kPi / 180) continue;
        sides.push_back({e, g, a, edgeLength(e), c.Line()});
      }
      (void)n;
      for (size_t i = 0; i < sides.size(); i++)
        for (size_t j = i + 1; j < sides.size(); j++) {
          const Side &s1 = sides[i], &s2 = sides[j];
          if (s1.g.IsSame(s2.g) || std::abs(s1.angle - s2.angle) > 0.5 * kPi / 180) continue;
          if (!parallel(s1.line.Direction(), s2.line.Direction())) continue;
          const double w = s1.line.Distance(s2.line.Location());
          if (w < tol || w > 0.25 * std::min(s1.length, s2.length)) continue;
          out.push_back({f, true, w / (2 * std::cos(s1.angle)), s1.g, s2.g});
          i = sides.size();
          break;
        }
    }
  }
  return out;
}

/// Sharp edges of the result between the images of the two faces a blend joined: its references.
Json blendEdges(const Removal& r, const Blend& b) {
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(r.result, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  const std::vector<TopoDS_Shape> ia = images(r, b.a), ib = images(r, b.b);
  auto in = [](const std::vector<TopoDS_Shape>& v, const TopoDS_Shape& s) { return std::any_of(v.begin(), v.end(), [&](const TopoDS_Shape& x) { return x.IsSame(s); }); };
  Json out = Json::array();
  for (int i = 1; i <= edgeFaces.Extent(); i++) {
    bool hasA = false, hasB = false;
    for (const TopoDS_Shape& f : edgeFaces(i)) {
      hasA = hasA || in(ia, f);
      hasB = hasB || in(ib, f);
    }
    if (!hasA || !hasB) continue;
    const TopoDS_Edge e = TopoDS::Edge(edgeFaces.FindKey(i));
    gp_Vec t;
    const gp_Pnt p = edgeMid(e, &t);
    Json ref = {{"p", xyz(p.XYZ())}, {"size", edgeLength(e)}};
    if (t.Magnitude() > 1e-12) ref["d"] = xyz(gp_Dir(t).XYZ());
    out.push_back(std::move(ref));
  }
  return out;
}

// --- Holes ---------------------------------------------------------------------------------------------------------

struct Hole {
  gp_Ax1 axis;
  double radius = 0, lo = 0, hi = 0;
  std::vector<TopoDS_Face> faces;
  bool cone = false;
};

/// Concave cylinders of a full turn, grouped by axis and radius, with the annular faces and bottoms between them.
std::vector<Hole> findHoles(const TopoDS_Shape& s, double tol) {
  std::vector<Hole> holes;
  std::vector<TopoDS_Face> cones;
  for (const TopoDS_Face& f : facesOf(s)) {
    BRepAdaptor_Surface surf(f);
    if (surf.GetType() == GeomAbs_Cone) cones.push_back(f);
    if (surf.GetType() != GeomAbs_Cylinder) continue;
    const gp_Cylinder cyl = surf.Cylinder();
    const std::optional<std::pair<gp_Pnt, gp_Dir>> pn = facePoint(f);
    if (!pn) continue;
    const gp_Lin axis(cyl.Axis());
    gp_Vec radial(axis.Location(), pn->first);
    radial -= gp_Vec(axis.Direction()) * radial.Dot(gp_Vec(axis.Direction()));
    if (radial.Magnitude() < tol || radial.Dot(gp_Vec(pn->second)) > 0) continue;  // convex: not a hole
    const gp_Ax1 ax(cyl.Axis().Location(), canonical(cyl.Axis().Direction()));
    auto it = std::find_if(holes.begin(), holes.end(), [&](const Hole& h) { return sameAxis(h.axis, ax, tol) && std::abs(h.radius - cyl.Radius()) < tol; });
    if (it == holes.end()) {
      holes.push_back({ax, cyl.Radius(), 0, 0, {}});
      it = holes.end() - 1;
    }
    it->faces.push_back(f);
  }
  // A full turn only (a partial concave cylinder is the rounded end of a pocket: the prism keeps it).
  std::erase_if(holes, [](const Hole& h) {
    double span = 0;
    for (const TopoDS_Face& f : h.faces) span += uSpan(f);
    return span < 2 * kPi - 1e-3;
  });
  // Axial extent of each hole.
  for (Hole& h : holes) {
    h.lo = 1e300;
    h.hi = -1e300;
    const gp_XYZ o = h.axis.Location().XYZ(), d = h.axis.Direction().XYZ();
    for (const TopoDS_Face& f : h.faces) {
      TopTools_IndexedMapOfShape vs;
      TopExp::MapShapes(f, TopAbs_VERTEX, vs);
      for (int i = 1; i <= vs.Extent(); i++) {
        const double t = (BRep_Tool::Pnt(TopoDS::Vertex(vs(i))).XYZ() - o).Dot(d);
        h.lo = std::min(h.lo, t);
        h.hi = std::max(h.hi, t);
      }
    }
  }
  // Annular faces and bottoms: planes perpendicular to the axis bounded by circles of the holes of that axis only.
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(s, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  for (Hole& h : holes) {
    std::vector<TopoDS_Face> extra;
    for (const TopoDS_Face& f : std::vector<TopoDS_Face>(h.faces))
      for (const auto& [e, g] : neighbours(f, edgeFaces)) {
        if (std::any_of(h.faces.begin(), h.faces.end(), [&](const TopoDS_Face& x) { return x.IsSame(g); }) ||
            std::any_of(extra.begin(), extra.end(), [&](const TopoDS_Face& x) { return x.IsSame(g); }))
          continue;
        BRepAdaptor_Surface gs(g);
        if (gs.GetType() == GeomAbs_Cone && sameAxis(gp_Ax1(gs.Cone().Axis().Location(), canonical(gs.Cone().Axis().Direction())), h.axis, tol)) {
          extra.push_back(g);
          h.cone = true;
          continue;
        }
        if (gs.GetType() != GeomAbs_Plane || !parallel(gs.Plane().Axis().Direction(), h.axis.Direction())) continue;
        bool annulus = true;
        for (const TopoDS_Edge& ge : edgesOf(g)) {
          BRepAdaptor_Curve c(ge);
          if (c.GetType() != GeomAbs_Circle || !sameAxis(gp_Ax1(c.Circle().Location(), canonical(c.Circle().Axis().Direction())), h.axis, tol)) {
            annulus = false;
            break;
          }
          const double r = c.Circle().Radius();
          if (std::none_of(holes.begin(), holes.end(), [&](const Hole& o) { return sameAxis(o.axis, h.axis, tol) && std::abs(o.radius - r) < tol; })) {
            annulus = false;
            break;
          }
        }
        if (annulus) extra.push_back(g);
      }
    h.faces.insert(h.faces.end(), extra.begin(), extra.end());
  }
  (void)cones;
  return holes;
}

// --- Profiles ------------------------------------------------------------------------------------------------------

/// Curves of the edges of `faces` (each edge once).
Json profileOf(const TopoDS_Shape& faces, bool& approximate) {
  Json out = Json::array();
  for (const TopoDS_Edge& e : edgesOf(faces)) {
    if (BRep_Tool::Degenerated(e)) continue;
    BRepAdaptor_Curve c(e);
    const double u0 = c.FirstParameter(), u1 = c.LastParameter();
    if (c.GetType() == GeomAbs_Line) {
      const gp_Pnt a = c.Value(u0), b = c.Value(u1);
      if (a.Distance(b) > 1e-9) out.push_back({{"type", "line"}, {"a", xyz(a.XYZ())}, {"b", xyz(b.XYZ())}});
    } else if (c.GetType() == GeomAbs_Circle) {
      const gp_Circ ci = c.Circle();
      const Json base = {{"c", xyz(ci.Location().XYZ())}, {"r", ci.Radius()}, {"n", xyz(ci.Axis().Direction().XYZ())}};
      if (u1 - u0 >= 2 * kPi - 1e-9) {
        Json j = base;
        j["type"] = "circle";
        out.push_back(std::move(j));
      } else {
        Json j = base;
        j["type"] = "arc";
        j["a"] = xyz(c.Value(u0).XYZ());
        j["b"] = xyz(c.Value(u1).XYZ());
        out.push_back(std::move(j));
      }
    } else {
      approximate = true;
      constexpr int n = 24;
      for (int k = 0; k < n; k++) {
        const gp_Pnt a = c.Value(u0 + (u1 - u0) * k / n), b = c.Value(u0 + (u1 - u0) * (k + 1) / n);
        out.push_back({{"type", "line"}, {"a", xyz(a.XYZ())}, {"b", xyz(b.XYZ())}});
      }
    }
  }
  return out;
}

TopoDS_Shape unify(const TopoDS_Shape& s) {
  try {
    ShapeUpgrade_UnifySameDomain u(s, true, true, false);
    u.Build();
    return u.Shape();
  } catch (const Standard_Failure&) {
    return s;
  }
}

/// Part of the plane (bounded by ±size around `p`) inside the solid.
std::optional<TopoDS_Shape> section(const TopoDS_Shape& solid, const gp_Ax3& frame, double size, double v0 = -1) {
  try {
    const TopoDS_Face big = BRepBuilderAPI_MakeFace(gp_Pln(frame), -size, size, v0 < 0 ? -size : v0, size).Face();
    BRepAlgoAPI_Common common(solid, big);
    if (!common.IsDone() || common.HasErrors()) return std::nullopt;
    const TopoDS_Shape r = unify(common.Shape());
    if (facesOf(r).empty()) return std::nullopt;
    return r;
  } catch (const Standard_Failure&) {
    return std::nullopt;
  }
}

std::optional<TopoDS_Shape> planarBoolean(const TopoDS_Shape& a, const TopoDS_Shape& b, bool cut) {
  try {
    std::optional<TopoDS_Shape> out;
    if (cut) {
      BRepAlgoAPI_Cut op(a, b);
      if (!op.IsDone() || op.HasErrors()) return std::nullopt;
      out = op.Shape();
    } else {
      BRepAlgoAPI_Fuse op(a, b);
      if (!op.IsDone() || op.HasErrors()) return std::nullopt;
      out = op.Shape();
    }
    return unify(*out);
  } catch (const Standard_Failure&) {
    return std::nullopt;
  }
}

TopoDS_Shape moved(const TopoDS_Shape& s, const gp_Vec& v) {
  gp_Trsf t;
  t.SetTranslation(v);
  return BRepBuilderAPI_Transform(s, t, true).Shape();
}

Json planeJson(const gp_Pnt& p, const gp_Dir& n) { return {{"p", xyz(p.XYZ())}, {"n", xyz(n.XYZ())}}; }

/// Faces compatible with an extrusion along d: caps perpendicular to it, walls parallel to it.
bool prismatic(const TopoDS_Face& f, const gp_Dir& d) {
  BRepAdaptor_Surface s(f);
  switch (s.GetType()) {
    case GeomAbs_Plane: {
      const gp_Dir n = s.Plane().Axis().Direction();
      return parallel(n, d) || perpendicular(n, d);
    }
    case GeomAbs_Cylinder:
      return parallel(s.Cylinder().Axis().Direction(), d);
    case GeomAbs_SurfaceOfExtrusion:
      return parallel(s.Direction(), d);
    default:
      return false;
  }
}

/// Prism decomposition of the core: base (silhouette over the full height) and pockets (what each slab between two cap
/// levels lacks, merged over consecutive slabs). Empty if the core is not a prism along any direction.
Json prismFeatures(const TopoDS_Shape& core, double diag, double tol, bool& approximate) {
  const std::vector<TopoDS_Face> faces = facesOf(core);
  std::vector<gp_Dir> candidates;
  for (const TopoDS_Face& f : faces) {
    BRepAdaptor_Surface s(f);
    std::optional<gp_Dir> d;
    if (s.GetType() == GeomAbs_Plane) d = s.Plane().Axis().Direction();
    if (s.GetType() == GeomAbs_Cylinder) d = s.Cylinder().Axis().Direction();
    if (d && std::none_of(candidates.begin(), candidates.end(), [&](const gp_Dir& c) { return parallel(c, *d); })) candidates.push_back(canonical(*d));
  }
  std::optional<gp_Dir> best;
  double bestCaps = -1;
  for (const gp_Dir& d : candidates) {
    double caps = 0;
    bool ok = true;
    for (const TopoDS_Face& f : faces) {
      if (!prismatic(f, d)) {
        ok = false;
        break;
      }
      BRepAdaptor_Surface s(f);
      if (s.GetType() == GeomAbs_Plane && parallel(s.Plane().Axis().Direction(), d)) caps += areaOf(f);
    }
    if (!ok) continue;
    // Largest caps; on a tie (a box), Z, then Y, then X.
    const auto rank = [](const gp_Dir& v) { return std::abs(v.Z()) * 4 + std::abs(v.Y()) * 2 + std::abs(v.X()); };
    if (caps > bestCaps * (1 + 1e-9) || (std::abs(caps - bestCaps) <= bestCaps * 1e-9 && best && rank(d) > rank(*best))) {
      best = d;
      bestCaps = caps;
    }
  }
  if (!best) return Json();
  const gp_Dir d = *best;
  // Cap levels along d.
  std::vector<double> levels;
  for (const TopoDS_Face& f : faces) {
    BRepAdaptor_Surface s(f);
    if (s.GetType() == GeomAbs_Plane && parallel(s.Plane().Axis().Direction(), d)) {
      const double h = s.Plane().Location().XYZ().Dot(d.XYZ());
      if (std::none_of(levels.begin(), levels.end(), [&](double l) { return std::abs(l - h) < tol; })) levels.push_back(h);
    }
  }
  std::sort(levels.begin(), levels.end());
  if (levels.size() < 2) return Json();
  Bnd_Box box;
  BRepBndLib::Add(core, box, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  const gp_XYZ centre((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  const gp_Dir xDir = std::abs(d.Z()) < 0.9 ? gp_Dir(d.XYZ().Crossed(gp_XYZ(0, 0, 1))) : gp_Dir(gp_XYZ(1, 0, 0).Crossed(d.XYZ()).Crossed(d.XYZ()));
  auto at = [&](double h) { return gp_Pnt(centre + d.XYZ() * (h - centre.Dot(d.XYZ()))); };
  // Section of each slab, brought back to the lowest level.
  std::vector<TopoDS_Shape> regions;
  for (size_t k = 0; k + 1 < levels.size(); k++) {
    const double mid = (levels[k] + levels[k + 1]) / 2;
    std::optional<TopoDS_Shape> r = section(core, gp_Ax3(at(mid), d, xDir), diag);
    if (!r) return Json();
    regions.push_back(moved(*r, gp_Vec(d) * (levels[0] - mid)));
  }
  TopoDS_Shape silhouette = regions[0];
  for (size_t k = 1; k < regions.size(); k++) {
    std::optional<TopoDS_Shape> u = planarBoolean(silhouette, regions[k], false);
    if (!u) return Json();
    silhouette = *u;
  }
  Json features = Json::array();
  features.push_back({{"type", "base"},
                      {"method", "extrude"},
                      {"plane", planeJson(at(levels[0]), d)},
                      {"depth", levels.back() - levels.front()},
                      {"profile", profileOf(silhouette, approximate)}});
  // Pockets: missing regions per slab, followed over the consecutive slabs where they stay the same.
  struct Run {
    TopoDS_Face face;
    double area;
    size_t first, last;
  };
  std::vector<Run> runs, open;
  const double areaTol = std::max(tol * diag, 1e-9);
  for (size_t k = 0; k < regions.size(); k++) {
    std::vector<TopoDS_Face> missing;
    if (std::optional<TopoDS_Shape> m = planarBoolean(silhouette, regions[k], true))
      for (const TopoDS_Face& f : facesOf(*m))
        if (areaOf(f) > areaTol) missing.push_back(f);
    std::vector<Run> next;
    for (const TopoDS_Face& f : missing) {
      const double a = areaOf(f);
      auto same = std::find_if(open.begin(), open.end(), [&](const Run& r) {
        if (std::abs(r.area - a) > areaTol) return false;
        std::optional<TopoDS_Shape> diff = planarBoolean(r.face, f, true);
        return diff && areaOf(*diff) < areaTol;
      });
      if (same != open.end()) {
        Run r = *same;
        r.last = k;
        open.erase(same);
        next.push_back(r);
      } else
        next.push_back({f, a, k, k});
    }
    runs.insert(runs.end(), open.begin(), open.end());
    open = std::move(next);
  }
  runs.insert(runs.end(), open.begin(), open.end());
  std::stable_sort(runs.begin(), runs.end(), [](const Run& a, const Run& b) { return a.first != b.first ? a.first < b.first : a.area > b.area; });
  for (const Run& r : runs)
    features.push_back({{"type", "pocket"},
                        {"plane", planeJson(at(levels[r.first]), d)},
                        {"depth", levels[r.last + 1] - levels[r.first]},
                        {"profile", profileOf(r.face, approximate)}});
  return features;
}

/// Solid of revolution: every face planar perpendicular to the axis, or a cylinder, cone, torus or sphere on it.
Json revolveFeatures(const TopoDS_Shape& core, double diag, double tol, bool& approximate) {
  const std::vector<TopoDS_Face> faces = facesOf(core);
  std::optional<gp_Ax1> axis;
  double bestArea = -1;
  for (const TopoDS_Face& f : faces) {
    BRepAdaptor_Surface s(f);
    std::optional<gp_Ax1> a;
    if (s.GetType() == GeomAbs_Cylinder) a = s.Cylinder().Axis();
    if (s.GetType() == GeomAbs_Cone) a = s.Cone().Axis();
    if (s.GetType() == GeomAbs_Torus) a = s.Torus().Axis();
    if (a && areaOf(f) > bestArea) {
      bestArea = areaOf(f);
      axis = gp_Ax1(a->Location(), canonical(a->Direction()));
    }
  }
  if (!axis) return Json();
  for (const TopoDS_Face& f : faces) {
    BRepAdaptor_Surface s(f);
    bool ok = false;
    switch (s.GetType()) {
      case GeomAbs_Plane:
        ok = parallel(s.Plane().Axis().Direction(), axis->Direction());
        break;
      case GeomAbs_Cylinder:
        ok = sameAxis(s.Cylinder().Axis(), *axis, tol);
        break;
      case GeomAbs_Cone:
        ok = sameAxis(s.Cone().Axis(), *axis, tol);
        break;
      case GeomAbs_Torus:
        ok = sameAxis(s.Torus().Axis(), *axis, tol);
        break;
      case GeomAbs_Sphere:
        ok = gp_Lin(*axis).Distance(s.Sphere().Location()) < tol;
        break;
      default:
        break;
    }
    if (!ok) return Json();
  }
  Bnd_Box box;
  BRepBndLib::Add(core, box, false);
  double x0, y0, z0, x1, y1, z1;
  box.Get(x0, y0, z0, x1, y1, z1);
  const gp_Pnt centre((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  // Origin on the axis, level with the centre of the part; half-plane on the side of the radial direction.
  const gp_Lin line(*axis);
  const gp_XYZ a = axis->Direction().XYZ();
  const gp_Pnt o(axis->Location().XYZ() + a * (centre.XYZ() - axis->Location().XYZ()).Dot(a));
  const gp_Dir radial = std::abs(a.Z()) < 0.9 ? gp_Dir(gp_XYZ(0, 0, 1).Crossed(a).Crossed(a).Reversed()) : gp_Dir(gp_XYZ(1, 0, 0) - a * a.X());
  const gp_Dir n = gp_Dir(a.Crossed(radial.XYZ()));
  // Frame of the half-plane: X along the axis, Y radial (normal = X × Y).
  const std::optional<TopoDS_Shape> half = section(core, gp_Ax3(o, n, gp_Dir(a)), diag, 0);
  if (!half) return Json();
  Json features = Json::array();
  features.push_back({{"type", "base"},
                      {"method", "revolve"},
                      {"plane", planeJson(o, n)},
                      {"axis", {{"p", xyz(o.XYZ())}, {"d", xyz(a)}}},
                      {"profile", profileOf(*half, approximate)}});
  return features;
}

}  // namespace

Json recognizeFeatures(const TopoDS_Shape& solid) {
  Bnd_Box box;
  BRepBndLib::Add(solid, box, false);
  const double diag = box.IsVoid() ? 1 : std::sqrt(box.SquareExtent());
  const double tol = std::max(1e-6, diag * 1e-7);
  Json unrecognized = Json::array();
  bool approximate = false;

  // 1. Fillets and chamfers.
  TopoDS_Shape s = solid;
  std::vector<Blend> blends = findBlends(s, tol);
  Json blendFeatures = Json::array();
  {
    std::vector<std::vector<TopoDS_Face>> groups;
    for (const Blend& b : blends) groups.push_back({b.face});
    std::vector<size_t> removed;
    if (std::optional<Removal> r = removeGroups(s, groups, removed)) {
      // Grouped by kind and size: one chamfer or fillet feature per distance or radius.
      std::map<std::pair<int, long long>, Json> byKind;
      size_t lost = 0;
      for (const size_t i : removed) {
        const Blend& b = blends[i];
        Json edges = blendEdges(*r, b);
        if (edges.empty()) {
          lost++;
          continue;
        }
        auto [it, added] = byKind.try_emplace({b.chamfer ? 0 : 1, std::llround(b.size / tol)},
                                              Json{{"type", b.chamfer ? "chamfer" : "fillet"}, {b.chamfer ? "distance" : "radius", b.size}, {"edges", Json::array()}});
        for (Json& e : edges) it->second["edges"].push_back(std::move(e));
      }
      for (auto& [k, f] : byKind) blendFeatures.push_back(std::move(f));
      if (lost) unrecognized.push_back({{"what", "blend"}, {"faces", lost}});
      s = r->result;
    }
    if (removed.size() < blends.size()) unrecognized.push_back({{"what", "blend"}, {"faces", blends.size() - removed.size()}});
  }

  // 2. Holes.
  Json holeFeatures = Json::array();
  {
    std::vector<Hole> holes = findHoles(s, tol);
    std::vector<std::vector<TopoDS_Face>> groups;
    for (const Hole& h : holes) groups.push_back(h.faces);
    // Faces shared by two holes of a stack (counterbore step): removed once, with the first one.
    std::vector<size_t> removed;
    if (std::optional<Removal> r = removeGroups(s, groups, removed)) {
      size_t cones = 0;
      for (const size_t i : removed) {
        const Hole& h = holes[i];
        const gp_Pnt p(h.axis.Location().XYZ() + h.axis.Direction().XYZ() * h.lo);
        holeFeatures.push_back({{"type", "hole"},
                                {"plane", planeJson(p, h.axis.Direction())},
                                {"depth", h.hi - h.lo},
                                {"diameter", 2 * h.radius},
                                {"center", xyz(p.XYZ())}});
        if (h.cone) cones++;
      }
      if (cones) unrecognized.push_back({{"what", "cone"}, {"faces", cones}});
      s = r->result;
    }
    if (removed.size() < holes.size()) unrecognized.push_back({{"what", "hole"}, {"faces", holes.size() - removed.size()}});
  }

  // 3. Base and pockets: a prism, otherwise a solid of revolution.
  std::string kind = "prism";
  Json core = prismFeatures(s, diag, tol, approximate);
  if (core.is_null()) {
    kind = "revolve";
    core = revolveFeatures(s, diag, tol, approximate);
  }
  if (core.is_null()) {
    kind = "none";
    unrecognized.push_back({{"what", "shape"}, {"faces", facesOf(s).size()}});
  }
  Json features = Json::array();
  if (!core.is_null()) {
    for (Json& f : core) features.push_back(std::move(f));
    for (Json& f : holeFeatures) features.push_back(std::move(f));
    // Chamfers before fillets (a fillet often runs along a chamfered edge last).
    for (Json& f : blendFeatures)
      if (f["type"] == "chamfer") features.push_back(f);
    for (Json& f : blendFeatures)
      if (f["type"] == "fillet") features.push_back(f);
    if (approximate)
      for (Json& f : features)
        if (f.contains("profile")) f["approximate"] = true;
  }
  return {{"kind", kind}, {"volume", volumeOf(solid)}, {"features", std::move(features)}, {"unrecognized", std::move(unrecognized)}};
}

}  // namespace cad
