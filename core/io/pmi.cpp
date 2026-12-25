// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// STEP AP242 with semantic PMI (3D dimensions), without XCAF: the pruned OCCT has no STEPCAFControl (see
// CONCEPTION.md, "Pruned OCCT"), but the AP242 entities (StepShape, StepDimTol, StepAP242) are part of TKDESTEP. The
// shape is transferred by STEPControl_Writer in the AP242 schema, then each dimension is added to its model the way
// STEPCAFControl_Writer writes it (writeShapeAspect, WriteDimValues):
//   SHAPE_ASPECT (of the PRODUCT_DEFINITION_SHAPE) + GEOMETRIC_ITEM_SPECIFIC_USAGE (→ the ADVANCED_FACE)
//   DIMENSIONAL_SIZE ("diameter", "radius") | DIMENSIONAL_LOCATION ("linear distance") | ANGULAR_LOCATION
//   DIMENSIONAL_CHARACTERISTIC_REPRESENTATION → SHAPE_DIMENSION_REPRESENTATION ("nominal value")
//   PLUS_MINUS_TOLERANCE → TOLERANCE_VALUE (lower / upper bound) | LIMITS_AND_FITS ("H", "hole", "7")
// Nominal values: the exact radius of the face, or the exact distance between parallel planes, when the value measured
// by the application (on the display mesh) is within 1 % of it; otherwise the value given.
// Graphic presentation (when the dimension gives its lines and label): polylines of the lines and of the text (stroke
// font) in a DRAUGHTING_CALLOUT on an ANNOTATION_PLANE, in a DRAUGHTING_MODEL, linked to the semantic dimension by a
// DRAUGHTING_MODEL_ITEM_ASSOCIATION (CAx-IF recommended practices for PMI, polyline presentation).
#include "io/pmi.hpp"

#include <BRepAdaptor_Surface.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_MakeVertex.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepGProp_Face.hxx>
#include <Bnd_Box.hxx>
#include <DESTEP_Parameters.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <Interface_EntityIterator.hxx>
#include <Interface_Graph.hxx>
#include <Interface_HGraph.hxx>
#include <STEPConstruct.hxx>
#include <STEPControl_Writer.hxx>
#include <StepAP242_DraughtingModelItemAssociation.hxx>
#include <StepBasic_SizeSelect.hxx>
#include <StepGeom_Axis2Placement3d.hxx>
#include <StepGeom_CartesianPoint.hxx>
#include <StepGeom_Direction.hxx>
#include <StepGeom_HArray1OfCartesianPoint.hxx>
#include <StepGeom_Plane.hxx>
#include <StepGeom_Polyline.hxx>
#include <StepShape_GeometricCurveSet.hxx>
#include <StepShape_GeometricSetSelect.hxx>
#include <StepShape_HArray1OfGeometricSetSelect.hxx>
#include <StepVisual_AnnotationCurveOccurrence.hxx>
#include <StepVisual_AnnotationPlane.hxx>
#include <StepVisual_AnnotationPlaneElement.hxx>
#include <StepVisual_CurveStyle.hxx>
#include <StepVisual_CurveStyleFontSelect.hxx>
#include <StepVisual_DraughtingCallout.hxx>
#include <StepVisual_DraughtingCalloutElement.hxx>
#include <StepVisual_DraughtingModel.hxx>
#include <StepVisual_DraughtingPreDefinedColour.hxx>
#include <StepVisual_DraughtingPreDefinedCurveFont.hxx>
#include <StepVisual_HArray1OfAnnotationPlaneElement.hxx>
#include <StepVisual_HArray1OfDraughtingCalloutElement.hxx>
#include <StepVisual_HArray1OfPresentationStyleAssignment.hxx>
#include <StepVisual_HArray1OfPresentationStyleSelect.hxx>
#include <StepVisual_PreDefinedItem.hxx>
#include <StepVisual_PresentationStyleAssignment.hxx>
#include <StepVisual_PresentationStyleSelect.hxx>
#include <TColStd_HArray1OfReal.hxx>
#include <StepAP242_GeometricItemSpecificUsage.hxx>
#include <StepAP242_ItemIdentifiedRepresentationUsageDefinition.hxx>
#include <StepBasic_ConversionBasedUnitAndLengthUnit.hxx>
#include <StepBasic_ConversionBasedUnitAndPlaneAngleUnit.hxx>
#include <StepBasic_HArray1OfNamedUnit.hxx>
#include <StepBasic_MeasureValueMember.hxx>
#include <StepBasic_MeasureWithUnit.hxx>
#include <StepBasic_SiUnitAndLengthUnit.hxx>
#include <StepBasic_SiUnitAndPlaneAngleUnit.hxx>
#include <StepBasic_Unit.hxx>
#include <StepData_StepModel.hxx>
#include <StepGeom_GeomRepContextAndGlobUnitAssCtxAndGlobUncertaintyAssCtx.hxx>
#include <StepGeom_GeometricRepresentationContextAndGlobalUnitAssignedContext.hxx>
#include <StepRepr_HArray1OfRepresentationItem.hxx>
#include <StepRepr_ProductDefinitionShape.hxx>
#include <StepRepr_PropertyDefinition.hxx>
#include <StepRepr_ReprItemAndLengthMeasureWithUnit.hxx>
#include <StepRepr_ReprItemAndPlaneAngleMeasureWithUnit.hxx>
#include <StepRepr_RepresentationContext.hxx>
#include <StepRepr_RepresentationItem.hxx>
#include <StepRepr_ShapeAspect.hxx>
#include <StepRepr_ShapeRepresentationRelationship.hxx>
#include <StepShape_AngularLocation.hxx>
#include <StepShape_DimensionalCharacteristic.hxx>
#include <StepShape_DimensionalCharacteristicRepresentation.hxx>
#include <StepShape_DimensionalLocation.hxx>
#include <StepShape_DimensionalSize.hxx>
#include <StepShape_LimitsAndFits.hxx>
#include <StepShape_PlusMinusTolerance.hxx>
#include <StepShape_ShapeDefinitionRepresentation.hxx>
#include <StepShape_ShapeDimensionRepresentation.hxx>
#include <StepShape_ShapeRepresentation.hxx>
#include <StepShape_ToleranceMethodDefinition.hxx>
#include <StepShape_ToleranceValue.hxx>
#include <StepShape_TopologicalRepresentationItem.hxx>
#include <StepGeom_GeometricRepresentationItem.hxx>
#include <TCollection_HAsciiString.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <Transfer_FinderProcess.hxx>
#include <XSControl_TransferWriter.hxx>
#include <XSControl_WorkSession.hxx>
#include <gp_Pnt.hxx>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <map>
#include <numbers>
#include <optional>
#include <sstream>
#include <string>
#include <vector>
#include <stdexcept>

