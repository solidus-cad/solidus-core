// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Data exchange: STEP AP242 with semantic PMI (read back from the STEP model), colors of an IGES file.
#include "io/pmi.hpp"
#include "part/import.hpp"

#include <catch_amalgamated.hpp>

#include <BRepAlgoAPI_Cut.hxx>
#include <BRepGProp.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <GProp_GProps.hxx>
#include <HeaderSection_FileSchema.hxx>
#include <IGESControl_Controller.hxx>
#include <IGESControl_Writer.hxx>
#include <IGESData_IGESEntity.hxx>
#include <IGESData_IGESModel.hxx>
#include <IGESGraph_Color.hxx>
#include <Interface_EntityIterator.hxx>
#include <Interface_Graph.hxx>
#include <Interface_HArray1OfHAsciiString.hxx>
#include <STEPControl_Reader.hxx>
#include <StepAP242_DraughtingModelItemAssociation.hxx>
#include <StepAP242_GeometricItemSpecificUsage.hxx>
#include <StepGeom_Axis2Placement3d.hxx>
#include <StepGeom_Direction.hxx>
#include <StepGeom_Plane.hxx>
#include <StepGeom_Polyline.hxx>
#include <StepShape_GeometricCurveSet.hxx>
#include <StepVisual_AnnotationCurveOccurrence.hxx>
#include <StepVisual_AnnotationPlane.hxx>
#include <StepVisual_DraughtingCallout.hxx>
#include <StepVisual_DraughtingModel.hxx>
#include <StepBasic_MeasureWithUnit.hxx>
#include <StepData_StepModel.hxx>
#include <StepRepr_HArray1OfRepresentationItem.hxx>
#include <StepRepr_ReprItemAndMeasureWithUnit.hxx>
#include <StepRepr_ShapeAspect.hxx>
#include <StepGeom_Surface.hxx>
#include <StepShape_AdvancedFace.hxx>
#include <StepShape_AngularLocation.hxx>
#include <StepShape_DimensionalCharacteristicRepresentation.hxx>
#include <StepShape_DimensionalLocation.hxx>
#include <StepShape_DimensionalSize.hxx>
#include <StepShape_LimitsAndFits.hxx>
#include <StepShape_PlusMinusTolerance.hxx>
#include <StepShape_ShapeDimensionRepresentation.hxx>
#include <StepShape_ToleranceValue.hxx>
#include <TCollection_HAsciiString.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <gp_Ax2.hxx>

#include <sstream>
#include <string>

using namespace cad;
using Catch::Matchers::WithinAbs;

namespace {

/// Block 100 × 60 × 40 with a through hole Ø20 at (50, 30).
TopoDS_Shape drilledBlock() {
  const TopoDS_Shape box = BRepPrimAPI_MakeBox(100, 60, 40).Shape();
  const TopoDS_Shape pin = BRepPrimAPI_MakeCylinder(gp_Ax2(gp_Pnt(50, 30, -1), gp_Dir(0, 0, 1)), 10, 42).Shape();
  return BRepAlgoAPI_Cut(box, pin).Shape();
}

Json dims() {
  return Json::parse(R"([
    { "kind": "distance", "points": [[0, 30, 20], [100, 30, 20]], "dir": [1, 0, 0], "value": 99.998, "tol": { "plus": 0.1, "minus": -0.1 } },
    { "kind": "diameter", "points": [[60, 30, 20]], "value": 20.0003, "tol": { "fit": "H7" } },
    { "kind": "angle", "points": [[0, 10, 10], [10, 0, 10]], "elements": ["face", "face"], "value": 90 },
    { "kind": "distance", "points": [[500, 500, 500], [100, 30, 20]], "value": 3 },
    { "kind": "distance", "points": [[0, 10, 10], [0, 50, 30]], "value": 44 }
  ])");
}

/// Entities of a type in a STEP model.
template <class T>
std::vector<Handle(T)> all(const Handle(StepData_StepModel)& model) {
  std::vector<Handle(T)> out;
  for (int i = 1; i <= model->NbEntities(); i++)
    if (const Handle(T) e = Handle(T)::DownCast(model->Value(i)); !e.IsNull() && e->DynamicType() == STANDARD_TYPE(T)) out.push_back(e);
  return out;
}

