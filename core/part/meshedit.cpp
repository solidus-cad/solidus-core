// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
// Mesh editing: repair, simplify, smooth, plane cut, booleans between meshes and solids, and the hybrid combination of
// a feature tool with a mesh target (combine(), part/primitives.cpp). Results are mesh bodies (part/meshbody.hpp);
// booleans, cuts and simplification go through Manifold (mesh/manifold.hpp).
#include "part/meshedit.hpp"

#include "mesh/manifold.hpp"
#include "part/features.hpp"
#include "part/meshbody.hpp"

#include <Bnd_Box.hxx>

#include <algorithm>
#include <cmath>
#include <numbers>
#include <unordered_map>
#include <unordered_set>

namespace cad {
namespace {

uint64_t key(int32_t a, int32_t b) {
  if (a > b) std::swap(a, b);
  return uint64_t(uint32_t(a)) << 32 | uint32_t(b);
}

double diagonal(const TriMesh& m) {
  Bnd_Box box;
  for (const gp_Pnt& p : m.nodes) box.Add(p);
  return box.IsVoid() ? 0 : std::sqrt(box.SquareExtent());
}

/// Triangles around each undirected edge.
std::unordered_map<uint64_t, std::vector<int32_t>> edgeTriangles(const TriMesh& m) {
  std::unordered_map<uint64_t, std::vector<int32_t>> out;
  out.reserve(m.tris.size() * 2);
  for (size_t t = 0; t < m.tris.size(); t++)
    for (int k = 0; k < 3; k++) out[key(m.tris[t][k], m.tris[t][(k + 1) % 3])].push_back(int32_t(t));
  return out;
}

/// Does triangle `t` run along a → b (in this direction)?
bool runs(const std::array<int32_t, 3>& t, int32_t a, int32_t b) {
  for (int k = 0; k < 3; k++)
    if (t[k] == a && t[(k + 1) % 3] == b) return true;
  return false;
}

/// Connected components of the triangles (through manifold edges), component index per triangle.
std::vector<int32_t> components(const TriMesh& m, const std::unordered_map<uint64_t, std::vector<int32_t>>& edges, int32_t& count) {
  std::vector<int32_t> comp(m.tris.size(), -1);
  count = 0;
  for (size_t seed = 0; seed < m.tris.size(); seed++) {
    if (comp[seed] >= 0) continue;
    std::vector<int32_t> stack{int32_t(seed)};
    comp[seed] = count;
    while (!stack.empty()) {
      const int32_t t = stack.back();
      stack.pop_back();
      for (int k = 0; k < 3; k++)
        for (const int32_t u : edges.at(key(m.tris[t][k], m.tris[t][(k + 1) % 3])))
          if (comp[u] < 0) {
            comp[u] = count;
            stack.push_back(u);
          }
    }
    count++;
  }
  return comp;
}

/// Consistent orientation inside each component: a neighbour runs along a shared edge in the other direction. Returns the
/// number of triangles turned over.
size_t orient(TriMesh& m) {
  const auto edges = edgeTriangles(m);
  std::vector<int8_t> done(m.tris.size(), 0);
  size_t flipped = 0;
  for (size_t seed = 0; seed < m.tris.size(); seed++) {
    if (done[seed]) continue;
    done[seed] = 1;
    std::vector<int32_t> stack{int32_t(seed)};
    while (!stack.empty()) {
      const int32_t t = stack.back();
      stack.pop_back();
      for (int k = 0; k < 3; k++) {
        const int32_t a = m.tris[t][k], b = m.tris[t][(k + 1) % 3];
        const auto& around = edges.at(key(a, b));
        if (around.size() != 2) continue;  // boundary or non-manifold edge: no propagation through it
        const int32_t u = around[0] == t ? around[1] : around[0];
        if (done[u]) continue;
        done[u] = 1;
        if (runs(m.tris[u], a, b)) {
          std::swap(m.tris[u][1], m.tris[u][2]);
          flipped++;
        }
        stack.push_back(u);
      }
    }
  }
  return flipped;
}

/// Closes the holes whose boundary loop fits in a box of diagonal `size`: a fan around the centroid of the loop.
size_t fillHoles(TriMesh& m, double size) {
  // Boundary half-edges a → b: their reverse b → a is in no triangle.
  std::unordered_set<uint64_t> directed;
  directed.reserve(m.tris.size() * 3);
  auto dkey = [](int32_t a, int32_t b) { return uint64_t(uint32_t(a)) << 32 | uint32_t(b); };
  for (const auto& t : m.tris)
    for (int k = 0; k < 3; k++) directed.insert(dkey(t[k], t[(k + 1) % 3]));
  std::unordered_map<int32_t, std::vector<int32_t>> next;
  for (const auto& t : m.tris)
    for (int k = 0; k < 3; k++) {
      const int32_t a = t[k], b = t[(k + 1) % 3];
      if (!directed.count(dkey(b, a))) next[b].push_back(a);  // hole loop runs b → a (opposite of the triangles)
    }
  std::vector<int32_t> starts;
  for (const auto& [n, out] : next) starts.push_back(n);
  std::sort(starts.begin(), starts.end());
  std::unordered_set<int32_t> used;
  size_t filled = 0;
  for (const int32_t s : starts) {
    if (used.count(s) || next[s].size() != 1) continue;
    std::vector<int32_t> loop{s};
    int32_t cur = next[s][0];
    bool simple = true;
    while (cur != s) {
      if (used.count(cur) || next[cur].size() != 1 || loop.size() > m.nodes.size()) {
        simple = false;
        break;
      }
      loop.push_back(cur);
      cur = next[cur][0];
    }
    for (const int32_t n : loop) used.insert(n);
    if (!simple || loop.size() < 3) continue;
    Bnd_Box box;
    gp_XYZ c(0, 0, 0);
    for (const int32_t n : loop) {
      box.Add(m.nodes[n]);
      c += m.nodes[n].XYZ();
    }
    if (std::sqrt(box.SquareExtent()) > size) continue;
    const int32_t center = int32_t(m.nodes.size());
    m.nodes.emplace_back(c / double(loop.size()));
    for (size_t k = 0; k < loop.size(); k++) m.tris.push_back({loop[k], loop[(k + 1) % loop.size()], center});
    filled++;
  }
  return filled;
}

/// Keeps the components whose area is at least `ratio` of the largest one.
void removeSmallShells(TriMesh& m, double ratio) {
  const auto edges = edgeTriangles(m);
  int32_t count = 0;
  const std::vector<int32_t> comp = components(m, edges, count);
  if (count < 2) return;
  std::vector<double> area(count, 0);
  for (size_t t = 0; t < m.tris.size(); t++) {
    const auto& tri = m.tris[t];
    area[comp[t]] += (m.nodes[tri[1]].XYZ() - m.nodes[tri[0]].XYZ()).Crossed(m.nodes[tri[2]].XYZ() - m.nodes[tri[0]].XYZ()).Modulus() / 2;
  }
  const double largest = *std::max_element(area.begin(), area.end());
  std::vector<std::array<int32_t, 3>> kept;
  for (size_t t = 0; t < m.tris.size(); t++)
    if (area[comp[t]] >= ratio * largest) kept.push_back(m.tris[t]);
  m.tris = std::move(kept);
}

/// Each closed component turned outwards (positive volume).
void outwards(TriMesh& m) {
  const auto edges = edgeTriangles(m);
  int32_t count = 0;
  const std::vector<int32_t> comp = components(m, edges, count);
  std::vector<double> volume(count, 0);
  std::vector<bool> closed(count, true);
  for (size_t t = 0; t < m.tris.size(); t++) {
    const auto& tri = m.tris[t];
    volume[comp[t]] += m.nodes[tri[0]].XYZ().Dot(m.nodes[tri[1]].XYZ().Crossed(m.nodes[tri[2]].XYZ()));
    for (int k = 0; k < 3; k++)
      if (edges.at(key(tri[k], tri[(k + 1) % 3])).size() != 2) closed[comp[t]] = false;
  }
  for (size_t t = 0; t < m.tris.size(); t++)
    if (closed[comp[t]] && volume[comp[t]] < 0) std::swap(m.tris[t][1], m.tris[t][2]);
}

const Body& meshTarget(const BuildContext& ctx) {
  const Body* b = ctx.prev();
  if (!b || b->kind != BodyKind::Mesh) throw FeatureError("Aucun maillage cible : choisissez un corps maillé");
  return *b;
}

/// Mesh body that replaces the target (same identifier, so the same names).
Body replaced(const BuildContext& ctx, const TriMesh& m) {
  if (m.tris.empty()) throw FeatureError("Le résultat ne contient aucun triangle");
  Body b = makeMeshBody(m, ctx.targetId());
  b.created = false;
  return b;
}

manifold::OpType opOf(const std::string& op) {
  if (op == "cut") return manifold::OpType::Subtract;
  if (op == "intersect") return manifold::OpType::Intersect;
  return manifold::OpType::Add;
}

}  // namespace

Body combineMesh(const BuildContext& ctx, const Body& target, const TopoDS_Shape& tool, bool cut, bool common) {
  const manifold::Manifold a = toManifold(meshOf(target.shape));
  const manifold::Manifold b = toManifold(trianglesOf(tool));
  const manifold::Manifold r = a.Boolean(b, cut ? manifold::OpType::Subtract : common ? manifold::OpType::Intersect : manifold::OpType::Add);
  const TriMesh m = fromManifold(r);
  if (m.tris.empty()) throw FeatureError(common ? "L'intersection est vide" : "Le résultat ne contient aucun triangle");
  return replaced(ctx, m);
}

FeatureOutput buildMeshRepair(const BuildContext& ctx) {
  const Body& base = meshTarget(ctx);
  TriMesh m = meshOf(base.shape);
  const double weld = ctx.num("weld");
  if (weld < 0) throw FeatureError("La tolérance de soudure doit être positive ou nulle");
  weldMesh(m, weld > 0 ? weld : std::max(diagonal(m) * 1e-6, 1e-9));
  if (ctx.str("shells") == "yes") removeSmallShells(m, 0.01);
  orient(m);
  const double holes = ctx.num("holes");
  if (holes < 0) throw FeatureError("La taille des trous doit être positive ou nulle");
  if (holes > 0) fillHoles(m, holes);
  outwards(m);
  return replaced(ctx, m);
}

FeatureOutput buildMeshSimplify(const BuildContext& ctx) {
  const Body& base = meshTarget(ctx);
  const double tol = ctx.positive("tolerance");
  return replaced(ctx, fromManifold(toManifold(meshOf(base.shape)).Simplify(tol)));
}

FeatureOutput buildMeshSmooth(const BuildContext& ctx) {
  const Body& base = meshTarget(ctx);
  TriMesh m = meshOf(base.shape);
  const int iterations = int(std::lround(ctx.num("iterations")));
  if (iterations < 1 || iterations > 100) throw FeatureError("Le nombre de passes doit être compris entre 1 et 100");
  const bool keepSharp = ctx.str("keepSharp") != "no";
  // Neighbours of each node; fixed nodes: boundaries, non-manifold edges, and sharp edges when they are kept.
  const auto edges = edgeTriangles(m);
  std::vector<std::vector<int32_t>> around(m.nodes.size());
  std::vector<bool> fixed(m.nodes.size(), false);
  const double cosSharp = std::cos(kSharpAngle * std::numbers::pi / 180);
  auto normal = [&](int32_t t) {
    const auto& tri = m.tris[t];
    return (m.nodes[tri[1]].XYZ() - m.nodes[tri[0]].XYZ()).Crossed(m.nodes[tri[2]].XYZ() - m.nodes[tri[0]].XYZ());
  };
  for (const auto& [k, tris] : edges) {
    const int32_t a = int32_t(k >> 32), b = int32_t(k & 0xffffffff);
    around[a].push_back(b);
    around[b].push_back(a);
    bool hold = tris.size() != 2;
    if (!hold && keepSharp) {
      const gp_XYZ n1 = normal(tris[0]), n2 = normal(tris[1]);
      const double l = n1.Modulus() * n2.Modulus();
      hold = l > 0 && n1.Dot(n2) / l < cosSharp;
    }
    if (hold) fixed[a] = fixed[b] = true;
  }
  // Taubin: a shrinking step then an inflating one, so that the volume stays about the same.
  auto step = [&](double factor) {
    std::vector<gp_Pnt> next = m.nodes;
    for (size_t i = 0; i < m.nodes.size(); i++) {
      if (fixed[i] || around[i].empty()) continue;
      gp_XYZ mean(0, 0, 0);
      for (const int32_t j : around[i]) mean += m.nodes[j].XYZ();
      mean /= double(around[i].size());
      next[i].SetXYZ(m.nodes[i].XYZ() + (mean - m.nodes[i].XYZ()) * factor);
    }
    m.nodes = std::move(next);
  };
  for (int k = 0; k < iterations; k++) {
    step(0.5);
    step(-0.53);
  }
  return replaced(ctx, m);
}

FeatureOutput buildMeshPlaneCut(const BuildContext& ctx) {
  const Body& base = meshTarget(ctx);
  ctx.num("offset");
  const Json& prepared = ctx.feature().prepared;
  const auto frame = prepared.find("frame");
  if (frame == prepared.end()) throw FeatureError("Plan introuvable ou en erreur");
  const Json& o = frame->at("origin");
  const Json& n = frame->at("normal");
  const manifold::vec3 normal(n.at(0).get<double>(), n.at(1).get<double>(), n.at(2).get<double>());
  const double offset = o.at(0).get<double>() * normal.x + o.at(1).get<double>() * normal.y + o.at(2).get<double>() * normal.z;
  // first: the side the normal points to; second: the other side. Both are closed by the cut face.
  const auto [front, back] = toManifold(meshOf(base.shape)).SplitByPlane(normal, offset);
  const std::string keep = ctx.str("keep");
  const TriMesh a = fromManifold(front), b = fromManifold(back);
  if (a.tris.empty() || b.tris.empty()) throw FeatureError("Le plan ne coupe pas le maillage");
  if (keep != "both") return replaced(ctx, keep == "reverse" ? b : a);
  BodyChanges changes;
  changes.target = replaced(ctx, a);
  changes.created.push_back(makeMeshBody(b, ctx.feature().id));
  return changes;
}

FeatureOutput buildMeshBoolean(const BuildContext& ctx) {
  const Body* base = ctx.prev();
  if (!base) throw FeatureError("Aucun corps cible");
  const std::vector<std::string> ids = bodyIds(ctx.str("tools"));
  if (ids.empty()) throw FeatureError("Aucun corps à combiner");
  manifold::Manifold result = toManifold(trianglesOf(base->shape));
  const manifold::OpType op = opOf(ctx.str("op"));
  for (const std::string& id : ids) {
    if (id == ctx.targetId()) throw FeatureError("Un corps ne peut pas se combiner avec lui-même");
    const Body& tool = ctx.body(id);
    if (tool.kind == BodyKind::Surface) throw FeatureError("Un corps outil est une surface : choisissez des solides ou des maillages");
    result = result.Boolean(toManifold(trianglesOf(tool.shape)), op);
  }
  BodyChanges changes;
  changes.target = replaced(ctx, fromManifold(result));
  if (ctx.str("keep") != "yes") changes.removed = ids;
  return changes;
}

}  // namespace cad