namespace cad {
namespace {

gp_Pnt pointOf(const Json& j) { return gp_Pnt(j.at(0).get<double>(), j.at(1).get<double>(), j.at(2).get<double>()); }
Handle(TCollection_HAsciiString) str(const char* s = "") { return new TCollection_HAsciiString(s); }

/// Elements of the shape a point can designate, with their bounding boxes (cheap rejection before the distance).
struct Candidates {
  TopTools_IndexedMapOfShape shapes;
  std::vector<Bnd_Box> boxes;
  Candidates(const TopoDS_Shape& shape, TopAbs_ShapeEnum kind) {
    TopExp::MapShapes(shape, kind, shapes);
    boxes.resize(shapes.Extent());
    for (int i = 1; i <= shapes.Extent(); i++) BRepBndLib::Add(shapes(i), boxes[i - 1], false);
  }
};

/// Radius of a face of revolution (cylinder, cone at the point, sphere, torus: minor radius), nullopt otherwise.
std::optional<double> radiusOf(const TopoDS_Face& f) {
  BRepAdaptor_Surface s(f, false);
  switch (s.GetType()) {
    case GeomAbs_Cylinder: return s.Cylinder().Radius();
    case GeomAbs_Sphere: return s.Sphere().Radius();
    case GeomAbs_Torus: return s.Torus().MinorRadius();
    case GeomAbs_Cone: return s.Cone().RefRadius();
    default: return std::nullopt;
  }
}

/// Unit normal of a planar face, nullopt otherwise.
std::optional<gp_Dir> planeNormal(const TopoDS_Face& f) {
  BRepAdaptor_Surface s(f, false);
  if (s.GetType() != GeomAbs_Plane) return std::nullopt;
  return s.Plane().Axis().Direction();
}

/// Element closest to `p` within `tol`; among those at (nearly) the same distance, the first that `prefer` accepts.
template <class Prefer>
std::optional<TopoDS_Shape> closest(const Candidates& c, const gp_Pnt& p, double tol, Prefer prefer) {
  const TopoDS_Vertex v = BRepBuilderAPI_MakeVertex(p).Vertex();
  std::vector<std::pair<double, int>> nearby;
  for (int i = 1; i <= c.shapes.Extent(); i++) {
    Bnd_Box box = c.boxes[i - 1];
    box.Enlarge(tol);
    if (box.IsOut(p)) continue;
    BRepExtrema_DistShapeShape d(v, c.shapes(i));
    if (d.IsDone() && d.NbSolution() > 0 && d.Value() <= tol) nearby.emplace_back(d.Value(), i);
  }
  if (nearby.empty()) return std::nullopt;
  std::sort(nearby.begin(), nearby.end());
  // Ties: a point picked on an edge or a corner touches several faces.
  const double best = nearby.front().first, tie = std::max(best * 2, tol * 0.02);
  for (const auto& [dist, i] : nearby)
    if (dist <= tie && prefer(c.shapes(i))) return c.shapes(i);
  for (const auto& [dist, i] : nearby)
    if (prefer(c.shapes(i))) return c.shapes(i);
  return c.shapes(nearby.front().second);
}

/// Shape representation that holds `ent` (by its sharings) and the product definition shape it describes, directly
/// (SHAPE_DEFINITION_REPRESENTATION) or through a SHAPE_REPRESENTATION_RELATIONSHIP (compound of solids).
struct Owner {
  Handle(StepShape_ShapeRepresentation) rep;
  Handle(StepRepr_ProductDefinitionShape) pds;
};

Handle(StepRepr_ProductDefinitionShape) pdsOf(const Interface_Graph& g, const Handle(StepShape_ShapeRepresentation)& sr, int depth = 0) {
  for (Interface_EntityIterator it = g.Sharings(sr); it.More(); it.Next()) {
    if (auto sdr = Handle(StepShape_ShapeDefinitionRepresentation)::DownCast(it.Value()); !sdr.IsNull()) {
      auto pds = Handle(StepRepr_ProductDefinitionShape)::DownCast(sdr->Definition().PropertyDefinition());
      if (!pds.IsNull()) return pds;
    }
  }
  if (depth > 4) return nullptr;
  for (Interface_EntityIterator it = g.Sharings(sr); it.More(); it.Next()) {
    auto srr = Handle(StepRepr_RepresentationRelationship)::DownCast(it.Value());
    if (srr.IsNull()) continue;
    for (const Handle(StepRepr_Representation)& r : {srr->Rep1(), srr->Rep2()}) {
      auto other = Handle(StepShape_ShapeRepresentation)::DownCast(r);
      if (other.IsNull() || other == sr) continue;
      if (auto pds = pdsOf(g, other, depth + 1); !pds.IsNull()) return pds;
    }
  }
  return nullptr;
}

Owner ownerOf(const Interface_Graph& g, const Handle(Standard_Transient)& ent, int depth = 0) {
  for (Interface_EntityIterator it = g.Sharings(ent); it.More(); it.Next()) {
    auto sr = Handle(StepShape_ShapeRepresentation)::DownCast(it.Value());
    if (sr.IsNull()) continue;
    if (auto pds = pdsOf(g, sr); !pds.IsNull()) return {sr, pds};
  }
  if (depth > 12) return {};
  for (Interface_EntityIterator it = g.Sharings(ent); it.More(); it.Next())
    if (it.Value()->IsKind(STANDARD_TYPE(StepShape_TopologicalRepresentationItem)) ||
        it.Value()->IsKind(STANDARD_TYPE(StepGeom_GeometricRepresentationItem)))
      if (Owner o = ownerOf(g, it.Value(), depth + 1); !o.pds.IsNull()) return o;
  return {};
}

/// Named unit of the context of a representation: length or plane angle.
Handle(StepBasic_NamedUnit) unitOf(const Handle(StepRepr_RepresentationContext)& rc, bool angle) {
  Handle(StepBasic_HArray1OfNamedUnit) units;
  if (auto a = Handle(StepGeom_GeometricRepresentationContextAndGlobalUnitAssignedContext)::DownCast(rc); !a.IsNull()) units = a->Units();
  if (auto b = Handle(StepGeom_GeomRepContextAndGlobUnitAssCtxAndGlobUncertaintyAssCtx)::DownCast(rc); !b.IsNull()) units = b->Units();
  if (units.IsNull()) return nullptr;
  for (int i = units->Lower(); i <= units->Upper(); i++) {
    const Handle(StepBasic_NamedUnit)& u = units->Value(i);
    const bool isAngle = u->IsKind(STANDARD_TYPE(StepBasic_SiUnitAndPlaneAngleUnit)) || u->IsKind(STANDARD_TYPE(StepBasic_ConversionBasedUnitAndPlaneAngleUnit));
    const bool isLength = u->IsKind(STANDARD_TYPE(StepBasic_SiUnitAndLengthUnit)) || u->IsKind(STANDARD_TYPE(StepBasic_ConversionBasedUnitAndLengthUnit));
    if (angle ? isAngle : isLength) return u;
  }
  return nullptr;
}

/// ISO fit "H7", "g6", "JS9" (first of "H7/g6"): letters (form variance), grade, hole for an upper-case letter.
struct Fit {
  std::string letters, grade;
  bool hole;
};
std::optional<Fit> parseFit(std::string s) {
  if (const size_t slash = s.find('/'); slash != std::string::npos) s = s.substr(0, slash);
  size_t i = 0;
  while (i < s.size() && std::isspace(static_cast<unsigned char>(s[i]))) i++;
  const size_t l0 = i;
  while (i < s.size() && std::isalpha(static_cast<unsigned char>(s[i]))) i++;
  const size_t l1 = i;
  while (i < s.size() && std::isdigit(static_cast<unsigned char>(s[i]))) i++;
  if (l1 == l0 || i == l1 || l1 - l0 > 2) return std::nullopt;
  Fit f{s.substr(l0, l1 - l0), s.substr(l1, i - l1), std::isupper(static_cast<unsigned char>(s[l0])) != 0};
  for (char& c : f.letters) c = static_cast<char>(std::toupper(static_cast<unsigned char>(c)));
  return f;
}

// --- Graphic presentation -------------------------------------------------------------------------------------------

/// Stroke font on a 4 × 6 grid (advance 5): polylines "x y x y…" separated by '|'. Lower-case letters are the
/// upper-case ones at 70 % (a fit "g6" stays distinct from "G6").
const char* glyph(char32_t c) {
  switch (c) {
    case '0': return "1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0|1 1 3 5";
    case '1': return "1 5 2 6 2 0|1 0 3 0";
    case '2': return "0 5 1 6 3 6 4 5 4 4 0 0 4 0";
    case '3': return "0 5 1 6 3 6 4 5 4 4 3 3 4 2 4 1 3 0 1 0 0 1|1 3 3 3";
    case '4': return "3 0 3 6 0 2 4 2";
    case '5': return "4 6 0 6 0 3 3 3 4 2 4 1 3 0 0 0";
    case '6': return "4 5 3 6 1 6 0 5 0 1 1 0 3 0 4 1 4 2 3 3 0 3";
    case '7': return "0 6 4 6 1 0";
    case '8': return "1 3 0 4 0 5 1 6 3 6 4 5 4 4 3 3 1 3 0 2 0 1 1 0 3 0 4 1 4 2 3 3";
    case '9': return "0 1 1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 4 1 3 4 3";
    case '.': return "2 0 2 0.6";
    case ',': return "2 0.6 1.4 -1";
    case '-': return "1 3 3 3";
    case '+': return "0.5 3 3.5 3|2 1.5 2 4.5";
    case '/': return "0 0 4 6";
    case '(': return "3 6 2 5 2 1 3 0";
    case ')': return "1 6 2 5 2 1 1 0";
    case '"': return "1 6 1 4.5|3 6 3 4.5";
    case U'±': return "0.5 3.5 3.5 3.5|2 2 2 5|0.5 0.5 3.5 0.5";
    case U'°': return "1 6 2 6 2 5 1 5 1 6";
    case U'⌀':
    case U'Ø':
    case U'ø': return "1 0.5 3 0.5 3.5 1.5 3.5 4.5 3 5.5 1 5.5 0.5 4.5 0.5 1.5 1 0.5|0 0 4 6";
    case 'A': return "0 0 2 6 4 0|1 3 3 3";
    case 'B': return "0 0 0 6 3 6 4 5 4 4 3 3 0 3|3 3 4 2 4 1 3 0 0 0";
    case 'C': return "4 1 3 0 1 0 0 1 0 5 1 6 3 6 4 5";
    case 'D': return "0 0 0 6 3 6 4 5 4 1 3 0 0 0";
    case 'E': return "4 0 0 0 0 6 4 6|0 3 3 3";
    case 'F': return "0 0 0 6 4 6|0 3 3 3";
    case 'G': return "4 5 3 6 1 6 0 5 0 1 1 0 3 0 4 1 4 3 2 3";
    case 'H': return "0 0 0 6|4 0 4 6|0 3 4 3";
    case 'I': return "1 0 3 0|2 0 2 6|1 6 3 6";
    case 'J': return "0 1 1 0 3 0 4 1 4 6";
    case 'K': return "0 0 0 6|4 6 0 2|1 3 4 0";
    case 'L': return "0 6 0 0 4 0";
    case 'M': return "0 0 0 6 2 3 4 6 4 0";
    case 'N': return "0 0 0 6 4 0 4 6";
    case 'O': return "1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0";
    case 'P': return "0 0 0 6 3 6 4 5 4 4 3 3 0 3";
    case 'Q': return "1 0 3 0 4 1 4 5 3 6 1 6 0 5 0 1 1 0|2 2 4 0";
    case 'R': return "0 0 0 6 3 6 4 5 4 4 3 3 0 3|2 3 4 0";
    case 'S': return "4 5 3 6 1 6 0 5 0 4 1 3 3 3 4 2 4 1 3 0 1 0 0 1";
    case 'T': return "0 6 4 6|2 6 2 0";
    case 'U': return "0 6 0 1 1 0 3 0 4 1 4 6";
    case 'V': return "0 6 2 0 4 6";
    case 'W': return "0 6 1 0 2 3 3 0 4 6";
    case 'X': return "0 0 4 6|0 6 4 0";
    case 'Y': return "0 6 2 3 4 6|2 3 2 0";
    case 'Z': return "0 6 4 6 0 0 4 0";
    case ' ': return "";
    default: return "0 0 4 0 4 6 0 6 0 0";
  }
}

/// Code points of a UTF-8 string.
std::u32string decodeUtf8(const std::string& s) {
  std::u32string out;
  for (size_t i = 0; i < s.size();) {
    const unsigned char c = static_cast<unsigned char>(s[i]);
    const int n = c < 0x80 ? 1 : (c >> 5) == 6 ? 2 : (c >> 4) == 14 ? 3 : (c >> 3) == 30 ? 4 : 1;
    char32_t cp = n == 1 ? c : n == 2 ? c & 0x1f : n == 3 ? c & 0x0f : c & 0x07;
    for (int k = 1; k < n && i + k < s.size(); k++) cp = cp << 6 | (static_cast<unsigned char>(s[i + k]) & 0x3f);
    out.push_back(cp);
    i += n;
  }
  return out;
}

/// Polylines of a text of height `h`, centred on `at`, along `u` with `v` up.
std::vector<std::vector<gp_Pnt>> textStrokes(const std::string& text, const gp_Pnt& at, const gp_Dir& u, const gp_Dir& v, double h) {
  const std::u32string cps = decodeUtf8(text);
  const double unit = h / 6;
  // Advance of each glyph: 5 units, 3.5 for a small (lower-case) one.
  double width = 0;
  for (const char32_t c : cps) width += (c >= 'a' && c <= 'z' ? 3.5 : 5) * unit;
  if (width > 0) width -= unit;
  std::vector<std::vector<gp_Pnt>> out;
  double x = -width / 2;
  for (const char32_t c : cps) {
    const bool lower = c >= 'a' && c <= 'z';
    const double k = lower ? 0.7 : 1;
    std::istringstream in(glyph(lower ? char32_t(c - 'a' + 'A') : c));
    std::string stroke;
    while (std::getline(in, stroke, '|')) {
      std::istringstream xs(stroke);
      std::vector<gp_Pnt> line;
      double gx = 0, gy = 0;
      while (xs >> gx >> gy) line.emplace_back(at.XYZ() + u.XYZ() * (x + gx * unit * k) + v.XYZ() * (gy * unit * k + h * 0.3));
      if (line.size() >= 2) out.push_back(std::move(line));
    }
    x += (lower ? 3.5 : 5) * unit;
  }
  return out;
}

/// Plane of the lines of a dimension: along the longest line, across the line most inclined to it (a single direction:
/// the plane holding it and a world axis), at the label.
struct AnnotationFrame {
  gp_Pnt origin;
  gp_Dir normal, u, v;
};
AnnotationFrame frameOf(const std::vector<std::vector<gp_Pnt>>& lines, const gp_Pnt& label) {
  gp_Vec longest(0, 0, 0);
  for (const auto& l : lines)
    for (size_t i = 0; i + 1 < l.size(); i++)
      if (const gp_Vec d(l[i], l[i + 1]); d.SquareMagnitude() > longest.SquareMagnitude()) longest = d;
  gp_Dir u = longest.Magnitude() > 1e-9 ? gp_Dir(longest) : gp_Dir(1, 0, 0);
  std::optional<gp_Dir> normal;
  double best = 0;
  for (const auto& l : lines)
    for (size_t i = 0; i + 1 < l.size(); i++) {
      const gp_Vec d(l[i], l[i + 1]);
      if (d.Magnitude() < 1e-9) continue;
      const gp_Vec n = gp_Vec(u).Crossed(d.Normalized());
      if (n.Magnitude() > best + 1e-6) best = n.Magnitude(), normal = gp_Dir(n);
    }
  if (!normal || best < 0.05) {
    // A single direction: the plane holding it and the closest world axis across it.
    const gp_XYZ axes[3] = {gp_XYZ(0, 0, 1), gp_XYZ(0, 1, 0), gp_XYZ(1, 0, 0)};
    for (const gp_XYZ& a : axes)
      if (std::abs(u.XYZ().Dot(a)) < 0.9) {
        normal = gp_Dir(u.XYZ().Crossed(a));
        break;
      }
  }
  // Readable: the text runs towards +X (or +Y), upwards towards +Z when the plane allows it.
  if (u.X() < -1e-9 || (std::abs(u.X()) <= 1e-9 && u.Y() < -1e-9)) u.Reverse();
  gp_Dir v = normal->Crossed(u);
  if (v.Z() < -1e-9) {
    normal->Reverse();
    v.Reverse();
  }
  return {label, *normal, u, v};
}

class PmiWriter {
 public:
  PmiWriter(STEPControl_Writer& writer)
      : model_(writer.Model()), fp_(writer.WS()->TransferWriter()->FinderProcess()) {
    writer.WS()->ComputeGraph(true);
    graph_ = writer.WS()->HGraph();
  }

