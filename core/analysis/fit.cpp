// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "analysis/fit.hpp"

#include <gp_Vec.hxx>
#include <gp_XYZ.hxx>

#include <algorithm>
#include <array>
#include <cmath>
#include <numbers>

namespace cad {
namespace {

using Mat3 = std::array<std::array<double, 3>, 3>;

/// Solves the n × n system `a x = b` (Gauss, partial pivoting); false if it is singular.
template <size_t N>
bool solve(std::array<std::array<double, N>, N> a, std::array<double, N> b, std::array<double, N>& x) {
  double scale = 0;
  for (const auto& row : a)
    for (double v : row) scale = std::max(scale, std::abs(v));
  if (scale == 0) return false;
  for (size_t c = 0; c < N; c++) {
    size_t p = c;
    for (size_t r = c + 1; r < N; r++)
      if (std::abs(a[r][c]) > std::abs(a[p][c])) p = r;
    if (std::abs(a[p][c]) < scale * 1e-13) return false;
    std::swap(a[p], a[c]);
    std::swap(b[p], b[c]);
    for (size_t r = c + 1; r < N; r++) {
      const double k = a[r][c] / a[c][c];
      for (size_t j = c; j < N; j++) a[r][j] -= k * a[c][j];
      b[r] -= k * b[c];
    }
  }
  for (size_t c = N; c-- > 0;) {
    double s = b[c];
    for (size_t j = c + 1; j < N; j++) s -= a[c][j] * x[j];
    x[c] = s / a[c][c];
  }
  return true;
}

/// Eigenvector of the smallest eigenvalue of a symmetric 3 × 3 matrix (cyclic Jacobi); `ratio`: smallest eigenvalue
/// over the middle one (0: a well-defined direction).
gp_XYZ smallestEigenvector(Mat3 a, double* ratio = nullptr) {
  Mat3 v{{{1, 0, 0}, {0, 1, 0}, {0, 0, 1}}};
  for (int sweep = 0; sweep < 50; sweep++) {
    const double off = a[0][1] * a[0][1] + a[0][2] * a[0][2] + a[1][2] * a[1][2];
    if (off < 1e-30) break;
    for (int p = 0; p < 2; p++)
      for (int q = p + 1; q < 3; q++) {
        if (std::abs(a[p][q]) < 1e-300) continue;
        const double theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const double t = (theta >= 0 ? 1 : -1) / (std::abs(theta) + std::sqrt(theta * theta + 1));
        const double c = 1 / std::sqrt(t * t + 1), s = t * c;
        for (int k = 0; k < 3; k++) {
          const double akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (int k = 0; k < 3; k++) {
          const double apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
        }
        for (int k = 0; k < 3; k++) {
          const double vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
  }
  std::array<int, 3> order{0, 1, 2};
  std::sort(order.begin(), order.end(), [&](int i, int j) { return a[i][i] < a[j][j]; });
  if (ratio) *ratio = a[order[1]][order[1]] > 0 ? std::max(0.0, a[order[0]][order[0]]) / a[order[1]][order[1]] : 1;
  const int k = order[0];
  return gp_XYZ(v[0][k], v[1][k], v[2][k]);
}

gp_XYZ centroid(const std::vector<gp_Pnt>& pts) {
  gp_XYZ c(0, 0, 0);
  for (const gp_Pnt& p : pts) c += p.XYZ();
  return c / double(pts.size());
}

Mat3 covariance(const std::vector<gp_XYZ>& v, const gp_XYZ& mean) {
  Mat3 m{};
  for (const gp_XYZ& x : v) {
    const gp_XYZ d = x - mean;
    for (int i = 0; i < 3; i++)
      for (int j = 0; j < 3; j++) m[i][j] += d.Coord(i + 1) * d.Coord(j + 1);
  }
  return m;
}

/// Unit vector perpendicular to `a`.
gp_XYZ perpendicular(const gp_XYZ& a) {
  const gp_XYZ t = std::abs(a.X()) < 0.9 ? gp_XYZ(1, 0, 0) : gp_XYZ(0, 1, 0);
  gp_XYZ u = a.Crossed(t);
  return u / u.Modulus();
}

std::optional<Primitive> fitPlane(const std::vector<gp_Pnt>& pts, const std::vector<gp_Dir>& normals) {
  if (pts.size() < 3) return std::nullopt;
  const gp_XYZ c = centroid(pts);
  std::vector<gp_XYZ> xyz;
  for (const gp_Pnt& p : pts) xyz.push_back(p.XYZ());
  double ratio = 0;
  gp_XYZ n = smallestEigenvector(covariance(xyz, c), &ratio);
  if (ratio > 0.5 || n.Modulus() < 1e-12) return std::nullopt;  // aligned points: no plane
  gp_XYZ sum(0, 0, 0);
  for (const gp_Dir& d : normals) sum += d.XYZ();
  if (sum.Dot(n) < 0) n.Reverse();
  return Primitive{PrimitiveKind::Plane, gp_Pnt(c), gp_Dir(n)};
}

/// Circle through 2D points (x, y): algebraic fit, then Gauss-Newton on the geometric distance.
bool fitCircle(const std::vector<std::array<double, 2>>& q, double& cx, double& cy, double& r) {
  if (q.size() < 3) return false;
  std::array<std::array<double, 3>, 3> a{};
  std::array<double, 3> b{}, x{};
  for (const auto& p : q) {
    const std::array<double, 3> row{p[0], p[1], 1};
    const double rhs = -(p[0] * p[0] + p[1] * p[1]);
    for (int i = 0; i < 3; i++) {
      for (int j = 0; j < 3; j++) a[i][j] += row[i] * row[j];
      b[i] += row[i] * rhs;
    }
  }
  if (!solve(a, b, x)) return false;
  cx = -x[0] / 2;
  cy = -x[1] / 2;
  const double r2 = cx * cx + cy * cy - x[2];
  if (r2 <= 0) return false;
  r = std::sqrt(r2);
  for (int it = 0; it < 20; it++) {
    std::array<std::array<double, 3>, 3> jtj{};
    std::array<double, 3> jtr{}, d{};
    for (const auto& p : q) {
      const double dx = p[0] - cx, dy = p[1] - cy, l = std::hypot(dx, dy);
      if (l < 1e-300) continue;
      const std::array<double, 3> j{-dx / l, -dy / l, -1};
      const double res = l - r;
      for (int i = 0; i < 3; i++) {
        for (int k = 0; k < 3; k++) jtj[i][k] += j[i] * j[k];
        jtr[i] -= j[i] * res;
      }
    }
    if (!solve(jtj, jtr, d)) break;
    cx += d[0];
    cy += d[1];
    r += d[2];
    if (std::abs(d[0]) + std::abs(d[1]) + std::abs(d[2]) < 1e-12 * std::max(1.0, r)) break;
  }
  return r > 0 && std::isfinite(r);
}

/// Axis of a surface of revolution from its normals. Cylinder (`centered` false): the normals are perpendicular to
/// the axis. Cone (`centered`): they make a constant angle with it, so they vary least along it.
std::optional<gp_XYZ> axisOfNormals(const std::vector<gp_Dir>& normals, bool centered) {
  if (normals.size() < 3) return std::nullopt;
  std::vector<gp_XYZ> n;
  for (const gp_Dir& d : normals) n.push_back(d.XYZ());
  gp_XYZ mean(0, 0, 0);
  if (centered) {
    for (const gp_XYZ& x : n) mean += x;
    mean /= double(n.size());
  }
  double ratio = 0;
  gp_XYZ a = smallestEigenvector(covariance(n, mean), &ratio);
  // The normals must spread in two directions (a flat region has a single normal).
  if (ratio > 0.5 || a.Modulus() < 1e-12) return std::nullopt;
  return a / a.Modulus();
}

std::optional<Primitive> fitCylinder(const std::vector<gp_Pnt>& pts, const std::vector<gp_Dir>& normals) {
  if (pts.size() < 5) return std::nullopt;
  const std::optional<gp_XYZ> axis = axisOfNormals(normals, false);
  if (!axis) return std::nullopt;
  const gp_XYZ u = perpendicular(*axis), v = axis->Crossed(u);
  std::vector<std::array<double, 2>> q;
  double h = 0;
  for (const gp_Pnt& p : pts) {
    q.push_back({p.XYZ().Dot(u), p.XYZ().Dot(v)});
    h += p.XYZ().Dot(*axis);
  }
  double cx, cy, r;
  if (!fitCircle(q, cx, cy, r)) return std::nullopt;
  Primitive s{PrimitiveKind::Cylinder, gp_Pnt(u * cx + v * cy + *axis * (h / double(pts.size()))), gp_Dir(*axis), r};
  return s;
}

std::optional<Primitive> fitCone(const std::vector<gp_Pnt>& pts, const std::vector<gp_Dir>& normals) {
  if (pts.size() < 6) return std::nullopt;
  const std::optional<gp_XYZ> axis = axisOfNormals(normals, true);
  if (!axis) return std::nullopt;
  // Apex: every tangent plane of a cone goes through it.
  std::array<std::array<double, 3>, 3> a{};
  std::array<double, 3> b{}, x{};
  for (size_t i = 0; i < pts.size(); i++) {
    const gp_XYZ n = normals[i].XYZ();
    const double d = n.Dot(pts[i].XYZ());
    for (int r = 0; r < 3; r++) {
      for (int c = 0; c < 3; c++) a[r][c] += n.Coord(r + 1) * n.Coord(c + 1);
      b[r] += n.Coord(r + 1) * d;
    }
  }
  if (!solve(a, b, x)) return std::nullopt;
  const gp_XYZ apex(x[0], x[1], x[2]);
  gp_XYZ dir = *axis;
  double along = 0;
  for (const gp_Pnt& p : pts) along += (p.XYZ() - apex).Dot(dir);
  if (along < 0) dir.Reverse();
  double angle = 0;
  size_t used = 0;
  for (const gp_Pnt& p : pts) {
    const gp_XYZ w = p.XYZ() - apex;
    const double l = w.Modulus();
    if (l < 1e-12) continue;
    angle += std::acos(std::clamp(w.Dot(dir) / l, -1.0, 1.0));
    used++;
  }
  if (!used) return std::nullopt;
  angle /= double(used);
  // A cylinder (apex at infinity) or a plane (half-angle of 90°) is not a cone.
  const double deg = angle * 180 / std::numbers::pi;
  if (deg < 0.5 || deg > 89.5) return std::nullopt;
  Primitive s{PrimitiveKind::Cone, gp_Pnt(apex), gp_Dir(dir)};
  s.angle = angle;
  return s;
}

std::optional<Primitive> fitSphere(const std::vector<gp_Pnt>& pts) {
  if (pts.size() < 4) return std::nullopt;
  // Centered on the centroid, scaled: a well-conditioned system whatever the position of the part.
  const gp_XYZ c0 = centroid(pts);
  double scale = 0;
  for (const gp_Pnt& p : pts) scale = std::max(scale, (p.XYZ() - c0).Modulus());
  if (scale < 1e-12) return std::nullopt;
  std::array<std::array<double, 4>, 4> a{};
  std::array<double, 4> b{}, x{};
  for (const gp_Pnt& p : pts) {
    const gp_XYZ q = (p.XYZ() - c0) / scale;
    const std::array<double, 4> row{q.X(), q.Y(), q.Z(), 1};
    const double rhs = -q.SquareModulus();
    for (int i = 0; i < 4; i++) {
      for (int j = 0; j < 4; j++) a[i][j] += row[i] * row[j];
      b[i] += row[i] * rhs;
    }
  }
  if (!solve(a, b, x)) return std::nullopt;
  gp_XYZ c(-x[0] / 2, -x[1] / 2, -x[2] / 2);
  const double r2 = c.SquareModulus() - x[3];
  if (r2 <= 0) return std::nullopt;
  double r = std::sqrt(r2);
  // Gauss-Newton on the geometric distance.
  for (int it = 0; it < 20; it++) {
    std::array<std::array<double, 4>, 4> jtj{};
    std::array<double, 4> jtr{}, d{};
    for (const gp_Pnt& p : pts) {
      const gp_XYZ w = (p.XYZ() - c0) / scale - c;
      const double l = w.Modulus();
      if (l < 1e-300) continue;
      const std::array<double, 4> j{-w.X() / l, -w.Y() / l, -w.Z() / l, -1};
      for (int i = 0; i < 4; i++) {
        for (int k = 0; k < 4; k++) jtj[i][k] += j[i] * j[k];
        jtr[i] -= j[i] * (l - r);
      }
    }
    if (!solve(jtj, jtr, d)) break;
    c += gp_XYZ(d[0], d[1], d[2]);
    r += d[3];
    if (std::abs(d[0]) + std::abs(d[1]) + std::abs(d[2]) + std::abs(d[3]) < 1e-13) break;
  }
  if (!(r > 0) || !std::isfinite(r)) return std::nullopt;
  Primitive s{PrimitiveKind::Sphere, gp_Pnt(c0 + c * scale), gp_Dir(0, 0, 1), r * scale};
  return s;
}

std::optional<Primitive> fitOnce(PrimitiveKind kind, const std::vector<gp_Pnt>& pts, const std::vector<gp_Dir>& normals) {
  switch (kind) {
    case PrimitiveKind::Plane:
      return fitPlane(pts, normals);
    case PrimitiveKind::Cylinder:
      return fitCylinder(pts, normals);
    case PrimitiveKind::Cone:
      return fitCone(pts, normals);
    case PrimitiveKind::Sphere:
      return fitSphere(pts);
  }
  return std::nullopt;
}

}  // namespace

std::optional<PrimitiveKind> primitiveKind(std::string_view name) {
  if (name == "plane") return PrimitiveKind::Plane;
  if (name == "cylinder") return PrimitiveKind::Cylinder;
  if (name == "cone") return PrimitiveKind::Cone;
  if (name == "sphere") return PrimitiveKind::Sphere;
  return std::nullopt;
}

const char* primitiveName(PrimitiveKind kind) {
  switch (kind) {
    case PrimitiveKind::Plane:
      return "plane";
    case PrimitiveKind::Cylinder:
      return "cylinder";
    case PrimitiveKind::Cone:
      return "cone";
    case PrimitiveKind::Sphere:
      return "sphere";
  }
  return "plane";
}

double distanceTo(const Primitive& s, const gp_Pnt& p) {
  const gp_XYZ w = p.XYZ() - s.origin.XYZ();
  const gp_XYZ a = s.axis.XYZ();
  switch (s.kind) {
    case PrimitiveKind::Plane:
      return std::abs(w.Dot(a));
    case PrimitiveKind::Cylinder:
      return std::abs((w - a * w.Dot(a)).Modulus() - s.radius);
    case PrimitiveKind::Sphere:
      return std::abs(w.Modulus() - s.radius);
    case PrimitiveKind::Cone: {
      const double h = w.Dot(a), rho = (w - a * h).Modulus();
      const double c = std::cos(s.angle), sn = std::sin(s.angle);
      // Generator of the cone in the (h, rho) half-plane: beyond the apex, the distance to the apex.
      if (h * c + rho * sn < 0) return w.Modulus();
      return std::abs(rho * c - h * sn);
    }
  }
  return 0;
}

gp_Dir normalAt(const Primitive& s, const gp_Pnt& p) {
  const gp_XYZ w = p.XYZ() - s.origin.XYZ();
  const gp_XYZ a = s.axis.XYZ();
  switch (s.kind) {
    case PrimitiveKind::Plane:
      return s.axis;
    case PrimitiveKind::Sphere:
      return w.Modulus() > 1e-12 ? gp_Dir(w) : s.axis;
    case PrimitiveKind::Cylinder:
    case PrimitiveKind::Cone: {
      gp_XYZ e = w - a * w.Dot(a);
      e = e.Modulus() > 1e-12 ? e / e.Modulus() : perpendicular(a);
      if (s.kind == PrimitiveKind::Cylinder) return gp_Dir(e);
      return gp_Dir(e * std::cos(s.angle) - a * std::sin(s.angle));
    }
  }
  return s.axis;
}

std::optional<Primitive> fitPrimitive(PrimitiveKind kind, const std::vector<gp_Pnt>& points, const std::vector<gp_Dir>& normals) {
  if (points.size() != normals.size()) return std::nullopt;
  std::vector<gp_Pnt> pts = points;
  std::vector<gp_Dir> nrm = normals;
  std::optional<Primitive> s = fitOnce(kind, pts, nrm);
  // Trimmed least squares: the points beyond 2.5 times the RMS distance are dropped, twice at most.
  for (int round = 0; s && round < 2; round++) {
    double sum = 0;
    for (const gp_Pnt& p : pts) sum += distanceTo(*s, p) * distanceTo(*s, p);
    const double limit = 2.5 * std::sqrt(sum / double(pts.size()));
    std::vector<gp_Pnt> keptP;
    std::vector<gp_Dir> keptN;
    for (size_t i = 0; i < pts.size(); i++)
      if (distanceTo(*s, pts[i]) <= limit) {
        keptP.push_back(pts[i]);
        keptN.push_back(nrm[i]);
      }
    if (keptP.size() == pts.size() || keptP.size() < pts.size() / 2) break;
    std::optional<Primitive> next = fitOnce(kind, keptP, keptN);
    if (!next) break;
    s = next;
    pts = std::move(keptP);
    nrm = std::move(keptN);
  }
  return s;
}

}  // namespace cad
