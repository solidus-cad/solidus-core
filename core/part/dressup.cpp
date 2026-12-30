// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Fillets, chamfers and shell. The created faces are named by the element they come from:
//   - fillet, chamfer: by the edge (or the vertex), "<id>/fillet(e(A|B))";
//   - shell: by the offset face, "<id>/shell(A)".
// Fillets: constant radius, variable radius along each contour (start, end and table of intermediate radii), or
// between two sets of adjacent faces. Chamfers: equal distances, two distances, or distance and angle.
#include "part/features.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepFilletAPI_MakeChamfer.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepOffsetAPI_MakeThickSolid.hxx>
#include <BRepTools_History.hxx>
#include <BRep_Tool.hxx>
#include <TColgp_Array1OfPnt2d.hxx>
#include <TopTools_IndexedDataMapOfShapeListOfShape.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopTools_ListOfShape.hxx>
#include <TopoDS.hxx>
#include <Standard_Failure.hxx>
#include <TopoDS_Vertex.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <optional>
#include <set>
#include <sstream>
#include <vector>

namespace cad {
namespace {

/// Body resulting from an operation on `prev`, named by its history.
template <class Algo>
Body named(const BuildContext& ctx, const Body& prev, Algo& mk, std::string_view tag) {
  TopTools_ListOfShape args;
  args.Append(prev.shape);
  BRepTools_History history(args, mk);
  Body out;
  out.shape = mk.Shape();
  const std::string prefix = std::string(tag) + "(";
  out.names = TopoNames::derive(out.shape, {{&prev.shape, &prev.names}}, history,
                                [&](const std::string& origin) { return ctx.name(prefix + origin + ")"); });
  return out;
}

template <class Algo>
Body finish(const BuildContext& ctx, const Body& prev, Algo& mk, std::string_view tag) {
  mk.Build();
  if (!mk.IsDone()) throw FeatureError(std::string(tag == "fillet" ? "Le congé" : "Le chanfrein") + " a échoué");
  return named(ctx, prev, mk, tag);
}

/// Designated edges (references), or all the edges if none is designated.
template <class Fn>
void withEdges(const BuildContext& ctx, const Body& prev, Fn add) {
  if (!hasRefs(ctx, TopAbs_EDGE)) {
    TopTools_IndexedMapOfShape edges;
    TopExp::MapShapes(prev.shape, TopAbs_EDGE, edges);
    for (int i = 1; i <= edges.Extent(); i++) add(TopoDS::Edge(edges(i)));
    return;
  }
  for (const TopoDS_Shape& e : resolveRefs(ctx, prev, TopAbs_EDGE)) add(TopoDS::Edge(e));
}

/// Variable radius: `radius` at the start of each contour, `radius2` at its end, and the rows of the table `points`
/// (position along the contour in %, radius). Start: the end of the contour closest to the origin of the part.
void variableRadius(const BuildContext& ctx, BRepFilletAPI_MakeFillet& mk) {
  const double r1 = ctx.positive("radius");
  const double r2 = ctx.positive("radius2");
  std::vector<std::pair<double, double>> inner;
  for (const std::vector<double>& row : paramTable(ctx, "points")) {
    if (row.size() < 2 || !std::isfinite(row[0]) || !std::isfinite(row[1])) throw FeatureError("Tableau des rayons : chaque ligne demande une position et un rayon");
    if (row[0] <= 0 || row[0] >= 100) throw FeatureError("Tableau des rayons : les positions doivent être comprises entre 0 et 100 %");
    if (row[1] <= 0) throw FeatureError("Tableau des rayons : les rayons doivent être strictement positifs");
    inner.emplace_back(row[0] / 100, row[1]);
  }
  std::sort(inner.begin(), inner.end());
  for (size_t k = 1; k < inner.size(); k++)
    if (inner[k].first - inner[k - 1].first < 1e-9) throw FeatureError("Tableau des rayons : deux lignes ont la même position");
  for (int ic = 1; ic <= mk.NbContours(); ic++) {
    // Contour oriented from its first vertex; reversed if its last vertex is closer to the origin.
    const TopoDS_Vertex first = mk.FirstVertex(ic), last = mk.LastVertex(ic);
    const bool flip = !mk.Closed(ic) && BRep_Tool::Pnt(last).Distance(gp::Origin()) < BRep_Tool::Pnt(first).Distance(gp::Origin()) - 1e-9;
    std::vector<std::pair<double, double>> pts{{0, r1}, {1, r2}};
    pts.insert(pts.end(), inner.begin(), inner.end());
    for (auto& [u, r] : pts)
      if (flip) u = 1 - u;
    std::sort(pts.begin(), pts.end());
    TColgp_Array1OfPnt2d law(1, static_cast<int>(pts.size()));
    for (size_t k = 0; k < pts.size(); k++) law.SetValue(static_cast<int>(k) + 1, gp_Pnt2d(pts[k].first, pts[k].second));
    for (int e = 1; e <= mk.NbEdges(ic); e++) mk.SetRadius(law, ic, e);
  }
}

/// Depth of a face from a straight edge: farthest distance of its vertices to the edge line (null for a curved edge).
std::optional<double> faceDepth(const TopoDS_Edge& e, const TopoDS_Face& f) {
  BRepAdaptor_Curve c(e);
  if (c.GetType() != GeomAbs_Line) return std::nullopt;
  const gp_Lin line = c.Line();
  TopTools_IndexedMapOfShape vertices;
  TopExp::MapShapes(f, TopAbs_VERTEX, vertices);
  double depth = 0;
  for (int i = 1; i <= vertices.Extent(); i++) depth = std::max(depth, line.Distance(BRep_Tool::Pnt(TopoDS::Vertex(vertices(i)))));
  return depth > 0 ? std::optional<double>(depth) : std::nullopt;
}

std::string mm(double v) {
  std::ostringstream out;
  out.precision(6);
  out << v;
  return out.str();
}

}  // namespace

std::vector<std::vector<double>> paramTable(const BuildContext& ctx, std::string_view key) {
  std::vector<std::vector<double>> rows;
  const Json& prepared = ctx.feature().prepared;
  const auto tables = prepared.find("tables");
  if (tables == prepared.end() || !tables->is_object()) return rows;
  const auto t = tables->find(std::string(key));
  if (t == tables->end() || !t->is_array()) return rows;
  for (const Json& row : *t) {
    std::vector<double> r;
    for (const Json& c : row) r.push_back(c.is_number() ? c.get<double>() : std::nan(""));
    rows.push_back(std::move(r));
  }
  return rows;
}

FeatureOutput buildFillet(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps sur lequel appliquer le congé");
  const double r = ctx.positive("radius");
  BRepFilletAPI_MakeFillet mk(prev->shape);
  withEdges(ctx, *prev, [&](const TopoDS_Edge& e) { mk.Add(r, e); });
  if (ctx.str("mode") == "variable") variableRadius(ctx, mk);
  return finish(ctx, *prev, mk, "fillet");
}

/// Fillet between two sets of faces: the edges shared by a face of each set (fillet of adjacent faces). Faces that do
/// not touch (fillet bridging a gap) are not supported: OCCT has no B-rep algorithm for it on solids.
FeatureOutput buildFaceFillet(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps sur lequel appliquer le congé");
  const double r = ctx.positive("radius");
  const std::vector<TopoDS_Shape> a = resolveRefs(ctx.feature().refs, *prev, TopAbs_FACE, "faces1");
  const std::vector<TopoDS_Shape> b = resolveRefs(ctx.feature().refs, *prev, TopAbs_FACE, "faces2");
  if (a.empty() || b.empty()) throw FeatureError("Choisissez les faces des deux côtés du congé");
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(prev->shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  auto in = [](const std::vector<TopoDS_Shape>& set, const TopoDS_Shape& f) {
    return std::any_of(set.begin(), set.end(), [&](const TopoDS_Shape& g) { return g.IsSame(f); });
  };
  BRepFilletAPI_MakeFillet mk(prev->shape);
  int n = 0;
  for (int i = 1; i <= edgeFaces.Extent(); i++) {
    bool inA = false, inB = false;
    for (const TopoDS_Shape& f : edgeFaces(i)) {
      inA = inA || in(a, f);
      inB = inB || in(b, f);
    }
    if (inA && inB) {
      mk.Add(r, TopoDS::Edge(edgeFaces.FindKey(i)));
      n++;
    }
  }
  if (n == 0) throw FeatureError("Les deux jeux de faces ne se touchent pas : le congé de faces demande des faces voisines");
  return finish(ctx, *prev, mk, "fillet");
}

FeatureOutput buildChamfer(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps sur lequel appliquer le chanfrein");
  const double d = ctx.positive("distance");
  const std::string mode = ctx.str("mode");
  const bool asymmetric = mode == "twoDistances" || mode == "distanceAngle";
  // Asymmetric chamfer: `distance` is measured on the reference face of each edge, the first face found around it
  // (the other one with `flip`); the second distance, or the angle from this face, gives the other side.
  const double d2 = mode == "twoDistances" ? ctx.positive("distance2") : 0;
  double angle = 0;
  if (mode == "distanceAngle") {
    angle = ctx.num("angle");
    if (angle <= 0 || angle >= 90) throw FeatureError("L'angle du chanfrein doit être compris entre 0 et 90°");
    angle *= std::numbers::pi / 180;
  }
  const bool flip = ctx.str("flip") == "yes";
  TopTools_IndexedDataMapOfShapeListOfShape edgeFaces;
  TopExp::MapShapesAndAncestors(prev->shape, TopAbs_EDGE, TopAbs_FACE, edgeFaces);
  std::vector<TopoDS_Edge> edges;
  withEdges(ctx, *prev, [&](const TopoDS_Edge& e) { edges.push_back(e); });
  auto facesOf = [&](const TopoDS_Edge& e) {
    std::vector<TopoDS_Face> faces;
    const int i = edgeFaces.FindIndex(e);
    if (i == 0) return faces;
    for (const TopoDS_Shape& f : edgeFaces(i))
      if (std::none_of(faces.begin(), faces.end(), [&](const TopoDS_Face& g) { return g.IsSame(f); })) faces.push_back(TopoDS::Face(f));
    return faces;
  };
  // Chamfer over the whole depth of a neighbouring face (the face would disappear): OCCT cannot remove the face. Such a
  // distance is kept just short of the depth on a second try (1e-4 of it, at least 1e-4 mm), the face left as a sliver.
  double reached = 0, depthReached = 0;
  auto clamped = [&](double dist, const TopoDS_Edge& e, const TopoDS_Face& f, bool clamp) {
    const std::optional<double> depth = faceDepth(e, f);
    if (!depth || dist < *depth * (1 - 1e-9)) return dist;
    reached = dist;
    depthReached = *depth;
    return clamp ? *depth - std::max(1e-4, 1e-4 * *depth) : dist;
  };
  auto build = [&](bool clamp) {
    BRepFilletAPI_MakeChamfer mk(prev->shape);
    for (const TopoDS_Edge& e : edges) {
      const std::vector<TopoDS_Face> faces = facesOf(e);
      if (!asymmetric) {
        const double a = faces.size() == 2 ? clamped(d, e, faces[0], clamp) : d;
        const double b = faces.size() == 2 ? clamped(d, e, faces[1], clamp) : d;
        if (a == d && b == d) mk.Add(d, e);
        else mk.Add(a, b, e, faces[0]);
        continue;
      }
      if (faces.size() != 2) continue;  // free or seam edge: no chamfer
      const TopoDS_Face& ref = faces[flip ? 1 : 0];
      const TopoDS_Face& other = faces[flip ? 0 : 1];
      if (mode == "twoDistances") mk.Add(clamped(d, e, ref, clamp), clamped(d2, e, other, clamp), e, ref);
      else mk.AddDA(clamped(d, e, ref, clamp), angle, e, ref);
    }
    return finish(ctx, *prev, mk, "chamfer");
  };
  try {
    return build(false);
  } catch (const FeatureError&) {
    if (reached <= 0) throw;
  } catch (const Standard_Failure&) {
    if (reached <= 0) throw;
  }
  try {
    return build(true);
  } catch (const FeatureError&) {
  } catch (const Standard_Failure&) {
  }
  throw FeatureError("Le chanfrein a échoué : la distance (" + mm(reached) + " mm) couvre toute la face voisine (" + mm(depthReached) +
                     " mm) ; prendre une distance un peu plus petite, ou enlever la matière par une esquisse extrudée en enlèvement");
}

/// Shell: hollows out the body keeping a constant thickness; the designated faces are removed (opened).
FeatureOutput buildShell(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps à évider");
  const double t = ctx.positive("thickness");
  TopTools_ListOfShape open;
  for (const TopoDS_Shape& f : resolveRefs(ctx, *prev, TopAbs_FACE)) open.Append(f);
  // Thickness toward the inside: negative offset.
  const double sign = ctx.str("direction") == "outside" ? 1 : -1;
  BRepOffsetAPI_MakeThickSolid mk;
  mk.MakeThickSolidByJoin(prev->shape, open, sign * t, 1e-3, BRepOffset_Skin, false, false, GeomAbs_Intersection, false);
  if (!mk.IsDone()) throw FeatureError("La coque a échoué (épaisseur trop grande par rapport aux rayons ?)");
  return named(ctx, *prev, mk, "shell");
}

}  // namespace cad