  /// SHAPE_ASPECT of a face or an edge of the shape (one per element, shared by the dimensions on it).
  Handle(StepRepr_ShapeAspect) aspect(const TopoDS_Shape& s, Handle(StepRepr_RepresentationContext)& rc) {
    for (const auto& [shape, sa] : aspects_)
      if (shape.IsSame(s)) {
        rc = contexts_.at(sa.get());
        return sa;
      }
    TopLoc_Location loc;
    Handle(StepRepr_RepresentationItem) item = STEPConstruct::FindEntity(fp_, s, loc);
    if (item.IsNull()) return nullptr;
    const Owner o = ownerOf(graph_->Graph(), item);
    if (o.pds.IsNull()) return nullptr;
    Handle(StepRepr_ShapeAspect) sa = new StepRepr_ShapeAspect;
    sa->Init(str(), str(), o.pds, StepData_LTrue);
    Handle(StepAP242_GeometricItemSpecificUsage) gisu = new StepAP242_GeometricItemSpecificUsage;
    StepAP242_ItemIdentifiedRepresentationUsageDefinition def;
    def.SetValue(sa);
    Handle(StepRepr_HArray1OfRepresentationItem) items = new StepRepr_HArray1OfRepresentationItem(1, 1);
    items->SetValue(1, item);
    gisu->Init(str(), str(), def, o.rep, items);
    model_->AddWithRefs(sa);
    model_->AddWithRefs(gisu);
    aspects_.emplace_back(s, sa);
    contexts_[sa.get()] = rc = o.rep->ContextOfItems();
    return sa;
  }

