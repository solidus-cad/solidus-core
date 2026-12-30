// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Analysis requests (Engine::query) on the bodies of the last recompute of a document. JSON in and out; triangle
// indices and values per corner follow the display mesh of a mesh body (its triangles in the order of meshOf, which is
// the order of core/mesh/mesh.cpp).
//
//  { kind: "meshRegions", body?, angle? }                    → { body, count, regions: [region per triangle] }
//  { kind: "meshFit", point, primitive, body?, angle?, tolerance? }
//      → { body, primitive, origin, axis, radius, angle (°), center, extent: [min, max along the axis], triangles }
//  { kind: "meshSection", origin, normal, body? }           → { curves: [{ points: [x, y, z, …], closed }] }
//  { kind: "meshDeviation", body?, reference?: [ids] }      → { body, values: [signed distance per corner], min, max }
//  { kind: "igesColors", data }                             → see part/import.hpp (IGES file in base64, no document)
//  { kind: "stepPmi", dims, parts?: [{ docId, matrix }] }     → STEP AP242 with the 3D dimensions, see io/pmi.hpp: of the
//      part (its solids), or of the parts placed by their matrices (column-major 4×4, as exportPlaced)
//  { kind: "recognize", body? }                              → see analysis/recognize.hpp
//  { kind: "planarSections", origin, axis, xDir?, levels: [h…], deflection?, body?, seconds? }
//      → { count, data: [per level: loops, per loop: points, x, y…], open, ms }: exact sections of the solids of the part
//        (or of the body named) by the planes normal to `axis` at the heights `levels` from `origin`, points in the frame
//        (origin + h·axis, xDir, axis × xDir), see analysis/sections.hpp. Errors beyond the budget start with
//        "planarSections: too".
//  { kind: "bodyBrep", body, matrix? }                       → { data: base64 binary BRep of the body (moved by the column-major
//        4×4 `matrix`), names: [topological name per face, TopExp::MapShapes order], sig: geometric fingerprint (faces:
//        area and center, rounded) }: body of a part derived by another one (derive feature, body mode).
#include "analysis/meshregions.hpp"
#include "analysis/recognize.hpp"
#include "analysis/sections.hpp"
#include "document/engine.hpp"
#include "io/pmi.hpp"
#include "mesh/manifold.hpp"
#include "part/import.hpp"
#include "part/meshbody.hpp"

#include <BRepBuilderAPI_Transform.hxx>
#include <BRepGProp.hxx>
#include <BinTools.hxx>
#include <GProp_GProps.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <BRep_Builder.hxx>
#include <TopoDS_Compound.hxx>

#include <chrono>
#include <cmath>
#include <cstdio>
#include <limits>
#include <numbers>
#include <sstream>
#include <stdexcept>

