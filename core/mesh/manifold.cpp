// SPDX-License-Identifier: AGPL-3.0-only WITH AdditionRef-Solidus-Plugin-Exception
#include "mesh/manifold.hpp"

#include "mesh/mesh.hpp"
#include "part/builder.hpp"

#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRep_Builder.hxx>
#include <Bnd_Box.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS_Compound.hxx>

#include <algorithm>
#include <cmath>

namespace cad {

TriMesh trianglesOf(const TopoDS_Shape& shape, double deflection) {
  BRep_Builder b;
  TopoDS_Compound exact;
  b.MakeCompound(exact);
  bool hasExact = false;
  TriMesh out;
  auto append = [&out](const TriMesh& m) {
    const int32_t base = int32_t(out.nodes.size());
    out.nodes.insert(out.nodes.end(), m.nodes.begin(), m.nodes.end());
    for (const auto& t : m.tris) out.tris.push_back({base + t[0], base + t[1], base + t[2]});
  };
  for (TopExp_Explorer ex(shape, TopAbs_FACE); ex.More(); ex.Next()) {
    if (isMeshFace(ex.Current()))
      append(meshOf(ex.Current()));
    else {
      b.Add(exact, ex.Current());
      hasExact = true;
    }
  }
  if (hasExact) {
    // A copy: meshing the cached body would replace its display triangulation.
    const TopoDS_Shape copy = BRepBuilderAPI_Copy(exact, true, false).Shape();
    const double tol = deflection > 0 ? deflection : defaultDeflection(copy) / 10;
    BRepMesh_IncrementalMesh mesher(copy, tol, false, 0.1, false);
    append(meshOf(copy));
  }
  Bnd_Box box;
  for (const gp_Pnt& p : out.nodes) box.Add(p);
  const double diag = box.IsVoid() ? 1 : std::sqrt(box.SquareExtent());
  // Faces meshed separately share the nodes of their common edges (same edge discretization).
  weldMesh(out, std::max(diag * 1e-7, 1e-9));
  return out;
}

manifold::Manifold toManifold(const TriMesh& mesh) {
  manifold::MeshGL64 gl;
  gl.numProp = 3;
  gl.vertProperties.reserve(mesh.nodes.size() * 3);
  for (const gp_Pnt& p : mesh.nodes) {
    gl.vertProperties.push_back(p.X());
    gl.vertProperties.push_back(p.Y());
    gl.vertProperties.push_back(p.Z());
  }
  gl.triVerts.reserve(mesh.tris.size() * 3);
  for (const auto& t : mesh.tris)
    for (const int32_t i : t) gl.triVerts.push_back(uint64_t(i));
  manifold::Manifold m(gl);
  if (m.Status() != manifold::Manifold::Error::NoError)
    throw FeatureError("Le maillage n'est pas fermé ou n'est pas manifold : réparez-le d'abord (Maillages › Réparer)");
  return m;
}

TriMesh fromManifold(const manifold::Manifold& m) {
  if (m.Status() != manifold::Manifold::Error::NoError) throw FeatureError("L'opération sur le maillage a échoué");
  const manifold::MeshGL64 gl = m.GetMeshGL64();
  TriMesh out;
  out.nodes.reserve(gl.NumVert());
  for (size_t i = 0; i < gl.NumVert(); i++)
    out.nodes.emplace_back(gl.vertProperties[i * gl.numProp], gl.vertProperties[i * gl.numProp + 1], gl.vertProperties[i * gl.numProp + 2]);
  out.tris.reserve(gl.NumTri());
  for (size_t t = 0; t < gl.NumTri(); t++)
    out.tris.push_back({int32_t(gl.triVerts[t * 3]), int32_t(gl.triVerts[t * 3 + 1]), int32_t(gl.triVerts[t * 3 + 2])});
  return out;
}

}  // namespace cad