  /// Nominal value and tolerance of a dimension.
  void values(const StepShape_DimensionalCharacteristic& dim, const Handle(StepRepr_RepresentationContext)& rc, bool angle, double value, const Json& tol) {
    StepBasic_Unit unit;
    const Handle(StepBasic_NamedUnit) named = unitOf(rc, angle);
    if (!named.IsNull()) unit.SetValue(named);
    // Angles: radians for the SI unit, degrees for a conversion-based one (the "DEGREE" of most writers).
    const double k = angle && !named.IsNull() && named->IsKind(STANDARD_TYPE(StepBasic_SiUnitAndPlaneAngleUnit)) ? std::numbers::pi / 180 : 1;
    const char* measure = angle ? "PLANE_ANGLE_MEASURE" : "LENGTH_MEASURE";
    auto mwu = [&](double v, const char* name) {
      Handle(StepBasic_MeasureValueMember) m = new StepBasic_MeasureValueMember;
      m->SetName(name);
      m->SetReal(v * k);
      Handle(StepBasic_MeasureWithUnit) w = new StepBasic_MeasureWithUnit;
      w->Init(m, unit);
      return w;
    };
    Handle(StepRepr_RepresentationItem) ri = new StepRepr_RepresentationItem;
    ri->Init(str("nominal value"));
    Handle(StepRepr_ReprItemAndMeasureWithUnit) nominal;
    const char* positive = angle ? "POSITIVE_PLANE_ANGLE_MEASURE" : "POSITIVE_LENGTH_MEASURE";
    if (angle) {
      Handle(StepRepr_ReprItemAndPlaneAngleMeasureWithUnit) a = new StepRepr_ReprItemAndPlaneAngleMeasureWithUnit;
      a->Init(mwu(value, positive), ri);
      nominal = a;
    } else {
      Handle(StepRepr_ReprItemAndLengthMeasureWithUnit) l = new StepRepr_ReprItemAndLengthMeasureWithUnit;
      l->Init(mwu(value, positive), ri);
      nominal = l;
    }
    Handle(StepRepr_HArray1OfRepresentationItem) items = new StepRepr_HArray1OfRepresentationItem(1, 1);
    items->SetValue(1, nominal);
    model_->AddWithRefs(nominal);
    Handle(StepShape_ShapeDimensionRepresentation) sdr = new StepShape_ShapeDimensionRepresentation;
    sdr->Init(str(), items, rc);
    model_->AddWithRefs(sdr);
    Handle(StepShape_DimensionalCharacteristicRepresentation) dcr = new StepShape_DimensionalCharacteristicRepresentation;
    dcr->Init(dim, sdr);
    model_->AddWithRefs(dcr);

    if (!tol.is_object()) return;
    StepShape_ToleranceMethodDefinition method;
    if (tol.contains("plus") && tol.contains("minus")) {
      Handle(StepShape_ToleranceValue) tv = new StepShape_ToleranceValue;
      tv->Init(mwu(tol.at("minus").get<double>(), measure), mwu(tol.at("plus").get<double>(), measure));
      model_->AddWithRefs(tv);
      method.SetValue(tv);
    } else if (tol.contains("fit") && tol.at("fit").is_string()) {
      const std::optional<Fit> fit = parseFit(tol.at("fit").get<std::string>());
      if (!fit) return;
      Handle(StepShape_LimitsAndFits) laf = new StepShape_LimitsAndFits;
      laf->Init(str(fit->letters.c_str()), str(fit->hole ? "hole" : "shaft"), str(fit->grade.c_str()), str());
      model_->AddWithRefs(laf);
      method.SetValue(laf);
    } else {
      return;
    }
    Handle(StepShape_PlusMinusTolerance) pmt = new StepShape_PlusMinusTolerance;
    pmt->Init(method, dim);
    model_->AddWithRefs(pmt);
  }

