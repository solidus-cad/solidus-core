// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Surface texture: a relief (diamond or straight knurl, hexagons, grain) displaced on picked faces of a solid or of a
// mesh. The target is triangulated finely (one tag per triangle: its B-rep face), the triangles of the picked faces are
// subdivided until their edges are shorter than the resolution (conforming splits, no T-junction, so a closed body
// stays closed), then each node moves along its normal by the height of the pattern. The result replaces the target as
// a mesh body (part/meshbody.hpp), ready for STL / 3MF.
//
// Pattern coordinates: arc length around and along the axis on a cylinder or a cone (the pitch is adjusted so that a
// whole number of cells goes round, no seam), a frame of the plane on a planar face, a triplanar blend elsewhere
// (other surfaces, mesh targets). The grain is a 3D noise of the position, seamless everywhere. The relief fades out
// over half a pitch near the boundary of the picked faces (and the sharp edges of a mesh), whose nodes do not move.
#include "mesh/mesh.hpp"
#include "part/features.hpp"
#include "part/meshbody.hpp"

#include <BRepAdaptor_Surface.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopTools_IndexedMapOfShape.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <gp_Ax3.hxx>
#include <gp_Cone.hxx>
#include <gp_Cylinder.hxx>
#include <gp_Pln.hxx>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <functional>
#include <numbers>
#include <queue>
#include <unordered_map>
#include <vector>

