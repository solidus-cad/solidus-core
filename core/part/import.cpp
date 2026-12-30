// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Body imported from a file embedded in the document (base64), added to the previous body. Read in memory,
// without a temporary file:
//   - "step" (default): STEP, units converted to mm by the reader;
//   - "iges": IGES, units converted to mm by the reader;
//   - "brep": OCCT BRep, text or binary (the shapes of a FreeCAD .FCStd file), already in mm.
// Op "new": a new body instead of an addition to the previous one.
// Naming: the k-th face of the file (TopExp::MapShapes order) is "<id>/face(k)".
//
// deriveBody: bodies of another part (derive feature in body mode), BRep already placed in the frame of the part by the
// client. `imported`: { hash, bodies: [{ iface, op: "new" | "add" | "cut" | "intersect", data (base64 BRep), names }] }.
// The faces keep the names they had in the source ("<id>/drv(<iface>,<source name>)", `names` in MapShapes order):
// a feature placed on them follows the source when it changes upstream. The "new" bodies (fused together) become a
// new body; the others are added to, removed from or intersected with it, or with the target body when there is none.
#include "part/features.hpp"
#include "part/import.hpp"

#include <BRepGProp.hxx>
#include <BRepTools.hxx>
#include <GProp_GProps.hxx>
#include <BRep_Builder.hxx>
#include <BinTools.hxx>
#include <IGESControl_Controller.hxx>
#include <IGESControl_Reader.hxx>
#include <IGESData_IGESEntity.hxx>
#include <IGESData_IGESModel.hxx>
#include <IGESGraph_Color.hxx>
#include <Interface_InterfaceModel.hxx>
#include <TransferBRep.hxx>
#include <Transfer_TransientProcess.hxx>
#include <XSControl_TransferReader.hxx>
#include <XSControl_WorkSession.hxx>
#include <Standard_Failure.hxx>
#include <STEPControl_Reader.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdio>
#include <atomic>
#include <filesystem>
#include <fstream>
#include <optional>
#include <sstream>

namespace cad {
namespace {

std::string fromBase64(const std::string& in) {
  static const std::array<int, 256> table = [] {
    std::array<int, 256> t{};
    t.fill(-1);
    const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    for (int i = 0; i < 64; i++) t[static_cast<unsigned char>(chars[i])] = i;
    return t;
  }();
  std::string out;
  out.reserve(in.size() * 3 / 4);
  int acc = 0, bits = 0;
  for (unsigned char c : in) {
    const int v = table[c];
    if (v < 0) continue;  // padding "=", line breaks
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<char>((acc >> bits) & 0xff));
    }
  }
  return out;
}

TopoDS_Shape readStep(const std::string& bytes) {
  std::istringstream stream(bytes);
  STEPControl_Reader reader;
  if (reader.ReadStream("import.step", stream) != IFSelect_RetDone) throw FeatureError("Fichier STEP illisible");
  if (reader.TransferRoots() == 0) throw FeatureError("Le fichier STEP ne contient aucune forme");
  return reader.OneShape();
}

