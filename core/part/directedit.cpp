// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Direct editing: changes of the body by its faces, whatever built them (features of the tree or an imported STEP
// body without history).
//   - delete faces: the faces are removed and the neighbouring faces extended until they close the solid again
//     (BRepAlgoAPI_Defeaturing): a hole, a fillet, a boss disappears;
//   - move a hole (or a boss): the faces of the form are removed as above, the volume they enclosed (hole: what the
//     filled body has more; boss: what it has less) is moved by a vector and put back;
//   - offset faces: the faces move along their normal by a distance, the neighbours follow (BRepOffset_MakeOffset with
//     an offset on these faces only).
// The faces keep their names through the history of each step; the faces of a moved form keep those of the form.
#include "part/features.hpp"
#include "part/surftools.hpp"

#include <BRepAdaptor_Surface.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Defeaturing.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepOffset_MakeOffset.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepTools_History.hxx>
#include <Standard_Failure.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <gp_Trsf.hxx>

#include <algorithm>
#include <cmath>
#include <memory>
#include <string>
#include <vector>

namespace cad {
namespace {

/// Picked faces of the group `group` (at least one).
std::vector<TopoDS_Shape> pickedFaces(const BuildContext& ctx, const Body& body, const char* group) {
  const std::vector<TopoDS_Shape> faces = resolveRefs(ctx.feature().refs, body, TopAbs_FACE, group);
  if (faces.empty()) throw FeatureError("Choisissez les faces à modifier");
  return faces;
}

/// Solid of the body without the faces (neighbours extended), with its history; FeatureError if it cannot close.
struct Defeatured {
  TopoDS_Shape shape;
  Handle(BRepTools_History) history;
};

Defeatured defeature(const TopoDS_Shape& body, const std::vector<TopoDS_Shape>& faces) {
  BRepAlgoAPI_Defeaturing algo;
  try {
    algo.SetShape(body);
    for (const TopoDS_Shape& f : faces) algo.AddFaceToRemove(f);
    algo.SetRunParallel(false);
    algo.SetToFillHistory(true);
    algo.Build();
  } catch (const Standard_Failure&) {
    throw FeatureError("Les faces voisines ne se prolongent pas pour refermer le solide : choisissez toutes les faces de la forme");
  }
  if (!algo.IsDone() || algo.HasErrors())
    throw FeatureError("Les faces voisines ne se prolongent pas pour refermer le solide : choisissez toutes les faces de la forme");
  const TopoDS_Shape valid = surf::validSolid(algo.Shape());
  if (valid.IsNull()) throw FeatureError("La suppression des faces donne un solide invalide");
  return {algo.Shape(), algo.History()};
}

/// Result of a boolean operation (cut or fuse) of two named shapes, with the names derived from its history.
Body booleanOf(const BuildContext& ctx, const Body& a, const Body& b, bool cut, const char* tag) {
  std::unique_ptr<BRepAlgoAPI_BooleanOperation> algo;
  if (cut)
    algo = std::make_unique<BRepAlgoAPI_Cut>();
  else
    algo = std::make_unique<BRepAlgoAPI_Fuse>();
  TopTools_ListOfShape args, tools;
  args.Append(a.shape);
  tools.Append(b.shape);
  algo->SetArguments(args);
  algo->SetTools(tools);
  algo->Build();
  if (!algo->IsDone() || algo->HasErrors()) throw FeatureError("L'opération booléenne a échoué");
  algo->SimplifyResult(true, true);
  TopTools_ListOfShape all = args;
  all.Append(b.shape);
  const BRepTools_History history(all, *algo);
  Body out;
  out.shape = algo->Shape();
  out.names = TopoNames::derive(out.shape, {{&a.shape, &a.names}, {&b.shape, &b.names}}, history,
                                [&](const std::string& origin) { return ctx.name(std::string(tag) + "(" + origin + ")"); });
  return out;
}

}  // namespace

FeatureOutput buildDeleteFace(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps à modifier");
  const Defeatured d = defeature(prev->shape, pickedFaces(ctx, *prev, "faces"));
  Body out;
  out.shape = d.shape;
  out.names = TopoNames::derive(out.shape, {{&prev->shape, &prev->names}}, *d.history,
                                [&](const std::string& origin) { return ctx.name("deleteFace(" + origin + ")"); });
  return out;
}

FeatureOutput buildMoveHole(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps à modifier");
  const gp_Vec move(ctx.num("dx"), ctx.num("dy"), ctx.num("dz"));
  if (move.Magnitude() < 1e-9) throw FeatureError("Le déplacement est nul");
  const Defeatured d = defeature(prev->shape, pickedFaces(ctx, *prev, "faces"));
  Body filled;
  filled.shape = d.shape;
  filled.names = TopoNames::derive(filled.shape, {{&prev->shape, &prev->names}}, *d.history,
                                   [&](const std::string& origin) { return ctx.name("fill(" + origin + ")"); });
  // Form: the hole is what the filled body has more, a boss what it has less. Its faces keep the names of the form.
  const double before = surf::volumeOf(prev->shape), after = surf::volumeOf(filled.shape);
  const double tiny = 1e-6 * std::max(1.0, std::abs(before));
  if (std::abs(after - before) < tiny) throw FeatureError("Les faces choisies n'entourent aucun volume : choisissez les faces d'un trou ou d'un bossage");
  const bool hole = after > before;
  const Body form = hole ? booleanOf(ctx, filled, *prev, true, "form") : booleanOf(ctx, *prev, filled, true, "form");
  // Form moved (copy), names carried by the transformation.
  gp_Trsf t;
  t.SetTranslation(move);
  BRepBuilderAPI_Transform tr(form.shape, t, true);
  if (!tr.IsDone()) throw FeatureError("Le déplacement a échoué");
  TopTools_ListOfShape formArgs;
  formArgs.Append(form.shape);
  const BRepTools_History moved(formArgs, tr);
  Body placed;
  placed.shape = tr.Shape();
  placed.names = TopoNames::derive(placed.shape, {{&form.shape, &form.names}}, moved,
                                   [&](const std::string& origin) { return ctx.name("moved(" + origin + ")"); });
  Body out = booleanOf(ctx, filled, placed, hole, "move");
  if (surf::validSolid(out.shape).IsNull()) throw FeatureError("Le déplacement donne un solide invalide (forme sortie du corps ?)");
  return out;
}

/// Offset of planar faces by prisms (neighbours perpendicular to them): added out, removed in. The far face of each
/// prism takes the name of its face.
static Body offsetByPrisms(const BuildContext& ctx, const Body& prev, const std::vector<TopoDS_Shape>& faces, double distance) {
  Body out = prev;
  for (const TopoDS_Shape& f : faces) {
    const TopoDS_Face face = TopoDS::Face(f);
    BRepAdaptor_Surface s(face, false);
    if (s.GetType() != GeomAbs_Plane) throw FeatureError("Le décalage des faces a échoué (distance trop grande pour les faces voisines ?)");
    gp_Pnt2d uv;
    surf::innerPoint(face, &uv);
    const gp_Vec n = surf::normalAt(face, uv).Normalized();
    BRepPrimAPI_MakePrism mk(face, n * distance, true);
    if (!mk.IsDone()) throw FeatureError("Le décalage des faces a échoué (distance trop grande pour les faces voisines ?)");
    Body tool;
    tool.shape = mk.Shape();
    nameByRank(ctx, tool.names, tool.shape, "offset");
    if (const std::string* name = prev.names.face(face)) tool.names.set(mk.LastShape(), *name);
    // The original face disappears in the operation: the far face of the prism carries its name.
    Body cleared = out;
    cleared.names = TopoNames();
    TopTools_IndexedMapOfShape all;
    TopExp::MapShapes(out.shape, TopAbs_FACE, all);
    for (int i = 1; i <= all.Extent(); i++)
      if (!all(i).IsSame(face))
        if (const std::string* nm = out.names.face(all(i))) cleared.names.set(all(i), *nm);
    out = booleanOf(ctx, cleared, tool, distance < 0, "offset");
  }
  return out;
}

FeatureOutput buildOffsetFace(const BuildContext& ctx) {
  const Body* prev = ctx.prev();
  if (!prev) throw FeatureError("Aucun corps à modifier");
  const double distance = ctx.num("distance");
  if (std::abs(distance) < 1e-9) throw FeatureError("La distance est nulle");
  const std::vector<TopoDS_Shape> faces = pickedFaces(ctx, *prev, "faces");
  // Offset of these faces only (neighbours extended or trimmed); otherwise prisms on planar faces.
  BRepOffset_MakeOffset mk;
  TopoDS_Shape valid;
  try {
    mk.Initialize(prev->shape, 0, 1e-6, BRepOffset_Skin, false, false, GeomAbs_Intersection, false);
    for (const TopoDS_Shape& f : faces) mk.SetOffsetOnFace(TopoDS::Face(f), distance);
    mk.MakeOffsetShape();
    if (mk.IsDone()) valid = surf::validSolid(mk.Shape());
    const double expected = surf::volumeOf(prev->shape);
    if (!valid.IsNull() && std::abs(surf::volumeOf(valid) - expected) < 1e-9 * std::max(1.0, expected)) valid.Nullify();
  } catch (const Standard_Failure&) {
    valid.Nullify();
  }
  if (valid.IsNull()) {
    Body out = offsetByPrisms(ctx, *prev, faces, distance);
    if (surf::validSolid(out.shape).IsNull()) throw FeatureError("Le décalage des faces donne un solide invalide");
    return out;
  }
  // Every face is modified (moved or trimmed): the offset faces are reported as generated, which would rename them.
  BRepTools_History history;
  TopTools_IndexedMapOfShape subs;
  TopExp::MapShapes(prev->shape, TopAbs_FACE, subs);
  for (int i = 1; i <= subs.Extent(); i++) {
    bool kept = false;
    for (const TopTools_ListOfShape* l : {&mk.Modified(subs(i)), &mk.Generated(subs(i))})
      for (const TopoDS_Shape& g : *l)
        if (g.ShapeType() == TopAbs_FACE) {
          history.AddModified(subs(i), g);
          kept = true;
        }
    if (!kept && mk.IsDeleted(subs(i))) history.Remove(subs(i));
  }
  Body out;
  out.shape = valid;
  out.names = TopoNames::derive(out.shape, {{&prev->shape, &prev->names}}, history,
                                [&](const std::string& origin) { return ctx.name("offset(" + origin + ")"); });
  return out;
}

}  // namespace cad
