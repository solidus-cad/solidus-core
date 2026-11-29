// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Analysis requests (Engine::query) on the bodies of the last recompute of a document. JSON in and out.
//
//  { kind: "recognize", body? }   → see analysis/recognize.hpp
#include "analysis/recognize.hpp"
#include "document/engine.hpp"

#include <stdexcept>

namespace cad {

Json Engine::query(std::string_view docId, const Json& req) const {
  const auto it = docs_.find(std::string(docId));
  if (it == docs_.end()) throw std::runtime_error("Aucune géométrie à analyser");
  const std::vector<BodyEntry>& bodies = it->second.bodies;
  const std::string kind = req.value("kind", "");

  if (kind == "recognize") {
    // B-rep imported from STEP only (see analysis/recognize.hpp).
    const std::string wanted = req.contains("body") && req.at("body").is_string() ? req.at("body").get<std::string>() : it->second.active;
    for (const BodyEntry& b : bodies)
      if (b.id == wanted) {
        if (!b.solid() || !b.step)
          throw std::runtime_error("La reconnaissance de fonctions s'applique à un solide importé d'un fichier STEP");
        return recognizeFeatures(b.body->shape);
      }
    throw std::runtime_error("Corps introuvable");
  }

  throw std::runtime_error("Requête d'analyse inconnue : " + kind);
}

}  // namespace cad