  /// Graphic presentation of a dimension (its semantic entity `dim`): the lines and the text as polylines, two
  /// ANNOTATION_CURVE_OCCURRENCE of a DRAUGHTING_CALLOUT in an ANNOTATION_PLANE, linked to the dimension by a
  /// DRAUGHTING_MODEL_ITEM_ASSOCIATION (written by finish(), as STEPCAFControl_Writer::WritePresentation does).
  bool present(const Handle(Standard_Transient)& dim, const Json& p, const Handle(StepRepr_RepresentationContext)& rc, double h) {
    if (!p.is_object() || dim.IsNull() || rc.IsNull()) return false;
    std::vector<std::vector<gp_Pnt>> lines;
    for (const Json& sg : p.value("segments", Json::array()))
      if (sg.is_array() && sg.size() == 2) lines.push_back({pointOf(sg[0]), pointOf(sg[1])});
    for (const Json& pl : p.value("polylines", Json::array())) {
      std::vector<gp_Pnt> l;
      for (const Json& q : pl) l.push_back(pointOf(q));
      if (l.size() >= 2) lines.push_back(std::move(l));
    }
    const std::string text = p.value("text", "");
    if (lines.empty() && text.empty()) return false;
    const gp_Pnt label = p.contains("label") && p.at("label").is_array() ? pointOf(p.at("label")) : lines.front().front();
    const AnnotationFrame f = frameOf(lines, label);
    const std::vector<std::vector<gp_Pnt>> strokes = textStrokes(text, label, f.u, f.v, h);

    Handle(StepVisual_HArray1OfPresentationStyleAssignment) styles = new StepVisual_HArray1OfPresentationStyleAssignment(1, 1);
    styles->SetValue(1, style());
    std::vector<Handle(StepVisual_AnnotationCurveOccurrence)> occurrences;
    for (const std::vector<std::vector<gp_Pnt>>* set : {static_cast<const std::vector<std::vector<gp_Pnt>>*>(&lines), &strokes}) {
      if (set->empty()) continue;
      Handle(StepShape_HArray1OfGeometricSetSelect) elements = new StepShape_HArray1OfGeometricSetSelect(1, int(set->size()));
      for (size_t i = 0; i < set->size(); i++) {
        Handle(StepGeom_HArray1OfCartesianPoint) pts = new StepGeom_HArray1OfCartesianPoint(1, int((*set)[i].size()));
        for (size_t k = 0; k < (*set)[i].size(); k++) pts->SetValue(int(k) + 1, point((*set)[i][k]));
        Handle(StepGeom_Polyline) poly = new StepGeom_Polyline;
        poly->Init(str(), pts);
        StepShape_GeometricSetSelect sel;
        sel.SetValue(poly);
        elements->SetValue(int(i) + 1, sel);
      }
      Handle(StepShape_GeometricCurveSet) curves = new StepShape_GeometricCurveSet;
      curves->Init(str(), elements);
      Handle(StepVisual_AnnotationCurveOccurrence) aco = new StepVisual_AnnotationCurveOccurrence;
      aco->Init(str(set == &lines ? "lines" : "text"), styles, curves);
      occurrences.push_back(aco);
    }
    Handle(StepVisual_HArray1OfDraughtingCalloutElement) contents = new StepVisual_HArray1OfDraughtingCalloutElement(1, int(occurrences.size()));
    for (size_t i = 0; i < occurrences.size(); i++) {
      StepVisual_DraughtingCalloutElement el;
      el.SetValue(occurrences[i]);
      contents->SetValue(int(i) + 1, el);
    }
    Handle(StepVisual_DraughtingCallout) callout = new StepVisual_DraughtingCallout;
    callout->Init(str("PMI"), contents);

    // Annotation plane: at the label, normal to the plane of the lines, X along the text.
    auto direction = [](const gp_Dir& d) {
      Handle(TColStd_HArray1OfReal) c = new TColStd_HArray1OfReal(1, 3);
      c->SetValue(1, d.X());
      c->SetValue(2, d.Y());
      c->SetValue(3, d.Z());
      Handle(StepGeom_Direction) sd = new StepGeom_Direction;
      sd->Init(str(), c);
      return sd;
    };
    Handle(StepGeom_Axis2Placement3d) ax = new StepGeom_Axis2Placement3d;
    ax->Init(str(), point(f.origin), Standard_True, direction(f.normal), Standard_True, direction(f.u));
    Handle(StepGeom_Plane) plane = new StepGeom_Plane;
    plane->Init(str(), ax);
    Handle(StepVisual_HArray1OfAnnotationPlaneElement) planeElements = new StepVisual_HArray1OfAnnotationPlaneElement(1, 1);
    StepVisual_AnnotationPlaneElement pe;
    pe.SetValue(callout);
    planeElements->SetValue(1, pe);
    Handle(StepVisual_AnnotationPlane) ap = new StepVisual_AnnotationPlane;
    ap->Init(str(), styles, plane, planeElements);
    annotations_.push_back(callout);
    annotations_.push_back(ap);
    links_.emplace_back(dim, callout);
    if (presentationContext_.IsNull()) presentationContext_ = rc;
    return true;
  }