/// Nominal value written for a dimension (its DIMENSIONAL_CHARACTERISTIC_REPRESENTATION).
double nominal(const Handle(StepData_StepModel)& model, const Handle(Standard_Transient)& dim) {
  for (const auto& dcr : all<StepShape_DimensionalCharacteristicRepresentation>(model))
    if (dcr->Dimension().Value() == dim) {
      const auto item = Handle(StepRepr_ReprItemAndMeasureWithUnit)::DownCast(dcr->Representation()->Items()->Value(1));
      return item->GetMeasureWithUnit()->ValueComponent();
    }
  return NAN;
}

/// The face a shape aspect designates (GEOMETRIC_ITEM_SPECIFIC_USAGE), null otherwise.
Handle(StepShape_AdvancedFace) faceOf(const Handle(StepData_StepModel)& model, const Handle(StepRepr_ShapeAspect)& sa) {
  for (const auto& gisu : all<StepAP242_GeometricItemSpecificUsage>(model))
    if (gisu->Definition().Value() == sa) return Handle(StepShape_AdvancedFace)::DownCast(gisu->IdentifiedItemValue(1));
  return nullptr;
}

std::string toBase64(const std::string& in) {
  static const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  int acc = 0, bits = 0;
  for (unsigned char c : in) {
    acc = (acc << 8) | c;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out.push_back(chars[(acc >> bits) & 63]);
    }
  }
  if (bits > 0) out.push_back(chars[(acc << (6 - bits)) & 63]);
  while (out.size() % 4) out.push_back('=');
  return out;
}

}  // namespace

TEST_CASE("writes STEP AP242 with semantic dimensions that read back", "[exchange][pmi]") {
  const Json r = exportStepPmi(drilledBlock(), dims());
  CHECK(r.at("written").get<int>() == 3);
  REQUIRE(r.at("skipped").size() == 2);
  CHECK(r.at("skipped")[0].at("index") == 3);
  CHECK(r.at("skipped")[0].at("reason") == "noFace");
  CHECK(r.at("skipped")[1].at("reason") == "sameFace");
  const std::string text = r.at("step").get<std::string>();
  CHECK(text.find("AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF") != std::string::npos);

  std::istringstream in(text);
  STEPControl_Reader reader;
  REQUIRE(reader.ReadStream("pmi.step", in) == IFSelect_RetDone);
  REQUIRE(reader.TransferRoots() > 0);
  GProp_GProps props;
  BRepGProp::VolumeProperties(reader.OneShape(), props);
  CHECK_THAT(props.Mass(), WithinAbs(100.0 * 60 * 40 - M_PI * 100 * 40, 1e-2));

  const Handle(StepData_StepModel) model = reader.StepModel();
  const auto locations = all<StepShape_DimensionalLocation>(model);
  const auto sizes = all<StepShape_DimensionalSize>(model);
  const auto angles = all<StepShape_AngularLocation>(model);
  REQUIRE(locations.size() == 1);
  REQUIRE(sizes.size() == 1);
  REQUIRE(angles.size() == 1);

  // Distance 100 ± 0.1 between the faces x = 0 and x = 100 (exact value, not the one measured on the mesh).
  CHECK(locations[0]->Name()->String() == "linear distance");
  CHECK_THAT(nominal(model, locations[0]), WithinAbs(100, 1e-9));
  CHECK(!faceOf(model, locations[0]->RelatingShapeAspect()).IsNull());
  CHECK(!faceOf(model, locations[0]->RelatedShapeAspect()).IsNull());
  CHECK(faceOf(model, locations[0]->RelatingShapeAspect()) != faceOf(model, locations[0]->RelatedShapeAspect()));

  // Diameter 20 H7 on the cylinder of the hole (exact radius of the face).
  CHECK(sizes[0]->Name()->String() == "diameter");
  CHECK_THAT(nominal(model, sizes[0]), WithinAbs(20, 1e-9));
  const Handle(StepShape_AdvancedFace) hole = faceOf(model, sizes[0]->AppliesTo());
  REQUIRE(!hole.IsNull());
  CHECK(std::string(hole->FaceGeometry()->DynamicType()->Name()) == "StepGeom_CylindricalSurface");

  // Angle 90°, in the unit of the file (radians for the SI unit OCCT writes).
  const double angle = nominal(model, angles[0]);
  CHECK((std::abs(angle - M_PI / 2) < 1e-9 || std::abs(angle - 90) < 1e-9));

  // Tolerances: ±0.1 on the distance, H7 on the diameter.
  const auto tols = all<StepShape_PlusMinusTolerance>(model);
  REQUIRE(tols.size() == 2);
  for (const auto& t : tols) {
    if (t->TolerancedDimension().Value() == locations[0]) {
      const auto tv = t->Range().ToleranceValue();
      REQUIRE(!tv.IsNull());
      CHECK_THAT(Handle(StepBasic_MeasureWithUnit)::DownCast(tv->LowerBound())->ValueComponent(), WithinAbs(-0.1, 1e-12));
      CHECK_THAT(Handle(StepBasic_MeasureWithUnit)::DownCast(tv->UpperBound())->ValueComponent(), WithinAbs(0.1, 1e-12));
    } else {
      CHECK(t->TolerancedDimension().Value() == sizes[0]);
      const auto laf = t->Range().LimitsAndFits();
      REQUIRE(!laf.IsNull());
      CHECK(laf->FormVariance()->String() == "H");
      CHECK(laf->Grade()->String() == "7");
      CHECK(laf->ZoneVariance()->String() == "hole");
    }
  }
}

