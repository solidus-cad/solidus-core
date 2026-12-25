// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh test documents: triangle soups encoded as the client does (SMSH, packages/sdk/src/mesh.ts).
#pragma once

#include "tests/fixtures.hpp"

#include <array>
#include <cstdint>
#include <cstring>
#include <functional>
#include <string>
#include <vector>

namespace cad::test {

using Tri = std::array<std::array<float, 3>, 3>;

/// Cube of side `s` at (x, y, z), as a triangle soup (12 triangles, 36 corners, like a binary STL), oriented outwards.
inline std::vector<Tri> cubeSoup(float s = 10, float x = 0, float y = 0, float z = 0) {
  const float P[8][3] = {{x, y, z}, {x + s, y, z}, {x + s, y + s, z}, {x, y + s, z}, {x, y, z + s}, {x + s, y, z + s}, {x + s, y + s, z + s}, {x, y + s, z + s}};
  const int T[12][3] = {{0, 2, 1}, {0, 3, 2}, {4, 5, 6}, {4, 6, 7}, {0, 1, 5}, {0, 5, 4},
                        {1, 2, 6}, {1, 6, 5}, {2, 3, 7}, {2, 7, 6}, {3, 0, 4}, {3, 4, 7}};
  std::vector<Tri> out;
  for (const auto& t : T) out.push_back({{{P[t[0]][0], P[t[0]][1], P[t[0]][2]}, {P[t[1]][0], P[t[1]][1], P[t[1]][2]}, {P[t[2]][0], P[t[2]][1], P[t[2]][2]}}});
  return out;
}

inline std::string base64(const std::string& in) {
  static const char* chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  size_t i = 0;
  for (; i + 2 < in.size(); i += 3) {
    const uint32_t v = uint8_t(in[i]) << 16 | uint8_t(in[i + 1]) << 8 | uint8_t(in[i + 2]);
    for (int k = 18; k >= 0; k -= 6) out.push_back(chars[(v >> k) & 63]);
  }
  if (i + 1 == in.size()) {
    const uint32_t v = uint8_t(in[i]) << 16;
    out += {chars[(v >> 18) & 63], chars[(v >> 12) & 63], '=', '='};
  } else if (i + 2 == in.size()) {
    const uint32_t v = uint8_t(in[i]) << 16 | uint8_t(in[i + 1]) << 8;
    out += {chars[(v >> 18) & 63], chars[(v >> 12) & 63], chars[(v >> 6) & 63], '='};
  }
  return out;
}

inline void put32(std::string& b, uint32_t v) {
  for (int k = 0; k < 4; k++) b.push_back(char((v >> (8 * k)) & 0xff));
}

/// SMSH v1 of a triangle soup: one node per corner (welding is left to the kernel).
inline std::string encode(const std::vector<Tri>& tris) {
  std::string b = "SMSH";
  put32(b, 1);
  put32(b, uint32_t(tris.size() * 3));
  put32(b, uint32_t(tris.size()));
  for (const Tri& t : tris)
    for (const auto& p : t)
      for (const float c : p) {
        uint32_t bits;
        std::memcpy(&bits, &c, 4);
        put32(b, bits);
      }
  for (uint32_t i = 0; i < tris.size() * 3; i++) put32(b, i);
  return base64(b);
}

inline Json importMesh(const std::vector<Tri>& tris, std::string id = "m", std::initializer_list<std::pair<std::string, Param>> params = {}) {
  Json f = feature(std::move(id), "importMesh", params);
  f["imported"] = {{"format", "mesh"}, {"fileName", "cube.stl"}, {"hash", std::to_string(std::hash<std::string>{}(encode(tris)))}, {"data", encode(tris)}};
  return f;
}

/// Cube of side 10 whose sides are cut in n × n squares (2 n² triangles each): a mesh with flat regions to simplify.
inline std::vector<Tri> finerCube(int n) {
  std::vector<Tri> out;
  const float s = 10, h = s / float(n);
  // Each side: origin, two edge directions (u × v points outwards).
  struct Side {
    std::array<float, 3> o, u, v;
  };
  const Side sides[6] = {{{0, 0, 0}, {0, 1, 0}, {1, 0, 0}}, {{0, 0, s}, {1, 0, 0}, {0, 1, 0}}, {{0, 0, 0}, {1, 0, 0}, {0, 0, 1}},
                         {{0, s, 0}, {0, 0, 1}, {1, 0, 0}}, {{0, 0, 0}, {0, 0, 1}, {0, 1, 0}}, {{s, 0, 0}, {0, 1, 0}, {0, 0, 1}}};
  for (const Side& side : sides)
    for (int i = 0; i < n; i++)
      for (int j = 0; j < n; j++) {
        auto p = [&](int a, int b) {
          return std::array<float, 3>{side.o[0] + h * (a * side.u[0] + b * side.v[0]), side.o[1] + h * (a * side.u[1] + b * side.v[1]),
                                      side.o[2] + h * (a * side.u[2] + b * side.v[2])};
        };
        out.push_back({p(i, j), p(i + 1, j), p(i + 1, j + 1)});
        out.push_back({p(i, j), p(i + 1, j + 1), p(i, j + 1)});
      }
  return out;
}

}  // namespace cad::test