  /// DRAUGHTING_MODEL of the presentations, and the links from the dimensions to their callouts.
  void finish() {
    if (links_.empty()) return;
    Handle(StepRepr_HArray1OfRepresentationItem) items = new StepRepr_HArray1OfRepresentationItem(1, int(annotations_.size()));
    for (size_t i = 0; i < annotations_.size(); i++) items->SetValue(int(i) + 1, annotations_[i]);
    Handle(StepVisual_DraughtingModel) dm = new StepVisual_DraughtingModel;
    dm->Init(str(), items, presentationContext_);
    model_->AddWithRefs(dm);
    for (const auto& [dim, callout] : links_) {
      StepAP242_ItemIdentifiedRepresentationUsageDefinition def;
      def.SetValue(dim);
      Handle(StepRepr_HArray1OfRepresentationItem) identified = new StepRepr_HArray1OfRepresentationItem(1, 1);
      identified->SetValue(1, callout);
      Handle(StepAP242_DraughtingModelItemAssociation) dmia = new StepAP242_DraughtingModelItemAssociation;
      dmia->Init(str("PMI representation to presentation link"), str(), def, dm, identified);
      model_->AddWithRefs(dmia);
    }
  }

  const Handle(StepData_StepModel)& model() const { return model_; }

 private:
  static Handle(StepGeom_CartesianPoint) point(const gp_Pnt& p) {
    Handle(StepGeom_CartesianPoint) c = new StepGeom_CartesianPoint;
    c->Init3D(str(), p.X(), p.Y(), p.Z());
    return c;
  }

