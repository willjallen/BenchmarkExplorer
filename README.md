# BenchHub: C++ Google Benchmark + Web UI

A disciplined way to collect, run, and visualize your C++ Google Benchmark suites with minimal friction.

## What you get

- **Conventions over chaos:** A small CMake utility (`cmake/BenchUtils.cmake`) so each benchmark is defined in one line:  
  `define_benchmark(NAME cache_thrash SOURCES cache_thrash.cpp)`
- **Unified build output:** All executables go to `build/bin/` (configurable in `benchconfig.yaml`).
- **Web UI + API:** Discover, build, run, and visualize results in the browser. Charts powered by Chart.js.
- **UI grouping & controls:** Configure `benchmark_groups` to collect suites. The UI ships with bar/line toggles, log + horizontal switches, metric pickers, and filter chips so you can slice runs by group, scenario, environment, or run options.

## Quick start

### 0) Prereqs

- CMake ≥ 3.20
- A compiler (Clang, GCC, or MSVC)
- (Optional) Ninja
- Python ≥ 3.10

### 1) Create a virtual environment and install the web server deps

```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r webserver/requirements.txt
```

### 2) Configure your build preferences

Edit `benchconfig.yaml` to taste:

```yaml
build_dir: build
binary_dir: build/bin
cmake_generator: "Unix Makefiles"  # or "Ninja" / "NMake Makefiles"
cmake_build_type: Release
additional_cmake_args: []       # e.g. ["-DCMAKE_CXX_COMPILER=clang++"]
default_run_options:
  time_unit: ns
  repetitions: 1
  iterations: null
  min_time: null
  threads: null

benchmark_groups:
  spatial_acceleration_structures:
    title: Spatial Acceleration Structures
    members:
      - raycast_bench       # map benchmark binary names into suites
```

### 3) Add your benchmarks

Create subdirectories under `benchmarks/`. Each has its own `CMakeLists.txt`. Example:

```
benchmarks/
└─ sort_speed/
   ├─ CMakeLists.txt
   └─ sort_speed.cpp
```

**CMakeLists.txt** (example):

```cmake
# benchmarks/sort_speed/CMakeLists.txt
define_benchmark(
  NAME sort_speed
  SOURCES sort_speed.cpp
)
```

**sort_speed.cpp** (example):

```cpp
#include <benchmark/benchmark.h>
#include <algorithm>
#include <random>
#include <vector>

static void BM_SortVector(benchmark::State& state) {
    std::vector<int> data(state.range(0));
    std::mt19937 rng(123);
    for (auto _ : state) {
        std::generate(data.begin(), data.end(), [&]{ return static_cast<int>(rng()); });
        std::sort(data.begin(), data.end());
        benchmark::DoNotOptimize(data.data());
        benchmark::ClobberMemory();
    }
}
BENCHMARK(BM_SortVector)->Range(1<<10, 1<<20);

BENCHMARK_MAIN();
```

### 4) Build from the CLI (optional; the UI can also build)

```bash
cmake -S . -B build -DCMAKE_BUILD_TYPE=Release
cmake --build build --parallel
```

Executables appear in `build/bin/`.

### 5) Run the web server

```bash
python -m webserver --reload
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/) (or the URL that prints). Use `--host` / `--port` flags or `BENCHHUB_HOST` / `BENCHHUB_PORT` env vars to adjust.

* The UI will discover executables in `build/bin/`.
* You can press **Build All** from the UI to configure & build via CMake.
* Select benchmarks, tweak options (filters, repetitions, threads, etc.), and **Run**.
* Benchmarks appear inside collapsible suites based on `benchmark_groups`.
* Charts can switch between bar/line, log or horizontal axes, and any reported metric (real time, CPU time, counters). Use the filter chips to zero in on a bench family, scenario, group, run option, or hardware context.
* Results are saved to `webserver/results/` and listed under **History**.

## Notes

* Google Benchmark is consumed either from your system or via FetchContent fallback (see `cmake/BenchUtils.cmake`).
* Executable discovery is filesystem-based and verified via `--benchmark_list_tests`.
* On Windows, `.exe` suffix is handled automatically.
* Output graphs prefer aggregate `mean` if provided; otherwise raw measurements.

## License

Do whatever you want. Attribution appreciated.
