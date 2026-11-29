// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Body imported from a file embedded in the document (base64), added to the previous body. Read in memory,
// without a temporary file:
//   - "step" (default): STEP, units converted to mm by the reader;
//   - "iges": IGES, units converted to mm by the reader;
//   - "brep": OCCT BRep, text or binary (the shapes of a FreeCAD .FCStd file), already in mm.
// Op "new": a new body instead of an addition to the previous one.
// Naming: the k-th face of the file (TopExp::MapShapes order) is "<id>/face(k)".
#include "part/features.hpp"

#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BinTools.hxx>
#include <IGESControl_Controller.hxx>
#include <IGESControl_Reader.hxx>
#include <Standard_Failure.hxx>
#include <STEPControl_Reader.hxx>
#include <TopExp.hxx>
#include <TopTools_IndexedMapOfShape.hxx>

#include <array>
#include <atomic>
#include <filesystem>
#include <fstream>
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
TopoDS_Shape readIges(const std::string& bytes) {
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
  return reader.OneShape();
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

}  // namespace cad