/// The IGES reader has no stream input (IGESSelect_WorkLibrary does not implement ReadStream): temporary file
/// (MEMFS in WASM).
/// `colors`: filled with the color of each face of the shape (TopExp::MapShapes order, as the face names), from the
/// color of its IGES entity or of the nearest entity that contains it (shell, solid), "#rrggbb"; empty when none.
TopoDS_Shape readIges(const std::string& bytes, std::vector<std::string>* colors = nullptr) {
  static std::atomic<int> counter{0};
  const std::filesystem::path path =
      std::filesystem::temp_directory_path() / ("cad-import-" + std::to_string(counter++) + ".igs");
  { std::ofstream(path, std::ios::binary).write(bytes.data(), static_cast<std::streamsize>(bytes.size())); }
  IGESControl_Controller::Init();
  IGESControl_Reader reader;
  const IFSelect_ReturnStatus status = reader.ReadFile(path.string().c_str());
  std::error_code ec;
  std::filesystem::remove(path, ec);
  if (status != IFSelect_RetDone) throw FeatureError("Fichier IGES illisible");
  if (reader.TransferRoots() == 0) throw FeatureError("Le fichier IGES ne contient aucune forme");
  TopoDS_Shape shape = reader.OneShape();
  if (colors) {
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    colors->assign(faces.Extent(), "");
    const Handle(Transfer_TransientProcess) tp = reader.WS()->TransferReader()->TransientProcess();
    const Handle(Interface_InterfaceModel) model = reader.Model();
    // As IGESCAFControl_Reader: rank color (1 to 8) or color definition (entity 314, RGB in percent). Entities that
    // contain faces first, then the faces themselves: the color of a face replaces that of its shell or solid.
    for (int pass = 0; pass < 2 && !tp.IsNull() && !model.IsNull(); pass++)
      for (int i = 1; i <= model->NbEntities(); i++) {
        const Handle(IGESData_IGESEntity) ent = Handle(IGESData_IGESEntity)::DownCast(model->Value(i));
        if (ent.IsNull() || (ent->DefColor() != IGESData_DefValue && ent->DefColor() != IGESData_DefReference)) continue;
        const Handle(Transfer_Binder) binder = tp->Find(ent);
        if (binder.IsNull()) continue;
        const TopoDS_Shape s = TransferBRep::ShapeResult(binder);
        if (s.IsNull() || (s.ShapeType() == TopAbs_FACE) != (pass == 1)) continue;
        double r = 0, g = 0, b = 0;
        if (ent->DefColor() == IGESData_DefValue) {
          // 1 black, 2 red, 3 green, 4 blue, 5 yellow, 6 magenta, 7 cyan, 8 white (IGESCAFControl::DecodeColor).
          static const int ranks[9][3] = {{1, 1, 1}, {0, 0, 0}, {1, 0, 0}, {0, 1, 0}, {0, 0, 1}, {1, 1, 0}, {1, 0, 1}, {0, 1, 1}, {1, 1, 1}};
          const int k = ent->RankColor() >= 1 && ent->RankColor() <= 8 ? ent->RankColor() : 0;
          r = ranks[k][0], g = ranks[k][1], b = ranks[k][2];
        } else {
          const Handle(IGESGraph_Color) c = Handle(IGESGraph_Color)::DownCast(ent->Color());
          if (c.IsNull()) continue;
          c->RGBIntensity(r, g, b);
          r = std::clamp(r / 100, 0.0, 1.0), g = std::clamp(g / 100, 0.0, 1.0), b = std::clamp(b / 100, 0.0, 1.0);
        }
        char hex[8];
        std::snprintf(hex, sizeof hex, "#%02x%02x%02x", static_cast<int>(std::lround(r * 255)), static_cast<int>(std::lround(g * 255)), static_cast<int>(std::lround(b * 255)));
        TopTools_IndexedMapOfShape sub;
        TopExp::MapShapes(s, TopAbs_FACE, sub);
        for (int f = 1; f <= sub.Extent(); f++)
          if (const int k = faces.FindIndex(sub(f)); k > 0) (*colors)[k - 1] = hex;
      }
  }
  return shape;
}

/// Text BRep ("DBRep_DrawableShape" / "CASCADE Topology V…") or binary ("Open CASCADE Topology V…", BinTools).
TopoDS_Shape readBrep(const std::string& bytes) {
  std::istringstream stream(bytes);
  TopoDS_Shape shape;
  try {
    // Binary files start with a line break, then the version line (BinTools_ShapeSet::Write).
    const size_t start = bytes.find_first_not_of("\r\n");
    if (start != std::string::npos && bytes.compare(start, 21, "Open CASCADE Topology") == 0) BinTools::Read(shape, stream);
    else {
      BRep_Builder builder;
      BRepTools::Read(shape, stream, builder);
    }
  } catch (const Standard_Failure&) {
    throw FeatureError("Fichier BREP illisible");
  }
  return shape;
}

}  // namespace