TEST_CASE("writes the graphic presentation of the dimensions, linked to their semantics", "[exchange][pmi]") {
  // Distance along X over the top face (extension lines, dimension line, arrows), diameter H7 of the hole.
  Json d = Json::parse(R"([
    { "kind": "distance", "points": [[0, 30, 40], [100, 30, 40]], "dir": [1, 0, 0], "value": 100,
      "presentation": { "segments": [[[0, 30, 40], [0, 30, 52]], [[100, 30, 40], [100, 30, 52]], [[0, 30, 50], [100, 30, 50]],
                                     [[0, 30, 50], [4, 30, 51.4]], [[0, 30, 50], [4, 30, 48.6]]],
                        "polylines": [], "label": [50, 30, 50], "text": "100 ±0.1" } },
    { "kind": "diameter", "points": [[60, 30, 20]], "value": 20, "tol": { "fit": "H7" },
      "presentation": { "segments": [[[40, 30, 40], [60, 30, 40]]], "polylines": [], "label": [50, 30, 40], "text": "⌀ 20 H7" } },
    { "kind": "distance", "points": [[0, 10, 10], [100, 10, 10]], "dir": [1, 0, 0], "value": 100 }
  ])");
  const Json r = exportStepPmi(drilledBlock(), d);
  CHECK(r.at("written").get<int>() == 3);
  CHECK(r.at("presented").get<int>() == 2);

  std::istringstream in(r.at("step").get<std::string>());
  STEPControl_Reader reader;
  REQUIRE(reader.ReadStream("pmi.step", in) == IFSelect_RetDone);
  const Handle(StepData_StepModel) model = reader.StepModel();
  const auto links = all<StepAP242_DraughtingModelItemAssociation>(model);
  REQUIRE(links.size() == 2);
  REQUIRE(all<StepVisual_DraughtingModel>(model).size() == 1);
  const auto planes = all<StepVisual_AnnotationPlane>(model);
  REQUIRE(planes.size() == 2);
  int sizeLinks = 0, locationLinks = 0;
  for (const auto& l : links) {
    // Semantic side: the dimension; presentation side: a callout in the draughting model, on an annotation plane.
    const Handle(Standard_Transient) dim = l->Definition().Value();
    sizeLinks += dim->IsKind(STANDARD_TYPE(StepShape_DimensionalSize));
    locationLinks += dim->IsKind(STANDARD_TYPE(StepShape_DimensionalLocation));
    CHECK(l->UsedRepresentation()->IsKind(STANDARD_TYPE(StepVisual_DraughtingModel)));
    const auto callout = Handle(StepVisual_DraughtingCallout)::DownCast(l->IdentifiedItemValue(1));
    REQUIRE(!callout.IsNull());
    bool onPlane = false;
    for (const auto& p : planes)
      for (int i = 1; i <= p->NbElements(); i++) onPlane = onPlane || p->ElementsValue(i).DraughtingCallout() == callout;
    CHECK(onPlane);
    // Lines and text: annotation curves made of polylines.
    REQUIRE(callout->NbContents() == 2);
    size_t polylines = 0;
    for (int i = 1; i <= callout->NbContents(); i++) {
      const auto aco = callout->ContentsValue(i).AnnotationCurveOccurrence();
      REQUIRE(!aco.IsNull());
      const auto set = Handle(StepShape_GeometricCurveSet)::DownCast(aco->Item());
      REQUIRE(!set.IsNull());
      for (int k = 1; k <= set->NbElements(); k++) polylines += !Handle(StepGeom_Polyline)::DownCast(set->ElementsValue(k).Curve()).IsNull();
    }
    // At least the lines of the dimension and one stroke per character.
    CHECK(polylines > 6);
  }
  CHECK(sizeLinks == 1);
  CHECK(locationLinks == 1);
  // The plane of the distance holds its lines (normal along Y).
  int alongY = 0;
  for (const auto& p : planes) {
    const auto plane = Handle(StepGeom_Plane)::DownCast(p->Item());
    REQUIRE(!plane.IsNull());
    alongY += std::abs(plane->Position()->Axis()->DirectionRatiosValue(2)) > 1 - 1e-9;
  }
  CHECK(alongY >= 1);
}

