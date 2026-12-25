// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "analysis/meshregions.hpp"

#include <Bnd_Box.hxx>

#include <algorithm>
#include <cmath>
#include <deque>
#include <limits>
#include <numbers>
#include <numeric>
#include <unordered_map>

namespace cad {
namespace {

uint64_t edgeKey(int32_t a, int32_t b) {
  if (a > b) std::swap(a, b);
  return uint64_t(uint32_t(a)) << 32 | uint32_t(b);
}

double cosOf(double deg) { return std::cos(deg * std::numbers::pi / 180); }

/// Closest point of triangle (a, b, c) to p (Ericson, Real-Time Collision Detection, 5.1.5).
gp_XYZ closestOnTriangle(const gp_XYZ& p, const gp_XYZ& a, const gp_XYZ& b, const gp_XYZ& c) {
  const gp_XYZ ab = b - a, ac = c - a, ap = p - a;
  const double d1 = ab.Dot(ap), d2 = ac.Dot(ap);
  if (d1 <= 0 && d2 <= 0) return a;
  const gp_XYZ bp = p - b;
  const double d3 = ab.Dot(bp), d4 = ac.Dot(bp);
  if (d3 >= 0 && d4 <= d3) return b;
  const double vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return a + ab * (d1 / (d1 - d3));
  const gp_XYZ cp = p - c;
  const double d5 = ab.Dot(cp), d6 = ac.Dot(cp);
  if (d6 >= 0 && d5 <= d6) return c;
  const double vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return a + ac * (d2 / (d2 - d6));
  const double va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) return b + (c - b) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
  const double denom = 1 / (va + vb + vc);
  return a + ab * (vb * denom) + ac * (vc * denom);
}

double diagonal(const TriMesh& m) {
  Bnd_Box box;
  for (const gp_Pnt& p : m.nodes) box.Add(p);
  return box.IsVoid() ? 1 : std::sqrt(box.SquareExtent());
}

}  // namespace

MeshTopology meshTopology(const TriMesh& m) {
  MeshTopology t;
  t.normals.resize(m.tris.size());
  t.areas.resize(m.tris.size());
  t.neighbors.assign(m.tris.size(), {-1, -1, -1});
  std::unordered_map<uint64_t, std::vector<std::pair<int32_t, int>>> edges;
  edges.reserve(m.tris.size() * 2);
  for (size_t i = 0; i < m.tris.size(); i++) {
    const auto& tri = m.tris[i];
    const gp_XYZ n = (m.nodes[tri[1]].XYZ() - m.nodes[tri[0]].XYZ()).Crossed(m.nodes[tri[2]].XYZ() - m.nodes[tri[0]].XYZ());
    const double l = n.Modulus();
    t.areas[i] = l / 2;
    t.normals[i] = l > 0 ? n / l : gp_XYZ(0, 0, 1);
    for (int k = 0; k < 3; k++) edges[edgeKey(tri[k], tri[(k + 1) % 3])].emplace_back(int32_t(i), k);
  }
  for (const auto& [key, uses] : edges)
    if (uses.size() == 2) {
      t.neighbors[uses[0].first][uses[0].second] = uses[1].first;
      t.neighbors[uses[1].first][uses[1].second] = uses[0].first;
    }
  return t;
}

std::vector<int32_t> segmentMesh(const TriMesh& m, const MeshTopology& topo, double angleDeg) {
  const double c = cosOf(angleDeg);
  std::vector<int32_t> region(m.tris.size(), -1);
  std::vector<double> area;
  int32_t count = 0;
  for (size_t s = 0; s < m.tris.size(); s++) {
    if (region[s] >= 0) continue;
    double sum = 0;
    std::vector<int32_t> stack{int32_t(s)};
    region[s] = count;
    while (!stack.empty()) {
      const int32_t t = stack.back();
      stack.pop_back();
      sum += topo.areas[t];
      for (const int32_t n : topo.neighbors[t])
        if (n >= 0 && region[n] < 0 && topo.normals[t].Dot(topo.normals[n]) >= c) {
          region[n] = count;
          stack.push_back(n);
        }
    }
    area.push_back(sum);
    count++;
  }
  // Renumbered by decreasing area: the large regions keep the same numbers (and colours) from one query to the next.
  std::vector<int32_t> order(static_cast<size_t>(count));
  std::iota(order.begin(), order.end(), 0);
  std::stable_sort(order.begin(), order.end(), [&](int32_t a, int32_t b) { return area[a] > area[b]; });
  std::vector<int32_t> rank(static_cast<size_t>(count));
  for (int32_t i = 0; i < count; i++) rank[order[i]] = i;
  for (int32_t& r : region) r = rank[r];
  return region;
}

