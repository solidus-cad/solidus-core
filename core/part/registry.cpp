// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "part/builder.hpp"
#include "part/features.hpp"

#include <algorithm>

namespace cad {

double BuildContext::num(std::string_view key) const {
  const FeatureParams& p = feature_.params;
  if (auto it = p.values.find(key); it != p.values.end()) return it->second;
  const std::string k(key);
  if (!has(key)) throw FeatureError::coded("parameterMissing", "Paramètre « " + k + " » manquant", {{"param", k}});
  if (auto it = p.errors.find(key); it != p.errors.end())
    throw FeatureError::coded("parameterInvalid", k + " : " + it->second, {{"param", k}, {"reason", it->second}});
  throw FeatureError::coded("parameterInvalid", k + " : valeur non résolue", {{"param", k}});
}

double BuildContext::positive(std::string_view key) const {
  const double v = num(key);
  if (v <= 0) {
    const std::string k(key);
    // A thickness at zero has its own code: the report proposes to give it a value rather than to edit the feature.
    throw FeatureError::coded(k.find("thickness") != std::string::npos ? "zeroThickness" : "nonPositiveValue",
                              "« " + k + " » doit être strictement positif", {{"param", k}, {"value", v}});
  }
  return v;
}

std::string BuildContext::str(std::string_view key) const {
  auto it = feature_.params.exprs.find(key);
  return it == feature_.params.exprs.end() ? std::string() : it->second;
}

const SketchProfile& BuildContext::sketch(std::string_view key) const {
  const SketchProfile* s = sketches_ ? sketches_(str(key)) : nullptr;
  if (!s) throw FeatureError::coded("sketchMissing", "Esquisse introuvable ou en erreur", {{"param", std::string(key)}, {"sketch", str(key)}});
  return *s;
}

std::vector<const SketchProfile*> BuildContext::sketches(std::string_view key) const {
  std::vector<const SketchProfile*> out;
  const std::string list = str(key);
  for (size_t at = 0; at <= list.size();) {
    const size_t comma = std::min(list.find(',', at), list.size());
    if (comma > at) {
      const std::string id(std::string_view(list).substr(at, comma - at));
      const SketchProfile* s = sketches_ ? sketches_(id) : nullptr;
      if (!s) throw FeatureError::coded("sketchMissing", "Esquisse introuvable ou en erreur", {{"param", std::string(key)}, {"sketch", id}});
      out.push_back(s);
    }
    at = comma + 1;
  }
  return out;
}

std::shared_ptr<const Tool> BuildContext::featureTool(std::string_view key) const {
  std::shared_ptr<const Tool> t = tools_ ? tools_(str(key)) : nullptr;
  if (!t)
    throw FeatureError::coded("featureMissing", "Fonction de référence introuvable, en erreur, ou sans volume à répéter",
                              {{"param", std::string(key)}, {"feature", str(key)}});
  return t;
}

const BodyList& BuildContext::bodies() const {
  static const BodyList none;
  return bodies_ ? *bodies_ : none;
}

const Body& BuildContext::body(std::string_view id) const {
  for (const auto& [bid, b] : bodies())
    if (bid == id) return *b;
  throw FeatureError("Corps introuvable");
}

std::string BuildContext::name(std::string_view role) const {
  std::string out(feature_.id);
  out += '/';
  out += role;
  return out;
}

void FeatureRegistry::add(std::string type, FeatureBuilder builder, TargetKind target) {
  builders_[std::move(type)] = {std::move(builder), target};
}

const FeatureBuilder* FeatureRegistry::find(std::string_view type) const {
  auto it = builders_.find(type);
  return it == builders_.end() ? nullptr : &it->second.first;
}

TargetKind FeatureRegistry::target(std::string_view type) const {
  auto it = builders_.find(type);
  return it == builders_.end() ? TargetKind::Solid : it->second.second;
}

void registerPartFeatures(FeatureRegistry& r) {
  r.add("box", buildBox, TargetKind::SolidOrMesh);
  r.add("cylinder", buildCylinder, TargetKind::SolidOrMesh);
  r.add("fillet", buildFillet);
  r.add("faceFillet", buildFaceFillet);
  r.add("chamfer", buildChamfer);
  r.add("shell", buildShell);
  r.add("draft", buildDraft);
  r.add("pull", buildPull);
  r.add("rib", buildRib);
  r.add("sketch", buildSketch, TargetKind::Any);
  r.add("sketch3d", buildSketch3D, TargetKind::Any);
  r.add("extrude", buildExtrude, TargetKind::SolidOrMesh);
  r.add("twistExtrude", buildTwistExtrude, TargetKind::SolidOrMesh);
  r.add("thinExtrude", buildThinExtrude, TargetKind::SolidOrMesh);
  r.add("revolve", buildRevolve, TargetKind::SolidOrMesh);
  r.add("mirror", buildMirror, TargetKind::SolidOrMesh);
  r.add("linearPattern", buildLinearPattern, TargetKind::SolidOrMesh);
  r.add("circularPattern", buildCircularPattern, TargetKind::SolidOrMesh);
  r.add("sketchPattern", buildSketchPattern, TargetKind::SolidOrMesh);
  r.add("curvePattern", buildCurvePattern, TargetKind::SolidOrMesh);
  r.add("tablePattern", buildTablePattern, TargetKind::SolidOrMesh);
  r.add("importStep", buildImportStep, TargetKind::SolidOrMesh);
  r.add("deriveBody", buildDeriveBody, TargetKind::SolidOrMesh);
  r.add("importMesh", buildImportMesh, TargetKind::Any);
  // Mesh bodies (part/meshedit.cpp): editing a mesh target, or a boolean whose result is a mesh.
  r.add("meshRepair", buildMeshRepair, TargetKind::Mesh);
  r.add("meshSimplify", buildMeshSimplify, TargetKind::Mesh);
  r.add("meshSmooth", buildMeshSmooth, TargetKind::Mesh);
  r.add("meshPlaneCut", buildMeshPlaneCut, TargetKind::Mesh);
  r.add("meshBoolean", buildMeshBoolean, TargetKind::SolidOrMesh);
  r.add("meshTexture", buildMeshTexture, TargetKind::SolidOrMesh);
  r.add("meshToSolid", buildMeshToSolid, TargetKind::Mesh);
  r.add("sweep", buildSweep, TargetKind::SolidOrMesh);
  r.add("helixSweep", buildHelixSweep, TargetKind::SolidOrMesh);
  r.add("spring", buildSpring, TargetKind::SolidOrMesh);
  r.add("loft", buildLoft, TargetKind::SolidOrMesh);
  r.add("hole", buildHole, TargetKind::SolidOrMesh);
  r.add("thread", buildThread);
  r.add("wrap", buildWrap);
  r.add("deleteFace", buildDeleteFace);
  r.add("moveHole", buildMoveHole);
  r.add("offsetFace", buildOffsetFace);
  r.add("slot", buildSlot, TargetKind::SolidOrMesh);
  r.add("profile", buildProfile, TargetKind::SolidOrMesh);
  r.add("frameMembers", buildFrameMembers);
  r.add("sheetBase", buildSheetBase);
  r.add("edgeFlange", buildEdgeFlange);
  r.add("sheetCorner", buildSheetCorner);
  r.add("sheetCut", buildSheetCut);
  r.add("sketchedBend", buildSketchedBend);
  r.add("sheetFlat", buildSheetFlat);
  r.add("sheetHem", buildSheetHem);
  r.add("sheetJog", buildSheetJog);
  r.add("sheetLouvre", buildSheetLouvre);
  r.add("sheetFromSolid", buildSheetFromSolid);
  r.add("pluginRecipe", buildPluginRecipe);
  r.add("combineBodies", buildCombineBodies);
  r.add("deleteBody", buildDeleteBody, TargetKind::Any);
  r.add("moveBody", buildMoveBody, TargetKind::Any);
  r.add("splitBody", buildSplitBody);
  // Surfaces always create a new body, whatever the target.
  r.add("surfaceExtrude", buildSurfaceExtrude, TargetKind::Any);
  r.add("surfaceRevolve", buildSurfaceRevolve, TargetKind::Any);
  r.add("surfaceSweep", buildSurfaceSweep, TargetKind::Any);
  r.add("surfaceLoft", buildSurfaceLoft, TargetKind::Any);
  r.add("planarSurface", buildPlanarSurface, TargetKind::Any);
  r.add("fillSurface", buildFillSurface, TargetKind::Any);
  r.add("offsetSurface", buildOffsetSurface, TargetKind::Any);
  r.add("knitSurface", buildKnitSurface, TargetKind::Any);
  r.add("trimSurface", buildTrimSurface, TargetKind::Any);
  r.add("extendSurface", buildExtendSurface, TargetKind::Any);
  r.add("extractFaces", buildExtractFaces, TargetKind::Any);
  r.add("thicken", buildThicken);
  r.add("closeSurface", buildCloseSurface);
  r.add("cutWithSurface", buildCutWithSurface);
  r.add("replaceFace", buildReplaceFace);
}

}  // namespace cad
