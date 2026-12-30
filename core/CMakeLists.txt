# cad-core: parametric C++20 engine on OCCT (pruned, static).
#   WASM   : tools/build-kernel.sh wasm    (Emscripten → packages/kernel-wasm/dist/kernel.{js,wasm})
#   Native : tools/build-kernel.sh native  (MSVC on Windows, gcc on Linux)
cmake_minimum_required(VERSION 3.24)
project(cad-core LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

get_filename_component(CAD_ROOT "${CMAKE_CURRENT_LIST_DIR}/.." ABSOLUTE)
set(OCCT_PREFIX "" CACHE PATH "Installation prefix of the pruned OCCT (tools/build-occt.sh)")
set(CAD_THIRD_PARTY "${CAD_ROOT}/third_party" CACHE PATH "Third-party sources (json, Catch2)")
option(CAD_BUILD_TESTS "Catch2 tests" ON)
option(CAD_PTHREADS "WASM multithread (pthreads)" OFF)

find_package(occt-cad CONFIG REQUIRED PATHS "${OCCT_PREFIX}/lib/cmake/occt-cad" NO_DEFAULT_PATH NO_CMAKE_FIND_ROOT_PATH)

if(EMSCRIPTEN)
  set(CAD_WASM_FLAGS -fwasm-exceptions -msimd128)
  if(CAD_PTHREADS)
    list(APPEND CAD_WASM_FLAGS -pthread)
  endif()
  add_compile_options(${CAD_WASM_FLAGS})
  add_link_options(${CAD_WASM_FLAGS})
elseif(MSVC)
  add_compile_options(/EHa /bigobj /utf-8 /permissive-)
  add_compile_definitions(_CRT_SECURE_NO_WARNINGS NOMINMAX)
elseif(MINGW)
  # Cross build (tools/build-kernel.sh win64): M_PI in strict C++ mode, no min/max macros from windows.h.
  add_compile_definitions(_USE_MATH_DEFINES NOMINMAX)
endif()

add_library(cadcore STATIC
  analysis/fit.cpp
  analysis/mass.cpp
  analysis/meshregions.cpp
  analysis/projection.cpp
  analysis/recognize.cpp
  analysis/sections.cpp
  analysis/surface.cpp
  part/advanced.cpp
  part/bodies.cpp
  part/draft.cpp
  part/pull.cpp
  part/rib.cpp
  document/engine.cpp
  document/query.cpp
  io/export.cpp
  io/pmi.cpp
  mesh/mesh.cpp
  naming/naming.cpp
  part/directedit.cpp
  part/dressup.cpp
  part/fill.cpp
  part/frame.cpp
  part/import.cpp
  part/loft.cpp
  part/meshbody.cpp
  part/meshedit.cpp
  part/meshsolid.cpp
  part/meshtexture.cpp
  mesh/manifold.cpp
  part/pattern.cpp
  part/primitives.cpp
  part/recipe.cpp
  part/refs.cpp
  part/registry.cpp
  part/sheetmetal.cpp
  part/sketch.cpp
  part/solidify.cpp
  part/surface.cpp
  part/surfedit.cpp
  part/thread.cpp
  part/helix.cpp
  part/wrap.cpp
  part/sweep.cpp)
target_include_directories(cadcore PUBLIC "${CMAKE_CURRENT_LIST_DIR}" "${CAD_THIRD_PARTY}/nlohmann_json/include")

# Manifold (mesh booleans, tools/env.sh fetch_manifold): static, without its tests, 2D and bindings, sequential.
set(BUILD_SHARED_LIBS OFF CACHE BOOL "" FORCE)
foreach(opt MANIFOLD_TEST MANIFOLD_CROSS_SECTION MANIFOLD_PAR MANIFOLD_CBIND MANIFOLD_JSBIND MANIFOLD_PYBIND)
  set(${opt} OFF CACHE BOOL "" FORCE)
endforeach()
add_subdirectory("${CAD_THIRD_PARTY}/manifold" manifold EXCLUDE_FROM_ALL)
target_link_libraries(cadcore PUBLIC manifold)
if(MSVC OR EMSCRIPTEN OR APPLE)
  foreach(tk IN LISTS OCCT_CAD_TOOLKITS)
    target_link_libraries(cadcore PUBLIC OCCT::${tk})
  endforeach()
else()
  # GNU ld resolves static libraries in command-line order, yet the OCCT toolkits
  # reference each other in both directions: a single group, scanned until everything is resolved.
  list(TRANSFORM OCCT_CAD_TOOLKITS PREPEND OCCT:: OUTPUT_VARIABLE occt_targets)
  string(REPLACE ";" "," occt_group "${occt_targets}")
  target_link_libraries(cadcore PUBLIC "$<LINK_GROUP:RESCAN,${occt_group}>")
endif()
if(WIN32)
  # System libraries used by TKernel (OSD), MSVC or MinGW.
  target_link_libraries(cadcore PUBLIC advapi32 user32 gdi32 ws2_32 psapi)
endif()
if(NOT EMSCRIPTEN AND NOT MSVC)
  find_package(Threads REQUIRED)
  target_link_libraries(cadcore PUBLIC Threads::Threads ${CMAKE_DL_LIBS})
endif()

if(CAD_BUILD_TESTS)
  add_library(catch2 STATIC "${CAD_THIRD_PARTY}/catch2/catch_amalgamated.cpp")
  target_include_directories(catch2 PUBLIC "${CAD_THIRD_PARTY}/catch2")
  add_executable(cadcore_tests tests/test_engine.cpp tests/test_naming.cpp tests/test_bodies.cpp tests/test_surface.cpp tests/test_solidify.cpp tests/test_spline.cpp tests/test_loft.cpp tests/test_fill.cpp tests/test_surfedit.cpp tests/test_analysis.cpp tests/test_draft.cpp tests/test_pull.cpp tests/test_rib.cpp tests/test_dressup_modes.cpp tests/test_table_pattern.cpp tests/test_pattern.cpp tests/test_mesh.cpp tests/test_meshedit.cpp tests/test_meshsolid.cpp tests/test_meshtexture.cpp tests/test_reverse.cpp tests/test_recognize.cpp tests/test_sections.cpp tests/test_exchange.cpp tests/test_pmi.cpp tests/fixtures.cpp)
  # Part modeling, lot B (threads, wrap, direct editing).
  target_sources(cadcore_tests PRIVATE tests/test_thread.cpp tests/test_helix.cpp tests/test_wrap.cpp tests/test_directedit.cpp)
  # Advanced sheet metal (hems, jogs, louvres, corner reliefs, sheet from a solid).
  target_sources(cadcore_tests PRIVATE tests/test_sheetmetal.cpp)
  target_link_libraries(cadcore_tests PRIVATE cadcore catch2)
  if(EMSCRIPTEN)
    # Node executable: `node cadcore_tests.js`.
    target_link_options(cadcore_tests PRIVATE -sALLOW_MEMORY_GROWTH=1 -sSTACK_SIZE=4MB -sNODERAWFS=1 -sEXIT_RUNTIME=1)
  endif()
endif()

if(EMSCRIPTEN)
  add_subdirectory("${CAD_ROOT}/bindings/wasm" bindings)
else()
  add_subdirectory("${CAD_ROOT}/bindings/native" bindings)
endif()
