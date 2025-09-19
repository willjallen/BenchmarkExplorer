cmake_minimum_required(VERSION 3.20)
project(BenchHub LANGUAGES CXX)

# Default standard; feel free to bump.
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

# Include our helper utilities
list(APPEND CMAKE_MODULE_PATH "${CMAKE_SOURCE_DIR}/cmake")
include(BenchUtils)

# Add benchmarks (auto-adds any subdir with a CMakeLists.txt)
add_subdirectory(benchmarks EXCLUDE_FROM_ALL)
