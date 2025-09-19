include(FetchContent)

# Try system package first (friendly to package managers / vcpkg / conan)
find_package(benchmark QUIET)

if (NOT benchmark_FOUND)
  # Fallback: FetchContent Google Benchmark
  message(STATUS "Google Benchmark not found; fetching via FetchContent...")
  set(BENCHMARK_ENABLE_TESTING OFF CACHE BOOL "Disable Google Benchmark self-tests" FORCE)
  set(BENCHMARK_ENABLE_GTEST_TESTS OFF CACHE BOOL "Disable Google Benchmark gtest tests" FORCE)
  FetchContent_Declare(
    googlebenchmark
    GIT_REPOSITORY https://github.com/google/benchmark.git
    GIT_TAG v1.8.4
  )
  FetchContent_MakeAvailable(googlebenchmark)
endif()

if (TARGET benchmark AND NOT TARGET benchmark::benchmark)
  add_library(benchmark::benchmark ALIAS benchmark)
endif()

if (NOT TARGET benchmark::benchmark)
  message(FATAL_ERROR "benchmark::benchmark target not available; ensure Google Benchmark is installed")
endif()

# Helper to define a benchmark with sane defaults.
function(define_benchmark)
  set(oneValueArgs NAME)
  set(multiValueArgs SOURCES)
  cmake_parse_arguments(DB "" "${oneValueArgs}" "${multiValueArgs}" ${ARGN})

  if(NOT DB_NAME)
    message(FATAL_ERROR "define_benchmark: NAME is required")
  endif()
  if(NOT DB_SOURCES)
    message(FATAL_ERROR "define_benchmark: SOURCES is required")
  endif()

  add_executable(${DB_NAME} ${DB_SOURCES})
  target_link_libraries(${DB_NAME} PRIVATE benchmark::benchmark)

  if (MSVC)
    target_compile_options(${DB_NAME} PRIVATE /O2 /DNOMINMAX)
  else()
    target_compile_options(${DB_NAME} PRIVATE -O3 -march=native)
    # pthread required by GBM on many platforms
    find_package(Threads REQUIRED)
    target_link_libraries(${DB_NAME} PRIVATE Threads::Threads)
  endif()

  # Put all executables into a unified bin directory
  set_target_properties(${DB_NAME} PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}/bin"
  )
endfunction()