namespace cad {
namespace {

gp_Pnt pointOf(const Json& j) { return gp_Pnt(j.at(0).get<double>(), j.at(1).get<double>(), j.at(2).get<double>()); }
Json xyz(const gp_XYZ& p) { return Json::array({p.X(), p.Y(), p.Z()}); }

/// STEP AP242 with PMI of the part, or of the parts placed by the request.
Json stepPmi(const Engine& engine, std::string_view docId, const Json& req) {
  std::optional<TopoDS_Shape> shape;
  if (req.contains("parts") && req.at("parts").is_array()) {
    BRep_Builder builder;
    TopoDS_Compound compound;
    builder.MakeCompound(compound);
    bool any = false;
    for (const Json& p : req.at("parts")) {
      const std::optional<TopoDS_Shape> s = engine.partShape(p.value("docId", ""));
      if (!s) continue;
      const Json& m = p.at("matrix");
      gp_Trsf t;
      t.SetValues(m[0].get<double>(), m[4].get<double>(), m[8].get<double>(), m[12].get<double>(), m[1].get<double>(), m[5].get<double>(),
                  m[9].get<double>(), m[13].get<double>(), m[2].get<double>(), m[6].get<double>(), m[10].get<double>(), m[14].get<double>());
      builder.Add(compound, BRepBuilderAPI_Transform(*s, t, true, false).Shape());
      any = true;
    }
    if (any) shape = compound;
  } else {
    shape = engine.partShape(docId);
  }
  if (!shape) throw std::runtime_error("Aucune géométrie à exporter");
  return exportStepPmi(*shape, req.contains("dims") ? req.at("dims") : Json::array());
}

std::string toBase64(const std::string& in) {
  static const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  out.reserve((in.size() + 2) / 3 * 4);
  size_t i = 0;
  for (; i + 2 < in.size(); i += 3) {
    const uint32_t v = (uint8_t(in[i]) << 16) | (uint8_t(in[i + 1]) << 8) | uint8_t(in[i + 2]);
    out += chars[(v >> 18) & 63];
    out += chars[(v >> 12) & 63];
    out += chars[(v >> 6) & 63];
    out += chars[v & 63];
  }
  if (i < in.size()) {
    const uint32_t v = (uint8_t(in[i]) << 16) | (i + 1 < in.size() ? uint8_t(in[i + 1]) << 8 : 0);
    out += chars[(v >> 18) & 63];
    out += chars[(v >> 12) & 63];
    out += i + 1 < in.size() ? chars[(v >> 6) & 63] : '=';
    out += '=';
  }
  return out;
}

/// Body of a part as derived by another one: binary BRep (no triangulation), face names, geometric fingerprint.
Json bodyBrep(const TopoDS_Shape& source, const TopoNames& names, const Json& req) {
  const std::vector<std::string> faceNames = names.faceNames(source);
  TopoDS_Shape shape = source;
  if (req.contains("matrix") && req.at("matrix").is_array() && req.at("matrix").size() == 16) {
    const Json& m = req.at("matrix");
    gp_Trsf t;
    t.SetValues(m[0].get<double>(), m[4].get<double>(), m[8].get<double>(), m[12].get<double>(), m[1].get<double>(), m[5].get<double>(),
                m[9].get<double>(), m[13].get<double>(), m[2].get<double>(), m[6].get<double>(), m[10].get<double>(), m[14].get<double>());
    // Copy of the geometry: same topology, faces in the same order (names by index).
    shape = BRepBuilderAPI_Transform(source, t, true, false).Shape();
  }
  std::ostringstream bin;
  BinTools::Write(shape, bin, Standard_False, Standard_False, BinTools_FormatVersion_CURRENT);
  // Fingerprint: area and center of each face (rounded to 1e-4), which a recompute of the same geometry reproduces even
  // when the bytes of the BRep differ (tolerances, order of the curves).
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  std::string sig = std::to_string(faces.Extent());
  char buf[96];
  for (int i = 1; i <= faces.Extent(); i++) {
    GProp_GProps g;
    BRepGProp::SurfaceProperties(faces(i), g);
    const gp_Pnt c = g.CentreOfMass();
    auto r = [](double v) { const double x = std::round(v * 1e4) / 1e4; return x == 0 ? 0.0 : x; };
    std::snprintf(buf, sizeof buf, ";%.4f,%.4f,%.4f,%.4f", r(g.Mass()), r(c.X()), r(c.Y()), r(c.Z()));
    sig += buf;
  }
  return {{"data", toBase64(bin.str())}, {"names", faceNames}, {"sig", sig}};
}

}  // namespace

Json Engine::query(std::string_view docId, const Json& req) const {
  // Requests on a file or on placed parts, not on the bodies of the document.
  if (req.value("kind", "") == "igesColors") return igesFaceColors(req.value("data", ""));
  if (req.value("kind", "") == "stepPmi") return stepPmi(*this, docId, req);
  const auto it = docs_.find(std::string(docId));
  if (it == docs_.end()) throw std::runtime_error("Aucune géométrie à analyser");
  const std::vector<BodyEntry>& bodies = it->second.bodies;
  const std::string kind = req.value("kind", "");

  // Mesh body named by the request, or the first one of the part (all of them when `all`).
  auto meshBodies = [&](bool all) {
    std::vector<const BodyEntry*> out;
    const std::string wanted = req.contains("body") && req.at("body").is_string() ? req.at("body").get<std::string>() : "";
    for (const BodyEntry& b : bodies)
      if (b.body->kind == BodyKind::Mesh && !b.consumed && (wanted.empty() || b.id == wanted)) {
        out.push_back(&b);
        if (!all && !wanted.empty()) break;
      }
    if (out.empty()) throw std::runtime_error("Aucun corps maillé : importez d'abord un maillage");
    if (!all) out.resize(1);
    return out;
  };

  if (kind == "meshRegions") {
    const BodyEntry& b = *meshBodies(false).front();
    const TriMesh m = meshOf(b.body->shape);
    const std::vector<int32_t> regions = segmentMesh(m, meshTopology(m), req.value("angle", 20.0));
    int32_t count = 0;
    for (const int32_t r : regions) count = std::max(count, r + 1);
    return {{"body", b.id}, {"count", count}, {"regions", regions}};
  }

  if (kind == "meshFit") {
    const std::optional<PrimitiveKind> pk = primitiveKind(req.value("primitive", "plane"));
    if (!pk) throw std::runtime_error("Primitive inconnue");
    const gp_Pnt p = pointOf(req.at("point"));
    // The mesh body closest to the picked point.
    const BodyEntry* best = nullptr;
    TriMesh mesh;
    int32_t seed = -1;
    double bestD = std::numeric_limits<double>::infinity();
    for (const BodyEntry* b : meshBodies(true)) {
      TriMesh m = meshOf(b->body->shape);
      const int32_t t = nearestTriangle(m, p);
      if (t < 0) continue;
      const auto& tri = m.tris[t];
      const gp_XYZ c = (m.nodes[tri[0]].XYZ() + m.nodes[tri[1]].XYZ() + m.nodes[tri[2]].XYZ()) / 3;
      const double d = (c - p.XYZ()).Modulus();
      if (d < bestD) {
        bestD = d;
        best = b;
        seed = t;
        mesh = std::move(m);
      }
    }
    if (!best) throw std::runtime_error("Aucun triangle sous le point désigné");
    const MeshTopology topo = meshTopology(mesh);
    const std::optional<RegionFit> fit = fitRegion(mesh, topo, seed, *pk, req.value("angle", 15.0), req.value("tolerance", 0.0));
    if (!fit) throw std::runtime_error(*pk == PrimitiveKind::Plane ? "Cette zone n'est pas plane" : "Cette zone ne définit pas la primitive demandée : choisissez une zone courbe plus grande");
    const Primitive& s = fit->primitive;
    gp_XYZ centre(0, 0, 0);
    double area = 0, lo = std::numeric_limits<double>::infinity(), hi = -lo;
    for (const int32_t t : fit->triangles) {
      const auto& tri = mesh.tris[t];
      centre += (mesh.nodes[tri[0]].XYZ() + mesh.nodes[tri[1]].XYZ() + mesh.nodes[tri[2]].XYZ()) * (topo.areas[t] / 3);
      area += topo.areas[t];
      for (const int32_t n : tri) {
        const double h = (mesh.nodes[n].XYZ() - s.origin.XYZ()).Dot(s.axis.XYZ());
        lo = std::min(lo, h);
        hi = std::max(hi, h);
      }
    }
    if (area > 0) centre /= area;
    return {{"body", best->id},
            {"primitive", primitiveName(s.kind)},
            {"origin", xyz(s.origin.XYZ())},
            {"axis", xyz(s.axis.XYZ())},
            {"radius", s.radius},
            {"angle", s.angle * 180 / std::numbers::pi},
            {"center", xyz(centre)},
            {"extent", Json::array({lo, hi})},
            {"triangles", fit->triangles}};
  }

  if (kind == "meshSection") {
    const gp_Pnt o = pointOf(req.at("origin"));
    const gp_Dir n(pointOf(req.at("normal")).XYZ());
    Json curves = Json::array();
    for (const BodyEntry* b : meshBodies(true))
      for (const SectionCurve& c : sectionMesh(meshOf(b->body->shape), o, n)) {
        Json pts = Json::array();
        for (const gp_Pnt& p : c.points) {
          pts.push_back(p.X());
          pts.push_back(p.Y());
          pts.push_back(p.Z());
        }
        curves.push_back({{"points", std::move(pts)}, {"closed", c.closed}, {"body", b->id}});
      }
    return {{"curves", std::move(curves)}};
  }

  if (kind == "meshDeviation") {
    const BodyEntry& b = *meshBodies(false).front();
    // Reference: the bodies named, otherwise every solid of the part (the model rebuilt over the mesh).
    std::vector<std::string> ids;
    if (req.contains("reference") && req.at("reference").is_array()) ids = req.at("reference").get<std::vector<std::string>>();
    BRep_Builder builder;
    TopoDS_Compound ref;
    builder.MakeCompound(ref);
    bool any = false;
    for (const BodyEntry& r : bodies) {
      if (&r == &b || r.consumed) continue;
      const bool named = std::find(ids.begin(), ids.end(), r.id) != ids.end();
      if (ids.empty() ? r.solid() : named) {
        builder.Add(ref, r.body->shape);
        any = true;
      }
    }
    if (!any) throw std::runtime_error("Aucun corps de référence : la carte d'écarts compare le maillage à un solide de la pièce");
    const TriangleTree tree(trianglesOf(ref));
    const TriMesh m = meshOf(b.body->shape);
    std::vector<double> node(m.nodes.size());
    double lo = std::numeric_limits<double>::infinity(), hi = -lo;
    for (size_t i = 0; i < m.nodes.size(); i++) {
      node[i] = tree.signedDistance(m.nodes[i]);
      lo = std::min(lo, node[i]);
      hi = std::max(hi, node[i]);
    }
    std::vector<float> values;
    values.reserve(m.tris.size() * 3);
    for (const auto& t : m.tris)
      for (const int32_t n : t) values.push_back(float(node[n]));
    return {{"body", b.id}, {"values", std::move(values)}, {"min", lo}, {"max", hi}};
  }

  if (kind == "recognize") {
    // B-rep imported from STEP only (see analysis/recognize.hpp).
    const std::string wanted = req.contains("body") && req.at("body").is_string() ? req.at("body").get<std::string>() : it->second.active;
    for (const BodyEntry& b : bodies)
      if (b.id == wanted) {
        if (!b.solid() || !b.step || b.fromMesh)
          throw std::runtime_error("La reconnaissance de fonctions s'applique à un solide importé d'un fichier STEP (pas à un maillage ni à un solide converti)");
        return recognizeFeatures(b.body->shape);
      }
    throw std::runtime_error("Corps introuvable");
  }

  if (kind == "bodyBrep") {
    const std::string wanted = req.value("body", "");
    for (const BodyEntry& b : bodies)
      if (b.id == wanted) {
        if (b.body->kind == BodyKind::Mesh) throw std::runtime_error("Un corps maillé ne se dérive pas : convertissez-le d'abord en solide");
        return bodyBrep(b.body->shape, b.body->names, req);
      }
    throw std::runtime_error("Corps introuvable");
  }

  if (kind == "planarSections") {
    std::optional<TopoDS_Shape> shape;
    if (req.contains("body") && req.at("body").is_string()) {
      for (const BodyEntry& b : bodies)
        if (b.id == req.at("body").get<std::string>() && b.solid()) shape = b.body->shape;
      if (!shape) throw std::runtime_error("planarSections: no solid body " + req.at("body").get<std::string>());
    } else {
      shape = partShape(docId);
      if (!shape) throw std::runtime_error("planarSections: no solid in the part");
    }
    const gp_Pnt o = pointOf(req.at("origin"));
    const gp_Dir n(pointOf(req.at("axis")).XYZ());
    gp_Ax3 frame(o, n);
    if (req.contains("xDir")) {
      const gp_XYZ x = pointOf(req.at("xDir")).XYZ();
      const gp_XYZ xp = x - n.XYZ() * x.Dot(n.XYZ());
      if (xp.Modulus() > 1e-9) frame.SetXDirection(gp_Dir(xp));
    }
    const std::vector<double> levels = req.at("levels").get<std::vector<double>>();
    PlanarSectionsOptions options;
    options.deflection = req.value("deflection", options.deflection);
    options.seconds = req.value("seconds", options.seconds);
    const auto t0 = std::chrono::steady_clock::now();
    PlanarSections s = planarSections(*shape, frame, levels, options);
    const double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();
    return {{"count", levels.size()}, {"data", std::move(s.data)}, {"open", s.open}, {"ms", ms}};
  }

  throw std::runtime_error("Requête d'analyse inconnue : " + kind);
}

}  // namespace cad
