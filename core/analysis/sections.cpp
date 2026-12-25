// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "analysis/sections.hpp"

#include <BRepAdaptor_Curve.hxx>
#include <BRepAlgoAPI_Section.hxx>
#include <BRep_Tool.hxx>
#include <GCPnts_QuasiUniformDeflection.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Edge.hxx>
#include <gp_Pln.hxx>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <string>

namespace cad {
namespace {

struct P2 {
  double x, y;
};

double dist2(const P2& a, const P2& b) { return (a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y); }

/// Points of an edge on its exact curve within `deflection`, in the frame of the plane.
std::vector<P2> sampleEdge(const TopoDS_Edge& edge, const gp_Ax3& plane, double deflection) {
  std::vector<P2> out;
  if (BRep_Tool::Degenerated(edge)) return out;
  const BRepAdaptor_Curve c(edge);
  const gp_XYZ o = plane.Location().XYZ(), x = plane.XDirection().XYZ(), y = plane.YDirection().XYZ();
  auto push = [&](const gp_Pnt& p) {
    const gp_XYZ v = p.XYZ() - o;
    out.push_back({v.Dot(x), v.Dot(y)});
  };
  const double u0 = c.FirstParameter(), u1 = c.LastParameter();
  GCPnts_QuasiUniformDeflection d(c, deflection, u0, u1);
  if (d.IsDone() && d.NbPoints() >= 2) {
    for (int k = 1; k <= d.NbPoints(); k++) push(d.Value(k));
  } else {
    // Sampling refused (degenerate parameterisation): a uniform one.
    constexpr int n = 256;
    for (int k = 0; k <= n; k++) push(c.Value(u0 + (u1 - u0) * k / n));
  }
  return out;
}

/// Chains of polylines joined end to end (within `tol`): the closed ones, without the repeated first point.
std::vector<std::vector<P2>> chainLoops(std::vector<std::vector<P2>> polys, double tol, int& open) {
  const double t2 = tol * tol;
  std::vector<std::vector<P2>> loops;
  std::vector<bool> used(polys.size(), false);
  auto append = [](std::vector<P2>& to, const std::vector<P2>& from, bool reversed) {
    if (reversed)
      for (auto it = from.rbegin() + 1; it != from.rend(); ++it) to.push_back(*it);
    else
      for (auto it = from.begin() + 1; it != from.end(); ++it) to.push_back(*it);
  };
  for (size_t s = 0; s < polys.size(); s++) {
    if (used[s] || polys[s].size() < 2) continue;
    used[s] = true;
    std::vector<P2> loop = polys[s];
    bool closed = dist2(loop.front(), loop.back()) <= t2 && loop.size() > 2;
    while (!closed) {
      bool grown = false;
      for (size_t k = 0; k < polys.size() && !grown; k++) {
        if (used[k] || polys[k].size() < 2) continue;
        if (dist2(loop.back(), polys[k].front()) <= t2) {
          append(loop, polys[k], false);
          grown = true;
        } else if (dist2(loop.back(), polys[k].back()) <= t2) {
          append(loop, polys[k], true);
          grown = true;
        }
        if (grown) used[k] = true;
      }
      if (!grown) break;
      closed = dist2(loop.front(), loop.back()) <= t2;
    }
    if (!closed) {
      open++;
      continue;
    }
    loop.pop_back();
    if (loop.size() >= 3) loops.push_back(std::move(loop));
  }
  return loops;
}

/// Coordinates rounded to 1e-7 mm: shorter JSON, far below any chord tolerance.
double rounded(double v) { return std::round(v * 1e7) / 1e7; }

}  // namespace

PlanarSections planarSections(const TopoDS_Shape& shape, const gp_Ax3& frame, const std::vector<double>& levels, const PlanarSectionsOptions& options) {
  if (levels.size() > MAX_SECTION_LEVELS)
    throw SectionsBudgetError("planarSections: too many levels (" + std::to_string(levels.size()) + ", at most " + std::to_string(MAX_SECTION_LEVELS) + ")");
  const double deflection = std::max(1e-6, options.deflection);
  const auto start = std::chrono::steady_clock::now();
  PlanarSections out;
  size_t points = 0;
  for (const double h : levels) {
    if (std::chrono::duration<double>(std::chrono::steady_clock::now() - start).count() > options.seconds)
      throw SectionsBudgetError("planarSections: over the time budget (" + std::to_string(int(options.seconds)) + " s)");
    gp_Ax3 at = frame;
    at.SetLocation(frame.Location().Translated(gp_Vec(frame.Direction()) * h));
    BRepAlgoAPI_Section section(shape, gp_Pln(at), false);
    section.ComputePCurveOn1(false);
    section.Approximation(false);
    section.SetRunParallel(false);
    section.Build();
    if (!section.IsDone()) throw std::runtime_error("planarSections: section failed at level " + std::to_string(h));
    std::vector<std::vector<P2>> polys;
    double tol = 1e-4;
    for (TopExp_Explorer ex(section.Shape(), TopAbs_EDGE); ex.More(); ex.Next()) {
      const TopoDS_Edge& e = TopoDS::Edge(ex.Current());
      tol = std::max(tol, 2 * BRep_Tool::Tolerance(e));
      std::vector<P2> pts = sampleEdge(e, at, deflection);
      if (pts.size() >= 2) polys.push_back(std::move(pts));
    }
    const std::vector<std::vector<P2>> loops = chainLoops(std::move(polys), tol, out.open);
    out.data.push_back(double(loops.size()));
    for (const auto& loop : loops) {
      points += loop.size();
      if (points > options.maxPoints) throw SectionsBudgetError("planarSections: too many points (more than " + std::to_string(options.maxPoints) + ")");
      out.data.push_back(double(loop.size()));
      for (const P2& p : loop) {
        out.data.push_back(rounded(p.x));
        out.data.push_back(rounded(p.y));
      }
    }
  }
  return out;
}

}  // namespace cad