TEST_CASE("writes the PMI of placed parts (compound of solids)", "[exchange][pmi]") {
  BRep_Builder b;
  TopoDS_Compound c;
  b.MakeCompound(c);
  b.Add(c, drilledBlock());
  b.Add(c, BRepPrimAPI_MakeBox(gp_Pnt(200, 0, 0), 10, 10, 10).Shape());
  const Json r = exportStepPmi(c, Json::parse(R"([{ "kind": "distance", "points": [[100, 30, 20], [200, 5, 5]], "dir": [1, 0, 0], "value": 100 }])"));
  CHECK(r.at("written").get<int>() == 1);
  std::istringstream in(r.at("step").get<std::string>());
  STEPControl_Reader reader;
  REQUIRE(reader.ReadStream("pmi.step", in) == IFSelect_RetDone);
  const auto loc = all<StepShape_DimensionalLocation>(reader.StepModel());
  REQUIRE(loc.size() == 1);
  CHECK(!faceOf(reader.StepModel(), loc[0]->RelatingShapeAspect()).IsNull());
  CHECK(!faceOf(reader.StepModel(), loc[0]->RelatedShapeAspect()).IsNull());
}

TEST_CASE("reads the colors of the faces of an IGES file", "[exchange]") {
  IGESControl_Controller::Init();
  IGESControl_Writer writer("MM", 0);
  REQUIRE(writer.AddShape(BRepPrimAPI_MakeBox(100, 60, 40).Shape()));
  // Faces written as trimmed surfaces (entity 144): the first one red (rank 2), the second one by an entity 314.
  const Handle(IGESData_IGESModel)& model = writer.Model();
  Handle(IGESGraph_Color) orange = new IGESGraph_Color;
  orange->Init(100, 50, 0, new TCollection_HAsciiString("orange"));
  int trimmed = 0;
  for (int i = 1; i <= model->NbEntities(); i++) {
    const Handle(IGESData_IGESEntity) e = model->Entity(i);
    if (e->TypeNumber() != 144) continue;
    if (trimmed == 0) e->InitColor(nullptr, 2);
    if (trimmed == 1) e->InitColor(orange, 0);
    trimmed++;
  }
  REQUIRE(trimmed == 6);
  model->AddWithRefs(orange);
  writer.ComputeModel();
  std::ostringstream out;
  REQUIRE(writer.Write(out));

  const Json colors = igesFaceColors(toBase64(out.str()));
  CHECK(colors.at("count") == 6);
  REQUIRE(colors.at("faces").size() == 2);
  std::vector<std::string> found;
  for (const Json& f : colors.at("faces")) {
    found.push_back(f.at("color").get<std::string>());
    CHECK(f.at("face").get<int>() >= 1);
    CHECK(f.at("size").get<double>() > 0);
  }
  std::sort(found.begin(), found.end());
  CHECK(found == std::vector<std::string>{"#ff0000", "#ff8000"});
}