int32_t nearestTriangle(const TriMesh& m, const gp_Pnt& p) {
  int32_t best = -1;
  double bestD = std::numeric_limits<double>::infinity();
  for (size_t i = 0; i < m.tris.size(); i++) {
    const auto& t = m.tris[i];
    const double d = (closestOnTriangle(p.XYZ(), m.nodes[t[0]].XYZ(), m.nodes[t[1]].XYZ(), m.nodes[t[2]].XYZ()) - p.XYZ()).SquareModulus();
    if (d < bestD) {
      bestD = d;
      best = int32_t(i);
    }
  }
  return best;
}

namespace {

/// Points of a set of triangles: their nodes, each with the area-weighted normal of its triangles in the set.
void samples(const TriMesh& m, const MeshTopology& topo, const std::vector<int32_t>& tris, std::vector<gp_Pnt>& pts, std::vector<gp_Dir>& normals) {
  std::unordered_map<int32_t, gp_XYZ> sum;
  for (const int32_t t : tris)
    for (const int32_t n : m.tris[t]) {
      auto [it, added] = sum.emplace(n, gp_XYZ(0, 0, 0));
      it->second += topo.normals[t] * topo.areas[t];
    }
  // Deterministic order (the fit does not depend on the hash map).
  std::vector<int32_t> nodes;
  for (const auto& [n, s] : sum) nodes.push_back(n);
  std::sort(nodes.begin(), nodes.end());
  pts.clear();
  normals.clear();
  for (const int32_t n : nodes) {
    const gp_XYZ& s = sum[n];
    if (s.Modulus() < 1e-300) continue;
    pts.push_back(m.nodes[n]);
    normals.emplace_back(s);
  }
}

}  // namespace

std::optional<RegionFit> fitRegion(const TriMesh& m, const MeshTopology& topo, int32_t seed, PrimitiveKind kind, double angleDeg, double tolerance) {
  if (seed < 0 || size_t(seed) >= m.tris.size()) return std::nullopt;
  const double c = cosOf(angleDeg);
  // Start: the smooth neighbourhood of the seed (breadth first, a few dozen triangles).
  std::vector<char> in(m.tris.size(), 0);
  std::vector<int32_t> region{seed};
  in[seed] = 1;
  const size_t start = kind == PrimitiveKind::Plane ? 16 : 48;
  for (size_t i = 0; i < region.size() && region.size() < start; i++)
    for (const int32_t n : topo.neighbors[region[i]])
      if (n >= 0 && !in[n] && topo.normals[region[i]].Dot(topo.normals[n]) >= c && (kind != PrimitiveKind::Plane || topo.normals[seed].Dot(topo.normals[n]) >= c)) {
        in[n] = 1;
        region.push_back(n);
      }
  std::vector<gp_Pnt> pts;
  std::vector<gp_Dir> normals;
  samples(m, topo, region, pts, normals);
  std::optional<Primitive> s = fitPrimitive(kind, pts, normals);
  if (!s) return std::nullopt;
  double tol = tolerance;
  if (tol <= 0) {
    double sum = 0;
    for (const gp_Pnt& p : pts) sum += distanceTo(*s, p) * distanceTo(*s, p);
    tol = std::max(diagonal(m) * 5e-4, 3 * std::sqrt(sum / double(pts.size())));
  }
  // Growth: the neighbours lying on the primitive join the region, which is fitted again, until it stops growing.
  auto accepts = [&](int32_t t) {
    for (const int32_t n : m.tris[t])
      if (distanceTo(*s, m.nodes[n]) > tol) return false;
    const gp_XYZ centre = (m.nodes[m.tris[t][0]].XYZ() + m.nodes[m.tris[t][1]].XYZ() + m.nodes[m.tris[t][2]].XYZ()) / 3;
    return topo.normals[t].Dot(normalAt(*s, gp_Pnt(centre)).XYZ()) >= c;
  };
  // The seed region itself is kept to what lies on the primitive.
  std::vector<int32_t> kept;
  std::fill(in.begin(), in.end(), 0);
  for (const int32_t t : region)
    if (t == seed || accepts(t)) {
      kept.push_back(t);
      in[t] = 1;
    }
  region = std::move(kept);
  for (int round = 0; round < 8; round++) {
    const size_t before = region.size();
    std::deque<int32_t> queue(region.begin(), region.end());
    while (!queue.empty()) {
      const int32_t t = queue.front();
      queue.pop_front();
      for (const int32_t n : topo.neighbors[t])
        if (n >= 0 && !in[n] && accepts(n)) {
          in[n] = 1;
          region.push_back(n);
          queue.push_back(n);
        }
    }
    samples(m, topo, region, pts, normals);
    std::optional<Primitive> next = fitPrimitive(kind, pts, normals);
    if (!next) break;
    s = next;
    if (region.size() == before) break;
  }
  std::sort(region.begin(), region.end());
  return RegionFit{*s, std::move(region)};
}