Json igesFaceColors(const std::string& base64) {
  std::vector<std::string> colors;
  const TopoDS_Shape shape = readIges(fromBase64(base64), &colors);
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(shape, TopAbs_FACE, faces);
  Json out = Json::array();
  for (int i = 1; i <= faces.Extent(); i++) {
    if (colors[i - 1].empty()) continue;
    GProp_GProps props;
    BRepGProp::SurfaceProperties(faces(i), props);
    const gp_Pnt c = props.CentreOfMass();
    out.push_back({{"face", i}, {"color", colors[i - 1]}, {"p", {c.X(), c.Y(), c.Z()}}, {"size", props.Mass()}});
  }
  return {{"count", faces.Extent()}, {"faces", std::move(out)}};
}

FeatureOutput buildImportStep(const BuildContext& ctx) {
  const Json& imported = ctx.feature().imported;
  const auto data = imported.find("data");
  if (data == imported.end() || !data->is_string() || data->get_ref<const std::string&>().empty())
    throw FeatureError("Fichier importé manquant");
  const std::string bytes = fromBase64(data->get<std::string>());
  const std::string format = imported.value("format", "step");
  Body tool;
  tool.shape = format == "brep" ? readBrep(bytes) : format == "iges" ? readIges(bytes) : readStep(bytes);
  if (tool.shape.IsNull()) throw FeatureError("Le fichier importé ne contient aucune forme");
  TopTools_IndexedMapOfShape faces;
  TopExp::MapShapes(tool.shape, TopAbs_FACE, faces);
  for (int i = 1; i <= faces.Extent(); i++) tool.names.set(faces(i), ctx.name("face(" + std::to_string(i) + ")"));
  // Always an addition, except op "new": each object of a FreeCAD file stays its own body.
  if (ctx.str("op") == "new") return combine(ctx, std::move(tool));
  return combine(ctx, std::move(tool), false);
}

FeatureOutput buildDeriveBody(const BuildContext& ctx) {
  const Json& imported = ctx.feature().imported;
  const auto list = imported.find("bodies");
  if (list == imported.end() || !list->is_array() || list->empty()) throw FeatureError("Corps dérivé manquant : mettez à jour la fonction");
  struct Item {
    std::string op;
    Body tool;
  };
  std::vector<Item> items;
  for (const Json& b : *list) {
    const std::string data = b.value("data", "");
    if (data.empty()) throw FeatureError("Corps dérivé manquant : mettez à jour la fonction");
    Item it{b.value("op", "new"), {}};
    it.tool.shape = readBrep(fromBase64(data));
    if (it.tool.shape.IsNull()) throw FeatureError("Le corps dérivé ne contient aucune forme");
    const std::string iface = b.value("iface", "");
    const Json names = b.value("names", Json::array());
    TopTools_IndexedMapOfShape faces;
    TopExp::MapShapes(it.tool.shape, TopAbs_FACE, faces);
    for (int i = 1; i <= faces.Extent(); i++) {
      const size_t k = size_t(i - 1);
      const std::string src = k < names.size() && names[k].is_string() && !names[k].get_ref<const std::string&>().empty()
                                  ? names[k].get<std::string>()
                                  : "face(" + std::to_string(i) + ")";
      it.tool.names.set(faces(i), ctx.name("drv(" + iface + "," + src + ")"));
    }
    items.push_back(std::move(it));
  }
  // One step of the combination: `op` applied with `tool` on `target` (nullptr: no body yet), through combine().
  FeatureInput step = ctx.feature();
  step.imported = Json();
  auto apply = [&](const Body* target, const std::string& op, Body tool) {
    step.params.exprs["op"] = op;
    const BuildContext sub(step, target, [](std::string_view) -> const SketchProfile* { return nullptr; });
    return combine(sub, std::move(tool));
  };
  std::optional<Body> base;
  for (Item& it : items)
    if (it.op == "new") base = base ? apply(&*base, "add", std::move(it.tool)) : std::move(it.tool);
  const bool created = base.has_value();
  const Body* prev = ctx.prev();
  for (Item& it : items) {
    if (it.op == "new") continue;
    const std::string op = it.op == "cut" || it.op == "intersect" ? it.op : "add";
    const Body* target = base ? &*base : prev;
    base = apply(target, op, std::move(it.tool));
  }
  Body out = std::move(*base);
  out.created = created && prev != nullptr;
  if (created) out.tool.reset();
  return out;
}

}  // namespace cad