  /// Style of the annotation curves: continuous, black, 0.25 mm wide.
  Handle(StepVisual_PresentationStyleAssignment) style() {
    if (!style_.IsNull()) return style_;
    Handle(StepVisual_DraughtingPreDefinedCurveFont) font = new StepVisual_DraughtingPreDefinedCurveFont;
    font->Init(str("continuous"));
    StepVisual_CurveStyleFontSelect fontSel;
    fontSel.SetValue(font);
    StepBasic_SizeSelect width;
    width.SetRealValue(0.25);
    Handle(StepVisual_DraughtingPreDefinedColour) colour = new StepVisual_DraughtingPreDefinedColour;
    Handle(StepVisual_PreDefinedItem) name = new StepVisual_PreDefinedItem;
    name->Init(str("black"));
    colour->SetPreDefinedItem(name);
    Handle(StepVisual_CurveStyle) cs = new StepVisual_CurveStyle;
    cs->Init(str(), fontSel, width, colour);
    Handle(StepVisual_HArray1OfPresentationStyleSelect) sels = new StepVisual_HArray1OfPresentationStyleSelect(1, 1);
    StepVisual_PresentationStyleSelect sel;
    sel.SetValue(cs);
    sels->SetValue(1, sel);
    style_ = new StepVisual_PresentationStyleAssignment;
    style_->Init(sels);
    return style_;
  }

