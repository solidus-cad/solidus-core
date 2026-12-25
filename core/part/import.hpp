// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#pragma once

#include "part/builder.hpp"

#include <string>

namespace cad {

/// Colors of the faces of an IGES file (base64, as in the importStep feature): { count: faces, faces: [{ face: k (the
/// k-th face, named "<feature>/face(k)"), color: "#rrggbb", p: center, size: area }] }, colored faces only.
Json igesFaceColors(const std::string& base64);

}  // namespace cad