std::vector<SectionCurve> sectionMesh(const TriMesh& m, const gp_Pnt& origin, const gp_Dir& normal) {
  const double diag = diagonal(m);
  const double eps = diag * 1e-9;
  std::vector<double> d(m.nodes.size());
  for (size_t i = 0; i < m.nodes.size(); i++) {
    d[i] = (m.nodes[i].XYZ() - origin.XYZ()).Dot(normal.XYZ());
    // A node on the plane is moved off it: every crossing is then through the inside of an edge.
    if (std::abs(d[i]) < eps) d[i] = eps;
  }
  // Segments between crossed edges (keyed by edge), chained through the shared edges.
  std::unordered_map<uint64_t, gp_Pnt> point;
  std::unordered_map<uint64_t, std::vector<size_t>> at;
  std::vector<std::array<uint64_t, 2>> segments;
  for (const auto& t : m.tris) {
    std::array<uint64_t, 2> seg{};
    int n = 0;
    for (int k = 0; k < 3 && n < 2; k++) {
      const int32_t a = t[k], b = t[(k + 1) % 3];
      if ((d[a] > 0) == (d[b] > 0)) continue;
      const uint64_t key = edgeKey(a, b);
      if (!point.count(key)) {
        const double f = d[a] / (d[a] - d[b]);
        point.emplace(key, gp_Pnt(m.nodes[a].XYZ() + (m.nodes[b].XYZ() - m.nodes[a].XYZ()) * f));
      }
      seg[n++] = key;
    }
    if (n != 2) continue;
    at[seg[0]].push_back(segments.size());
    at[seg[1]].push_back(segments.size());
    segments.push_back(seg);
  }
  std::vector<char> used(segments.size(), 0);
  std::vector<SectionCurve> out;
  auto walk = [&](uint64_t from, size_t first, std::vector<uint64_t>& chain) {
    size_t s = first;
    uint64_t key = from;
    while (true) {
      used[s] = 1;
      const uint64_t next = segments[s][0] == key ? segments[s][1] : segments[s][0];
      chain.push_back(next);
      key = next;
      size_t follow = SIZE_MAX;
      for (const size_t o : at[key])
        if (!used[o]) follow = o;
      if (follow == SIZE_MAX) return;
      s = follow;
    }
  };
  // Open chains first (from their ends: edges used by a single segment), then the closed loops.
  for (int pass = 0; pass < 2; pass++)
    for (size_t s = 0; s < segments.size(); s++) {
      if (used[s]) continue;
      uint64_t from = segments[s][0];
      if (pass == 0) {
        if (at[segments[s][0]].size() == 1) from = segments[s][0];
        else if (at[segments[s][1]].size() == 1) from = segments[s][1];
        else continue;
      }
      std::vector<uint64_t> chain{from};
      walk(from, s, chain);
      SectionCurve curve;
      curve.closed = pass == 1 && chain.size() > 3 && chain.front() == chain.back();
      if (curve.closed) chain.pop_back();
      for (const uint64_t k : chain) curve.points.push_back(point[k]);
      if (curve.points.size() >= 2) out.push_back(std::move(curve));
    }
  return out;
}

// --- Tree of bounding boxes -------------------------------------------------------------------------------------

struct TriangleTree::Impl {
  TriMesh mesh;
  std::vector<gp_XYZ> normals;
  struct Node {
    gp_XYZ lo, hi;
    int32_t left = -1, right = -1;
    uint32_t first = 0, count = 0;
  };
  std::vector<Node> nodes;
  std::vector<int32_t> order;

  static double boxDistance2(const Node& n, const gp_XYZ& p) {
    double s = 0;
    for (int k = 1; k <= 3; k++) {
      const double v = p.Coord(k), lo = n.lo.Coord(k), hi = n.hi.Coord(k);
      const double e = v < lo ? lo - v : v > hi ? v - hi : 0;
      s += e * e;
    }
    return s;
  }