  Handle(StepVisual_PresentationStyleAssignment) style_;
  std::vector<Handle(StepRepr_RepresentationItem)> annotations_;
  std::vector<std::pair<Handle(Standard_Transient), Handle(StepVisual_DraughtingCallout)>> links_;
  Handle(StepRepr_RepresentationContext) presentationContext_;
  Handle(StepData_StepModel) model_;
  Handle(Transfer_FinderProcess) fp_;
  Handle(Interface_HGraph) graph_;
  std::vector<std::pair<TopoDS_Shape, Handle(StepRepr_ShapeAspect)>> aspects_;
  std::map<const Standard_Transient*, Handle(StepRepr_RepresentationContext)> contexts_;
};

}  // namespace

Json exportStepPmi(const TopoDS_Shape& shape, const Json& dims) {
  STEPControl_Writer writer;
  DESTEP_Parameters params;
  params.InitFromStatic();
  params.WriteSchema = DESTEP_Parameters::WriteMode_StepSchema_AP242DIS;
  if (writer.Transfer(shape, STEPControl_AsIs, params) != IFSelect_RetDone) throw std::runtime_error("Échec de la conversion STEP");

  Bnd_Box all;
  BRepBndLib::Add(shape, all, false);
  const double diag = all.IsVoid() ? 1 : std::sqrt(all.SquareExtent());
  // Anchors come from the display mesh: chordal deviation, rounding of the saved points.
  const double tol = std::max(0.5, diag * 5e-3);
  const Candidates faces(shape, TopAbs_FACE), edges(shape, TopAbs_EDGE);

  PmiWriter w(writer);
  int written = 0, presented = 0;
  // Height of the text of the presentations.
  const double textHeight = std::clamp(diag * 0.02, 2.5, 10.0);
  Json skipped = Json::array();
  const Json list = dims.is_array() ? dims : Json::array();
  for (size_t i = 0; i < list.size(); i++) {
    const Json& d = list[i];
    const std::string kind = d.value("kind", "");
    const Json& pts = d.contains("points") ? d.at("points") : Json::array();
    const double value = d.value("value", 0.0);
    const Json tol0 = d.contains("tol") ? d.at("tol") : Json();
    auto skip = [&](const char* reason) { skipped.push_back({{"index", i}, {"reason", reason}}); };
    Handle(StepRepr_RepresentationContext) rc;
    StepShape_DimensionalCharacteristic dim;

    if (kind == "diameter" || kind == "radius") {
      if (pts.empty()) { skip("noFace"); continue; }
      const double r = kind == "diameter" ? value / 2 : value;
      const auto face = closest(faces, pointOf(pts[0]), tol, [&](const TopoDS_Shape& s) {
        const std::optional<double> fr = radiusOf(TopoDS::Face(s));
        return fr && std::abs(*fr - r) <= std::max(1e-3, r * 1e-3);
      });
      if (!face) { skip("noFace"); continue; }
      const Handle(StepRepr_ShapeAspect) sa = w.aspect(*face, rc);
      if (sa.IsNull()) { skip("noFace"); continue; }
      Handle(StepShape_DimensionalSize) size = new StepShape_DimensionalSize;
      size->Init(sa, str(kind == "diameter" ? "diameter" : "radius"));
      dim.SetValue(size);
      // The exact radius of the face, not the one measured on the display mesh.
      const std::optional<double> exact = radiusOf(TopoDS::Face(*face));
      const double nominal = exact && std::abs(*exact - r) <= std::max(1e-2, r * 1e-2) ? (kind == "diameter" ? 2 * *exact : *exact) : value;
      w.values(dim, rc, false, nominal, tol0);
      if (d.contains("presentation") && w.present(dim.Value(), d.at("presentation"), rc, textHeight)) presented++;
    } else if (kind == "distance" || kind == "angle") {
      if (pts.size() < 2) { skip("noFace"); continue; }
      const gp_Pnt a = pointOf(pts[0]), b = pointOf(pts[1]);
      std::optional<gp_Dir> along;
      if (d.contains("dir") && d.at("dir").is_array()) along = gp_Dir(pointOf(d.at("dir")).XYZ());
      else if (a.Distance(b) > 1e-9) along = gp_Dir(gp_Vec(a, b));
      const Json& elements = d.contains("elements") ? d.at("elements") : Json::array();
      auto pick = [&](size_t k, const gp_Pnt& p) -> std::optional<TopoDS_Shape> {
        const std::string el = k < elements.size() && elements[k].is_string() ? elements[k].get<std::string>() : "face";
        if (el == "edge") return closest(edges, p, tol, [](const TopoDS_Shape&) { return true; });
        if (el == "axis") return closest(faces, p, tol, [](const TopoDS_Shape& s) { return radiusOf(TopoDS::Face(s)).has_value(); });
        if (kind == "angle") return closest(faces, p, tol, [](const TopoDS_Shape& s) { return planeNormal(TopoDS::Face(s)).has_value(); });
        // Distance: the face that the measured direction crosses (a plane normal to it), else the closest one.
        return closest(faces, p, tol, [&](const TopoDS_Shape& s) {
          const std::optional<gp_Dir> n = planeNormal(TopoDS::Face(s));
          return n && along && std::abs(n->Dot(*along)) > 0.99;
        });
      };
      const auto fa = pick(0, a), fb = pick(1, b);
      if (!fa || !fb) { skip("noFace"); continue; }
      if (fa->IsSame(*fb)) { skip("sameFace"); continue; }
      Handle(StepRepr_RepresentationContext) rcb;
      const Handle(StepRepr_ShapeAspect) sa = w.aspect(*fa, rc), sb = w.aspect(*fb, rcb);
      if (sa.IsNull() || sb.IsNull()) { skip("noFace"); continue; }
      if (kind == "distance") {
        Handle(StepShape_DimensionalLocation) loc = new StepShape_DimensionalLocation;
        loc->Init(str("linear distance"), Standard_False, nullptr, sa, sb);
        dim.SetValue(loc);
      } else {
        Handle(StepShape_AngularLocation) loc = new StepShape_AngularLocation;
        loc->Init(str(), Standard_False, nullptr, sa, sb, StepShape_Equal);
        dim.SetValue(loc);
      }
      // Distance between parallel planes along their normal: the exact one, not the one measured on the display mesh.
      double nominal = value;
      if (kind == "distance" && fa->ShapeType() == TopAbs_FACE && fb->ShapeType() == TopAbs_FACE) {
        const std::optional<gp_Dir> na = planeNormal(TopoDS::Face(*fa)), nb = planeNormal(TopoDS::Face(*fb));
        if (na && nb && std::abs(na->Dot(*nb)) > 1 - 1e-9 && (!along || std::abs(na->Dot(*along)) > 1 - 1e-9)) {
          const gp_Pnt oa = BRepAdaptor_Surface(TopoDS::Face(*fa), false).Plane().Location();
          const gp_Pnt ob = BRepAdaptor_Surface(TopoDS::Face(*fb), false).Plane().Location();
          const double exact = std::abs(gp_Vec(oa, ob).Dot(gp_Vec(na->XYZ())));
          if (std::abs(exact - value) <= std::max(1e-2, value * 1e-2)) nominal = exact;
        }
      }
      w.values(dim, rc, kind == "angle", nominal, tol0);
      if (d.contains("presentation") && w.present(dim.Value(), d.at("presentation"), rc, textHeight)) presented++;
    } else {
      skip("unknownKind");
      continue;
    }
    written++;
  }

  w.finish();
  std::ostringstream out;
  if (writer.WriteStream(out) != IFSelect_RetDone) throw std::runtime_error("Échec de l'écriture STEP");
  return {{"step", out.str()}, {"written", written}, {"presented", presented}, {"skipped", std::move(skipped)}};
}

}  // namespace cad