namespace cad {
namespace {

/// Above this many triangles the texture is refused (memory and time of the WASM kernel).
constexpr size_t kMaxTextureTriangles = 3'000'000;

enum class Pattern { Diamond, Straight, Hexagon, Grain };

/// How the pattern is laid on a face.
struct Mapping {
  enum Kind { Triplanar, Plane, Cylinder, Cone } kind = Triplanar;
  gp_Ax3 frame;
  /// Radius of the cylinder, mean radius of the cone (arc length = angle × radius).
  double radius = 0;
  /// Cosine of the half-angle of the cone (slant length = height / cos).
  double slant = 1;
  /// Stretch of the coordinate around the axis so that a whole number of cells goes round.
  double uScale = 1;
};

struct Tagged {
  TriMesh mesh;
  /// Index in `maps` of the face of each triangle, -1 when its face is not textured.
  std::vector<int32_t> tag;
  std::vector<Mapping> maps;
};

uint64_t edgeKey(int32_t a, int32_t b) {
  if (a > b) std::swap(a, b);
  return uint64_t(uint32_t(a)) << 32 | uint32_t(b);
}

gp_XYZ triNormal(const TriMesh& m, const std::array<int32_t, 3>& t) {
  return (m.nodes[t[1]].XYZ() - m.nodes[t[0]].XYZ()).Crossed(m.nodes[t[2]].XYZ() - m.nodes[t[0]].XYZ());
}

/// Merges the nodes closer than `tol` (cells of size `tol`, the 27 neighbours searched); triangles keep their order (the
/// tags stay valid), degenerate ones are dropped with their tag.
void weldTagged(Tagged& t, double tol) {
  std::unordered_map<uint64_t, std::vector<int32_t>> grid;
  auto cell = [tol](double v) { return int64_t(std::floor(v / tol)); };
  auto key = [](int64_t x, int64_t y, int64_t z) {
    return (uint64_t(x) & 0x1fffff) << 42 | (uint64_t(y) & 0x1fffff) << 21 | (uint64_t(z) & 0x1fffff);
  };
  std::vector<int32_t> to(t.mesh.nodes.size());
  std::vector<gp_Pnt> kept;
  for (size_t i = 0; i < t.mesh.nodes.size(); i++) {
    const gp_Pnt& p = t.mesh.nodes[i];
    const int64_t cx = cell(p.X()), cy = cell(p.Y()), cz = cell(p.Z());
    int32_t found = -1;
    for (int64_t dx = -1; dx <= 1 && found < 0; dx++)
      for (int64_t dy = -1; dy <= 1 && found < 0; dy++)
        for (int64_t dz = -1; dz <= 1 && found < 0; dz++) {
          const auto it = grid.find(key(cx + dx, cy + dy, cz + dz));
          if (it == grid.end()) continue;
          for (const int32_t j : it->second)
            if (kept[j].SquareDistance(p) <= tol * tol) {
              found = j;
              break;
            }
        }
    if (found < 0) {
      found = int32_t(kept.size());
      kept.push_back(p);
      grid[key(cx, cy, cz)].push_back(found);
    }
    to[i] = found;
  }
  std::vector<std::array<int32_t, 3>> tris;
  std::vector<int32_t> tags;
  for (size_t k = 0; k < t.mesh.tris.size(); k++) {
    const std::array<int32_t, 3> n{to[t.mesh.tris[k][0]], to[t.mesh.tris[k][1]], to[t.mesh.tris[k][2]]};
    if (n[0] == n[1] || n[1] == n[2] || n[2] == n[0]) continue;
    tris.push_back(n);
    tags.push_back(t.tag[k]);
  }
  t.mesh.nodes = std::move(kept);
  t.mesh.tris = std::move(tris);
  t.tag = std::move(tags);
}

double diagonalOf(const TriMesh& m) {
  Bnd_Box box;
  for (const gp_Pnt& p : m.nodes) box.Add(p);
  return box.IsVoid() ? 1 : std::sqrt(box.SquareExtent());
}

Mapping mappingOf(const TopoDS_Face& face) {
  Mapping map;
  const BRepAdaptor_Surface s(face, false);
  switch (s.GetType()) {
    case GeomAbs_Plane:
      map.kind = Mapping::Plane;
      map.frame = s.Plane().Position();
      break;
    case GeomAbs_Cylinder:
      map.kind = Mapping::Cylinder;
      map.frame = s.Cylinder().Position();
      map.radius = s.Cylinder().Radius();
      break;
    case GeomAbs_Cone: {
      const gp_Cone c = s.Cone();
      map.kind = Mapping::Cone;
      map.frame = c.Position();
      map.slant = std::cos(c.SemiAngle());
      // Mean radius over the face (its parameter range along the generatrix).
      const double v = (s.FirstVParameter() + s.LastVParameter()) / 2;
      map.radius = std::max(std::abs(c.RefRadius() + v * std::sin(c.SemiAngle())), 1e-6);
      break;
    }
    default:
      break;
  }
  return map;
}

/// Triangles of a solid, tagged by face: the picked ones (all of them when `picked` is empty) get a mapping.
Tagged tagSolid(const TopoDS_Shape& shape, const std::vector<TopoDS_Shape>& picked, double deflection) {
  // A copy: meshing the cached body would replace its display triangulation. The original and the copy are explored
  // side by side, which keeps the orientation of each face in its shell (a reversed face meshed forward would turn
  // its triangles inwards).
  const TopoDS_Shape copy = BRepBuilderAPI_Copy(shape, true, false).Shape();
  BRepMesh_IncrementalMesh mesher(copy, deflection, false, 0.1, false);
  Tagged out;
  TopTools_IndexedMapOfShape seen;
  TopExp_Explorer src(shape, TopAbs_FACE), dst(copy, TopAbs_FACE);
  for (; src.More() && dst.More(); src.Next(), dst.Next()) {
    const TopoDS_Face& face = TopoDS::Face(src.Current());
    if (seen.Contains(face)) continue;  // a face met twice (shared by two shells) is meshed once
    seen.Add(face);
    const bool textured = picked.empty() || std::any_of(picked.begin(), picked.end(), [&](const TopoDS_Shape& p) { return p.IsSame(face); });
    const TriMesh m = meshOf(dst.Current());
    const int32_t base = int32_t(out.mesh.nodes.size());
    out.mesh.nodes.insert(out.mesh.nodes.end(), m.nodes.begin(), m.nodes.end());
    int32_t tag = -1;
    if (textured) {
      tag = int32_t(out.maps.size());
      out.maps.push_back(mappingOf(face));
    }
    for (const auto& t : m.tris) {
      out.mesh.tris.push_back({base + t[0], base + t[1], base + t[2]});
      out.tag.push_back(tag);
    }
  }
  // Faces meshed separately share the nodes of their common edges (same edge discretization).
  weldTagged(out, std::max(diagonalOf(out.mesh) * 1e-7, 1e-9));
  return out;
}

/// Delaunay flips between two nearly coplanar triangles of the same textured face (or both untextured): the long strips of a
/// cylinder meshed by BRepMesh (angles under a degree) become well-shaped triangles, which the bisection keeps.
void improve(Tagged& t, int sweeps) {
  TriMesh& m = t.mesh;
  const double cosFlat = std::cos(5 * std::numbers::pi / 180);
  auto angleAt = [&](int32_t o, int32_t a, int32_t b) {
    const gp_XYZ u = m.nodes[a].XYZ() - m.nodes[o].XYZ(), v = m.nodes[b].XYZ() - m.nodes[o].XYZ();
    const double l = u.Modulus() * v.Modulus();
    return l > 0 ? std::acos(std::clamp(u.Dot(v) / l, -1.0, 1.0)) : 0.0;
  };
  for (int sweep = 0; sweep < sweeps; sweep++) {
    std::unordered_map<uint64_t, std::array<int32_t, 2>> edges;
    edges.reserve(m.tris.size() * 2);
    for (size_t k = 0; k < m.tris.size(); k++)
      for (int e = 0; e < 3; e++) {
        auto [it, inserted] = edges.try_emplace(edgeKey(m.tris[k][e], m.tris[k][(e + 1) % 3]), std::array<int32_t, 2>{int32_t(k), -1});
        if (!inserted) it->second[1] = it->second[1] == -1 ? int32_t(k) : -2;
      }
    std::vector<bool> touched(m.tris.size(), false);
    size_t flips = 0;
    for (const auto& [key, pair] : edges) {
      const int32_t k1 = pair[0], k2 = pair[1];
      if (k2 < 0 || touched[k1] || touched[k2] || t.tag[k1] != t.tag[k2]) continue;
      const int32_t a = int32_t(key >> 32), b = int32_t(key & 0xffffffff);
      // t1 runs a → b, t2 runs b → a (otherwise swap the roles of a and b).
      auto opposite = [&](int32_t k, int32_t x, int32_t y) {
        for (int e = 0; e < 3; e++)
          if (m.tris[k][e] == x && m.tris[k][(e + 1) % 3] == y) return m.tris[k][(e + 2) % 3];
        return -1;
      };
      int32_t p = a, q = b;
      int32_t c = opposite(k1, p, q), d = opposite(k2, q, p);
      if (c < 0 || d < 0) {
        std::swap(p, q);
        c = opposite(k1, p, q);
        d = opposite(k2, q, p);
      }
      if (c < 0 || d < 0 || c == d || edges.count(edgeKey(c, d))) continue;
      if (angleAt(c, p, q) + angleAt(d, q, p) <= std::numbers::pi + 1e-9) continue;
      const gp_XYZ n1 = triNormal(m, m.tris[k1]), n2 = triNormal(m, m.tris[k2]);
      const double l = n1.Modulus() * n2.Modulus();
      if (l <= 0 || n1.Dot(n2) / l < cosFlat) continue;
      // The new pair must keep the orientation (both normals along the old ones).
      const std::array<int32_t, 3> u{p, d, c}, w{d, q, c};
      const gp_XYZ nu = triNormal(m, u), nw = triNormal(m, w);
      if (nu.Dot(n1 + n2) <= 0 || nw.Dot(n1 + n2) <= 0) continue;
      m.tris[k1] = u;
      m.tris[k2] = w;
      touched[k1] = touched[k2] = true;
      flips++;
    }
    if (flips == 0) return;
  }
}

/// Splits the textured triangles until their edges are shorter than `size`. A triangle with 1, 2 or 3 split edges
/// becomes 2, 3 or 4 triangles (untextured neighbours too, so that no T-junction appears).
void subdivide(Tagged& t, double size) {
  const double size2 = size * size;
  auto len2 = [&](int32_t a, int32_t b) { return t.mesh.nodes[a].SquareDistance(t.mesh.nodes[b]); };
  auto longestOf = [&](const std::array<int32_t, 3>& tri) {
    int longest = 0;
    double best = -1;
    for (int e = 0; e < 3; e++) {
      const double d = len2(tri[e], tri[(e + 1) % 3]);
      if (d > best) best = d, longest = e;
    }
    return longest;
  };
  for (int pass = 0; pass < 80; pass++) {
    // Rivara bisection: the longest edge of each textured triangle longer than the size is marked; any triangle with a
    // marked edge gets its longest edge marked too, so that it is always cut across its longest side
    // first (no ever thinner slivers from long strips, a cylinder meshed by BRepMesh).
    std::unordered_map<uint64_t, int32_t> mids;
    auto mark = [&](int32_t a, int32_t b) {
      const uint64_t key = edgeKey(a, b);
      if (mids.count(key)) return false;
      mids[key] = int32_t(t.mesh.nodes.size());
      t.mesh.nodes.emplace_back((t.mesh.nodes[a].XYZ() + t.mesh.nodes[b].XYZ()) / 2);
      return true;
    };
    for (size_t k = 0; k < t.mesh.tris.size(); k++) {
      if (t.tag[k] < 0) continue;
      const auto& tri = t.mesh.tris[k];
      const int e = longestOf(tri);
      if (len2(tri[e], tri[(e + 1) % 3]) > size2) mark(tri[e], tri[(e + 1) % 3]);
    }
    if (mids.empty()) return;
    // Closure on a work list: the triangles around each newly marked edge.
    std::unordered_map<uint64_t, std::array<int32_t, 2>> around;
    around.reserve(t.mesh.tris.size() * 2);
    for (size_t k = 0; k < t.mesh.tris.size(); k++)
      for (int e = 0; e < 3; e++) {
        auto [it, inserted] = around.try_emplace(edgeKey(t.mesh.tris[k][e], t.mesh.tris[k][(e + 1) % 3]), std::array<int32_t, 2>{int32_t(k), -1});
        if (!inserted) it->second[1] = int32_t(k);
      }
    std::vector<int32_t> work;
    for (const auto& [key, idx] : mids) {
      const auto& pair = around.at(key);
      for (const int32_t k : pair)
        if (k >= 0) work.push_back(k);
    }
    while (!work.empty()) {
      const int32_t k = work.back();
      work.pop_back();
      const auto& tri = t.mesh.tris[k];
      const int e = longestOf(tri);
      if (mark(tri[e], tri[(e + 1) % 3]))
        for (const int32_t j : around.at(edgeKey(tri[e], tri[(e + 1) % 3])))
          if (j >= 0) work.push_back(j);
    }
    std::vector<std::array<int32_t, 3>> tris;
    std::vector<int32_t> tags;
    tris.reserve(t.mesh.tris.size() * 2);
    tags.reserve(t.mesh.tris.size() * 2);
    // Splits by the marked edge (the longest one first), then each half by the marked edges it still has; the edges
    // created here are never marked, so the recursion stops.
    std::function<void(std::array<int32_t, 3>, int32_t)> split = [&](std::array<int32_t, 3> tri, int32_t tag) {
      int pick = -1;
      const int longest = longestOf(tri);
      if (mids.count(edgeKey(tri[longest], tri[(longest + 1) % 3]))) pick = longest;
      for (int e = 0; e < 3 && pick < 0; e++)
        if (mids.count(edgeKey(tri[e], tri[(e + 1) % 3]))) pick = e;
      if (pick < 0) {
        tris.push_back(tri);
        tags.push_back(tag);
        return;
      }
      const int32_t a = tri[pick], b = tri[(pick + 1) % 3], c = tri[(pick + 2) % 3];
      const int32_t m = mids.at(edgeKey(a, b));
      split({a, m, c}, tag);
      split({m, b, c}, tag);
    };
    for (size_t k = 0; k < t.mesh.tris.size(); k++) split(t.mesh.tris[k], t.tag[k]);
    t.mesh.tris = std::move(tris);
    t.tag = std::move(tags);
    // Flips after each pass: the strips split across become well-shaped triangles only with the new nodes.
    improve(t, 2);
    if (t.mesh.tris.size() > kMaxTextureTriangles) throw FeatureError("Résolution trop fine pour cette surface : augmentez la résolution ou le pas");
  }
}

// --- Patterns ------------------------------------------------------------------------------------------------------

/// Triangle wave: 0 on the integers, 1 halfway.
double wave(double x) { return 1 - std::abs(2 * (x - std::floor(x)) - 1); }

double smooth(double x) {
  x = std::clamp(x, 0.0, 1.0);
  return x * x * (3 - 2 * x);
}

uint32_t hash(int64_t x, int64_t y, int64_t z, uint32_t seed) {
  uint32_t h = seed * 0x9e3779b9u ^ uint32_t(x) * 0x85ebca6bu ^ uint32_t(y) * 0xc2b2ae35u ^ uint32_t(z) * 0x27d4eb2fu;
  h ^= h >> 15;
  h *= 0x2c1b3c6du;
  h ^= h >> 12;
  h *= 0x297a2d39u;
  h ^= h >> 15;
  return h;
}

/// Value noise in [0, 1], smooth interpolation between the lattice values.
double noise(const gp_XYZ& p, uint32_t seed) {
  const double fx = std::floor(p.X()), fy = std::floor(p.Y()), fz = std::floor(p.Z());
  const int64_t x = int64_t(fx), y = int64_t(fy), z = int64_t(fz);
  const double u = smooth(p.X() - fx), v = smooth(p.Y() - fy), w = smooth(p.Z() - fz);
  auto at = [&](int dx, int dy, int dz) { return double(hash(x + dx, y + dy, z + dz, seed) & 0xffffff) / double(0xffffff); };
  auto lerp = [](double a, double b, double t) { return a + (b - a) * t; };
  return lerp(lerp(lerp(at(0, 0, 0), at(1, 0, 0), u), lerp(at(0, 1, 0), at(1, 1, 0), u), v),
              lerp(lerp(at(0, 0, 1), at(1, 0, 1), u), lerp(at(0, 1, 1), at(1, 1, 1), u), v), w);
}

/// Grain: four octaves of noise, the cell of the first one is the pitch.
double grain(const gp_XYZ& p, double pitch, uint32_t seed) {
  double sum = 0, amp = 1, total = 0, freq = 1 / pitch;
  for (int o = 0; o < 4; o++) {
    sum += amp * noise(p * freq, seed + uint32_t(o) * 101);
    total += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return std::clamp((sum / total - 0.5) * 1.8 + 0.5, 0.0, 1.0);
}

/// Hexagonal studs: neighbour centres one unit apart, a slope over 15 % of the pitch around a flat top.
double hexagon(double x, double y) {
  const double rowH = std::sqrt(3.0) / 2;
  const double row = std::floor(y / rowH);
  double best = 1e9, qx = 0, qy = 0;
  for (int dr = -1; dr <= 2; dr++) {
    const double r = row + dr;
    const double off = std::fmod(std::abs(r), 2.0) == 1 ? 0.5 : 0;
    const double cy = r * rowH;
    const double cx = std::round(x - off) + off;
    for (int dc = -1; dc <= 1; dc++) {
      const double dx = x - (cx + dc), dy = y - cy;
      const double d = dx * dx + dy * dy;
      if (d < best) best = d, qx = dx, qy = dy;
    }
  }
  // Distance to the border of the cell: the largest projection on the three directions to the neighbours.
  const double d = std::max({std::abs(qx), std::abs(0.5 * qx + rowH * qy), std::abs(-0.5 * qx + rowH * qy)});
  return std::clamp((0.5 - d) / 0.15, 0.0, 1.0);
}

struct PatternSpec {
  Pattern kind;
  double pitch;
  double cosA, sinA;
  uint32_t seed;
};

/// Height in [0, 1] of the pattern at the plane coordinates (u, v) in millimetres.
double height2(const PatternSpec& s, double u, double v) {
  const double s1 = (u * s.cosA - v * s.sinA) / s.pitch;
  switch (s.kind) {
    case Pattern::Diamond:
      return std::min(wave(s1), wave((u * s.cosA + v * s.sinA) / s.pitch));
    case Pattern::Straight:
      return wave(s1);
    case Pattern::Hexagon:
      return hexagon(u / s.pitch, v / s.pitch);
    case Pattern::Grain:
      break;
  }
  return 0;
}

/// Cells around the axis for a circumference `c`: the stretch of the coordinate around the axis.
double wrapScale(const PatternSpec& s, double c) {
  double period = 0;  // length around the axis after which the pattern repeats
  switch (s.kind) {
    case Pattern::Diamond:
    case Pattern::Straight:
      if (s.cosA < 1e-9) return 1;  // rings: any pitch goes round
      period = s.pitch / s.cosA;
      break;
    case Pattern::Hexagon:
      period = s.pitch;
      break;
    case Pattern::Grain:
      return 1;
  }
  const double cells = std::max(1.0, std::round(c / period));
  return cells * period / c;
}

double heightAt(const PatternSpec& s, const Mapping& map, const gp_Pnt& p, const gp_XYZ& n) {
  if (s.kind == Pattern::Grain) return grain(p.XYZ(), s.pitch, s.seed);
  const gp_XYZ d = p.XYZ() - map.frame.Location().XYZ();
  const double x = d.Dot(map.frame.XDirection().XYZ()), y = d.Dot(map.frame.YDirection().XYZ()), z = d.Dot(map.frame.Direction().XYZ());
  switch (map.kind) {
    case Mapping::Plane:
      return height2(s, x, y);
    case Mapping::Cylinder:
    case Mapping::Cone:
      return height2(s, std::atan2(y, x) * map.radius * map.uScale, z / map.slant);
    case Mapping::Triplanar:
      break;
  }
  // Triplanar: the three projections blended by the fourth power of the normal.
  const double wx = std::pow(n.X(), 4), wy = std::pow(n.Y(), 4), wz = std::pow(n.Z(), 4);
  const double w = std::max(wx + wy + wz, 1e-12);
  return (wx * height2(s, p.Y(), p.Z()) + wy * height2(s, p.X(), p.Z()) + wz * height2(s, p.X(), p.Y())) / w;
}

Pattern patternOf(const std::string& v) {
  if (v == "straight") return Pattern::Straight;
  if (v == "hexagon") return Pattern::Hexagon;
  if (v == "grain") return Pattern::Grain;
  if (v == "diamond") return Pattern::Diamond;
  throw FeatureError("Motif de texture inconnu");
}

}  // namespace

FeatureOutput buildMeshTexture(const BuildContext& ctx) {
  const Body* base = ctx.prev();
  if (!base) throw FeatureError("Aucun corps cible");
  if (base->kind == BodyKind::Surface) throw FeatureError("Le corps cible est une surface : choisissez un solide ou un maillage");
  PatternSpec spec{};
  spec.kind = patternOf(ctx.str("pattern"));
  spec.pitch = ctx.positive("pitch");
  const double depth = ctx.positive("depth");
  const double angle = ctx.num("angle");
  if (angle < 0 || angle > 90) throw FeatureError("L'angle doit être compris entre 0 et 90°");
  spec.cosA = std::cos(angle * std::numbers::pi / 180);
  spec.sinA = std::sin(angle * std::numbers::pi / 180);
  spec.seed = uint32_t(std::max(0L, std::lround(ctx.num("seed"))));
  const bool raised = ctx.str("side") == "raised";
  const double res = ctx.num("resolution");
  if (res < 0) throw FeatureError("La résolution doit être positive ou nulle");
  const double size = res > 0 ? res : spec.pitch / 6;
  if (size > spec.pitch / 2) throw FeatureError("La résolution doit être au plus la moitié du pas");
  if (depth > 5 * spec.pitch) throw FeatureError("La profondeur est trop grande devant le pas");

  Tagged t;
  if (base->kind == BodyKind::Mesh) {
    // A mesh body has no faces to pick: the whole mesh is textured, triplanar.
    t.mesh = meshOf(base->shape);
    t.tag.assign(t.mesh.tris.size(), 0);
    t.maps.push_back(Mapping{});
    weldTagged(t, std::max(diagonalOf(t.mesh) * 1e-7, 1e-9));
  } else {
    const std::vector<TopoDS_Shape> picked = resolveRefs(ctx, *base, TopAbs_FACE);
    const double deflection = std::clamp(depth * 0.05, 1e-3, std::max(defaultDeflection(base->shape) / 10, 1e-3));
    t = tagSolid(base->shape, picked, deflection);
  }
  if (t.mesh.tris.empty()) throw FeatureError("Le corps cible ne contient aucun triangle");

  // Estimated count before splitting: area of the textured triangles over the area of a triangle of the resolution.
  double area = 0;
  for (size_t k = 0; k < t.mesh.tris.size(); k++)
    if (t.tag[k] >= 0) area += triNormal(t.mesh, t.mesh.tris[k]).Modulus() / 2;
  if (t.mesh.tris.size() + 2.5 * area / (size * size * std::sqrt(3.0) / 4) > double(kMaxTextureTriangles))
    throw FeatureError("Résolution trop fine pour cette surface : augmentez la résolution ou le pas");

  for (Mapping& map : t.maps) {
    if (map.kind == Mapping::Cylinder || map.kind == Mapping::Cone) map.uScale = wrapScale(spec, 2 * std::numbers::pi * map.radius);
    if (map.kind == Mapping::Cylinder && !raised && depth >= 0.5 * map.radius)
      throw FeatureError("La profondeur dépasse la moitié du rayon du cylindre");
  }
  subdivide(t, size);

  TriMesh& m = t.mesh;
  const size_t n = m.nodes.size();
  // Node tag (-1: untextured or on a boundary between faces), fixed nodes, normals of the textured triangles.
  std::vector<int32_t> nodeTag(n, -2);
  std::vector<bool> fixed(n, false);
  std::vector<gp_XYZ> normal(n, gp_XYZ(0, 0, 0));
  std::unordered_map<uint64_t, std::array<int32_t, 2>> edges;  // the two triangles of each edge (-1: none yet, -2: more)
  edges.reserve(m.tris.size() * 2);
  for (size_t k = 0; k < m.tris.size(); k++) {
    const auto& tri = m.tris[k];
    const gp_XYZ tn = triNormal(m, tri);
    for (int e = 0; e < 3; e++) {
      const int32_t a = tri[e];
      if (nodeTag[a] == -2) nodeTag[a] = t.tag[k];
      else if (nodeTag[a] != t.tag[k]) nodeTag[a] = -1;
      if (t.tag[k] >= 0) normal[a] += tn;
      auto [it, inserted] = edges.try_emplace(edgeKey(a, tri[(e + 1) % 3]), std::array<int32_t, 2>{int32_t(k), -1});
      if (!inserted) it->second[1] = it->second[1] == -1 ? int32_t(k) : -2;
    }
  }
  const double cosSharp = std::cos(kSharpAngle * std::numbers::pi / 180);
  std::vector<std::vector<std::pair<int32_t, double>>> around(n);
  for (const auto& [key, tris] : edges) {
    const int32_t a = int32_t(key >> 32), b = int32_t(key & 0xffffffff);
    bool hold = tris[1] < 0;
    if (!hold) {
      const gp_XYZ n1 = triNormal(m, m.tris[tris[0]]), n2 = triNormal(m, m.tris[tris[1]]);
      const double l = n1.Modulus() * n2.Modulus();
      hold = t.tag[tris[0]] != t.tag[tris[1]] || (l > 0 && n1.Dot(n2) / l < cosSharp);
    }
    if (hold) fixed[a] = fixed[b] = true;
    const double len = m.nodes[a].Distance(m.nodes[b]);
    around[a].emplace_back(b, len);
    around[b].emplace_back(a, len);
  }
  for (size_t i = 0; i < n; i++)
    if (nodeTag[i] < 0) fixed[i] = true;

  // Distance to the nearest fixed node along the edges (Dijkstra), up to the fade length.
  const double fade = spec.pitch / 2;
  std::vector<double> dist(n, fade);
  using Item = std::pair<double, int32_t>;
  std::priority_queue<Item, std::vector<Item>, std::greater<>> queue;
  for (size_t i = 0; i < n; i++)
    if (fixed[i]) {
      dist[i] = 0;
      queue.emplace(0, int32_t(i));
    }
  while (!queue.empty()) {
    const auto [d, i] = queue.top();
    queue.pop();
    if (d > dist[i]) continue;
    for (const auto& [j, len] : around[i]) {
      const double nd = d + len;
      if (nd < dist[j]) {
        dist[j] = nd;
        queue.emplace(nd, j);
      }
    }
  }

  std::vector<gp_Pnt> moved = m.nodes;
  for (size_t i = 0; i < n; i++) {
    if (fixed[i] || normal[i].Modulus() < 1e-15) continue;
    const Mapping& map = t.maps[nodeTag[i]];
    gp_Pnt p = m.nodes[i];
    gp_XYZ nn = normal[i] / normal[i].Modulus();
    if (map.kind == Mapping::Cylinder) {
      // Back on the cylinder (the splits lie on the chords), normal along the radius.
      const gp_XYZ axis = map.frame.Direction().XYZ();
      const gp_XYZ d = p.XYZ() - map.frame.Location().XYZ();
      gp_XYZ radial = d - axis * d.Dot(axis);
      const double r = radial.Modulus();
      if (r > 1e-12) {
        radial /= r;
        const double sign = radial.Dot(nn) < 0 ? -1 : 1;
        p.SetXYZ(map.frame.Location().XYZ() + axis * d.Dot(axis) + radial * map.radius);
        nn = radial * sign;
      }
    } else if (map.kind == Mapping::Plane) {
      const gp_XYZ pn = map.frame.Direction().XYZ();
      nn = pn.Dot(nn) < 0 ? pn.Reversed() : pn;
    }
    const double h = heightAt(spec, map, p, nn);
    const double w = smooth(dist[i] / fade);
    const double offset = (raised ? depth * h : -depth * (1 - h)) * w;
    moved[i].SetXYZ(p.XYZ() + nn * offset);
  }
  m.nodes = std::move(moved);

  Body b = makeMeshBody(m, ctx.targetId());
  b.created = false;
  return b;
}

}  // namespace cad