  int32_t build(uint32_t first, uint32_t count) {
    Node node;
    node.lo = gp_XYZ(1e300, 1e300, 1e300);
    node.hi = gp_XYZ(-1e300, -1e300, -1e300);
    for (uint32_t i = first; i < first + count; i++)
      for (const int32_t v : mesh.tris[order[i]])
        for (int k = 1; k <= 3; k++) {
          node.lo.SetCoord(k, std::min(node.lo.Coord(k), mesh.nodes[v].XYZ().Coord(k)));
          node.hi.SetCoord(k, std::max(node.hi.Coord(k), mesh.nodes[v].XYZ().Coord(k)));
        }
    const int32_t id = int32_t(nodes.size());
    nodes.push_back(node);
    if (count <= 8) {
      nodes[id].first = first;
      nodes[id].count = count;
      return id;
    }
    // Median split along the longest side of the box.
    const gp_XYZ ext = node.hi - node.lo;
    const int axis = ext.X() >= ext.Y() && ext.X() >= ext.Z() ? 1 : ext.Y() >= ext.Z() ? 2 : 3;
    auto centre = [&](int32_t t) {
      const auto& tri = mesh.tris[t];
      return mesh.nodes[tri[0]].XYZ().Coord(axis) + mesh.nodes[tri[1]].XYZ().Coord(axis) + mesh.nodes[tri[2]].XYZ().Coord(axis);
    };
    const uint32_t half = count / 2;
    std::nth_element(order.begin() + first, order.begin() + first + half, order.begin() + first + count, [&](int32_t a, int32_t b) { return centre(a) < centre(b); });
    const int32_t l = build(first, half);
    const int32_t r = build(first + half, count - half);
    nodes[id].left = l;
    nodes[id].right = r;
    return id;
  }

  gp_XYZ closest(int32_t t, const gp_XYZ& p) const {
    const auto& tri = mesh.tris[t];
    return closestOnTriangle(p, mesh.nodes[tri[0]].XYZ(), mesh.nodes[tri[1]].XYZ(), mesh.nodes[tri[2]].XYZ());
  }

  void nearest(int32_t id, const gp_XYZ& p, double& best, int32_t& bestT) const {
    const Node& n = nodes[id];
    if (boxDistance2(n, p) >= best) return;
    if (n.left < 0) {
      for (uint32_t i = n.first; i < n.first + n.count; i++) {
        const double d = (closest(order[i], p) - p).SquareModulus();
        if (d < best) {
          best = d;
          bestT = order[i];
        }
      }
      return;
    }
    const double dl = boxDistance2(nodes[n.left], p), dr = boxDistance2(nodes[n.right], p);
    if (dl <= dr) {
      nearest(n.left, p, best, bestT);
      nearest(n.right, p, best, bestT);
    } else {
      nearest(n.right, p, best, bestT);
      nearest(n.left, p, best, bestT);
    }
  }

  /// Side of p seen from the triangles within `limit2` (squared) of it: sum of (p - q) · n over them, q the closest
  /// point of each one (several triangles when p is as close to several faces, edges or vertices).
  void sideWithin(int32_t id, const gp_XYZ& p, double limit2, double& side) const {
    const Node& n = nodes[id];
    if (boxDistance2(n, p) > limit2) return;
    if (n.left < 0) {
      for (uint32_t i = n.first; i < n.first + n.count; i++) {
        const gp_XYZ q = closest(order[i], p);
        if ((q - p).SquareModulus() <= limit2) side += (p - q).Dot(normals[order[i]]);
      }
      return;
    }
    sideWithin(n.left, p, limit2, side);
    sideWithin(n.right, p, limit2, side);
  }
};

TriangleTree::TriangleTree(TriMesh mesh) : impl_(std::make_unique<Impl>()) {
  impl_->mesh = std::move(mesh);
  const TriMesh& m = impl_->mesh;
  impl_->normals.resize(m.tris.size());
  for (size_t i = 0; i < m.tris.size(); i++) {
    const auto& t = m.tris[i];
    const gp_XYZ n = (m.nodes[t[1]].XYZ() - m.nodes[t[0]].XYZ()).Crossed(m.nodes[t[2]].XYZ() - m.nodes[t[0]].XYZ());
    impl_->normals[i] = n.Modulus() > 0 ? n / n.Modulus() : gp_XYZ(0, 0, 0);
  }
  impl_->order.resize(m.tris.size());
  std::iota(impl_->order.begin(), impl_->order.end(), 0);
  if (!m.tris.empty()) impl_->build(0, uint32_t(m.tris.size()));
}

TriangleTree::~TriangleTree() = default;

bool TriangleTree::empty() const { return impl_->nodes.empty(); }

double TriangleTree::signedDistance(const gp_Pnt& p) const {
  if (empty()) return std::numeric_limits<double>::quiet_NaN();
  double best = std::numeric_limits<double>::infinity();
  int32_t t = -1;
  impl_->nearest(0, p.XYZ(), best, t);
  const gp_XYZ q = impl_->closest(t, p.XYZ());
  const double d = std::sqrt(best);
  double side = 0;
  const double limit = d * (1 + 1e-6) + 1e-12;
  impl_->sideWithin(0, p.XYZ(), limit * limit, side);
  if (side == 0) side = (p.XYZ() - q).Dot(impl_->normals[t]);
  return side >= 0 ? d : -d;
}

}  // namespace cad
