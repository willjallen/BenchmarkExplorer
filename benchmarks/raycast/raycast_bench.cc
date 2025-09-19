#include <benchmark/benchmark.h>

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <functional>
#include <limits>
#include <numeric>
#include <random>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

struct Vector3 {
    float x;
    float y;
    float z;
};

static inline Vector3 make_vector3(float x, float y, float z) { return Vector3{x, y, z}; }

static inline float length_of_vector3(const Vector3 &v) {
    return std::sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
}

static inline Vector3 normalized_vector3(const Vector3 &v) {
    float len = length_of_vector3(v);
    if (len == 0.0f) return Vector3{0.0f, 0.0f, 0.0f};
    float inv = 1.0f / len;
    return Vector3{v.x * inv, v.y * inv, v.z * inv};
}

static inline Vector3 add_vector3(const Vector3 &a, const Vector3 &b) {
    return Vector3{a.x + b.x, a.y + b.y, a.z + b.z};
}

static inline Vector3 scale_vector3(const Vector3 &a, float s) {
    return Vector3{a.x * s, a.y * s, a.z * s};
}

struct RayQuery {
    Vector3 start;
    Vector3 direction;
};

struct ScenarioConfig {
    std::string scenario_name;
    int grid_x;
    int grid_y;
    int grid_z;
    int number_of_rays;
    float occupancy_probability;
    int coarse_tile_size;
    int direction_azimuth_bins;
    int direction_elevation_bins;
    bool starts_are_clustered;
    float start_cluster_stddev_voxels;
    float direction_jitter_stddev;
};

static constexpr uint64_t kGlobalSeed = 0xDEADBEEFCAFEBABEull;
static constexpr float kPi = 3.14159265358979323846f;

static inline size_t linear_index_3d(int x, int y, int z, int dim_x, int dim_y, int /*dim_z*/) {
    return static_cast<size_t>(x)
        + static_cast<size_t>(dim_x) * (static_cast<size_t>(y)
        + static_cast<size_t>(dim_y) * static_cast<size_t>(z));
}

static inline bool is_inside_grid(int x, int y, int z, int dim_x, int dim_y, int dim_z) {
    return (x >= 0 && x < dim_x && y >= 0 && y < dim_y && z >= 0 && z < dim_z);
}

struct DDAResult {
    bool did_hit;
    int number_of_voxels_visited;
};

struct VoxelGrid {
    int dim_x;
    int dim_y;
    int dim_z;
    std::vector<uint8_t> voxels;
};

static VoxelGrid make_random_grid(int dim_x, int dim_y, int dim_z, float occupancy_probability, std::mt19937 &rng) {
    VoxelGrid grid{dim_x, dim_y, dim_z, {}};
    grid.voxels.resize(static_cast<size_t>(dim_x) * dim_y * dim_z);

    std::bernoulli_distribution occupied(static_cast<double>(occupancy_probability));
    for (int z = 0; z < dim_z; ++z) {
        for (int y = 0; y < dim_y; ++y) {
            for (int x = 0; x < dim_x; ++x) {
                bool is_solid = occupied(rng);
                grid.voxels[linear_index_3d(x, y, z, dim_x, dim_y, dim_z)] = static_cast<uint8_t>(is_solid);
            }
        }
    }

    return grid;
}

static Vector3 random_point_in_grid(int dim_x, int dim_y, int dim_z, std::mt19937 &rng) {
    std::uniform_real_distribution<float> dist_x(0.0f, static_cast<float>(dim_x));
    std::uniform_real_distribution<float> dist_y(0.0f, static_cast<float>(dim_y));
    std::uniform_real_distribution<float> dist_z(0.0f, static_cast<float>(dim_z));
    return make_vector3(dist_x(rng), dist_y(rng), dist_z(rng));
}

static Vector3 random_unit_vector(std::mt19937 &rng) {
    std::uniform_real_distribution<float> dist(-1.0f, 1.0f);
    Vector3 v{dist(rng), dist(rng), dist(rng)};
    return normalized_vector3(v);
}

static std::vector<RayQuery> make_rays_uniform(const ScenarioConfig &cfg, std::mt19937 &rng) {
    std::vector<RayQuery> rays;
    rays.reserve(static_cast<size_t>(cfg.number_of_rays));

    for (int i = 0; i < cfg.number_of_rays; ++i) {
        RayQuery rq{
            random_point_in_grid(cfg.grid_x, cfg.grid_y, cfg.grid_z, rng),
            random_unit_vector(rng)
        };
        rays.push_back(rq);
    }
    return rays;
}

struct TraceBaseline {
    uint64_t number_of_hits = 0;
    uint64_t number_of_misses = 0;
    double average_voxels_per_ray = 0.0;
};

static DDAResult traverse_grid_dda(const VoxelGrid &grid, int grid_x, int grid_y, int grid_z,
                                   const RayQuery &rq, int maximum_steps) {
    const Vector3 origin = rq.start;
    const Vector3 direction = rq.direction;

    float t_max_x, t_max_y, t_max_z;
    float t_delta_x, t_delta_y, t_delta_z;

    int step_x, step_y, step_z;
    int voxel_x = static_cast<int>(std::floor(origin.x));
    int voxel_y = static_cast<int>(std::floor(origin.y));
    int voxel_z = static_cast<int>(std::floor(origin.z));

    auto compute_t_values = [](float origin_coord, float direction_coord, int *voxel, int dim,
                               float *t_max, float *t_delta, int *step) {
        if (direction_coord > 0.0f) {
            *step = 1;
            *t_max = ((static_cast<float>(*voxel + 1) - origin_coord) / direction_coord);
            *t_delta = (1.0f / direction_coord);
        } else if (direction_coord < 0.0f) {
            *step = -1;
            *t_max = ((static_cast<float>(*voxel) - origin_coord) / direction_coord);
            *t_delta = (-1.0f / direction_coord);
        } else {
            *step = 0;
            *t_max = std::numeric_limits<float>::infinity();
            *t_delta = std::numeric_limits<float>::infinity();
        }
    };

    compute_t_values(origin.x, direction.x, &voxel_x, grid_x, &t_max_x, &t_delta_x, &step_x);
    compute_t_values(origin.y, direction.y, &voxel_y, grid_y, &t_max_y, &t_delta_y, &step_y);
    compute_t_values(origin.z, direction.z, &voxel_z, grid_z, &t_max_z, &t_delta_z, &step_z);

    for (int step = 0; step < maximum_steps; ++step) {
        if (!is_inside_grid(voxel_x, voxel_y, voxel_z, grid_x, grid_y, grid_z)) {
            return DDAResult{false, step};
        }

        if (grid.voxels[linear_index_3d(voxel_x, voxel_y, voxel_z, grid_x, grid_y, grid_z)]) {
            return DDAResult{true, step + 1};
        }

        if (t_max_x < t_max_y) {
            if (t_max_x < t_max_z) {
                voxel_x += step_x;
                t_max_x += t_delta_x;
            } else {
                voxel_z += step_z;
                t_max_z += t_delta_z;
            }
        } else {
            if (t_max_y < t_max_z) {
                voxel_y += step_y;
                t_max_y += t_delta_y;
            } else {
                voxel_z += step_z;
                t_max_z += t_delta_z;
            }
        }
    }

    return DDAResult{false, maximum_steps};
}

static TraceBaseline warm_up_traversal(const VoxelGrid &grid, const std::vector<RayQuery> &rays) {
    TraceBaseline baseline{};
    baseline.number_of_hits = 0;
    baseline.number_of_misses = 0;
    baseline.average_voxels_per_ray = 0.0;

    uint64_t total_voxels = 0;
    for (const RayQuery &rq : rays) {
        DDAResult result = traverse_grid_dda(grid, grid.dim_x, grid.dim_y, grid.dim_z, rq, 4096);
        total_voxels += static_cast<uint64_t>(result.number_of_voxels_visited);
        if (result.did_hit) {
            ++baseline.number_of_hits;
        } else {
            ++baseline.number_of_misses;
        }
    }

    if (!rays.empty()) {
        baseline.average_voxels_per_ray = static_cast<double>(total_voxels) / static_cast<double>(rays.size());
    }

    return baseline;
}

static std::vector<uint32_t> make_sorted_indices(const std::vector<RayQuery> &rays,
                                                 const ScenarioConfig &cfg) {
    std::vector<std::pair<uint64_t, uint32_t>> key_and_index;
    key_and_index.reserve(rays.size());

    auto quantize_direction = [&](const Vector3 &dir) {
        float azimuth = std::atan2(dir.y, dir.x);
        float elevation = std::asin(std::clamp(dir.z, -1.0f, 1.0f));

        float azimuth_norm = (azimuth + kPi) / (2.0f * kPi);
        float elevation_norm = (elevation + kPi / 2.0f) / kPi;

        int azimuth_bin = std::clamp(static_cast<int>(azimuth_norm * cfg.direction_azimuth_bins), 0, cfg.direction_azimuth_bins - 1);
        int elevation_bin = std::clamp(static_cast<int>(elevation_norm * cfg.direction_elevation_bins), 0, cfg.direction_elevation_bins - 1);

        return std::make_pair(azimuth_bin, elevation_bin);
    };

    auto coarse_tile = [&](const Vector3 &start) {
        int x = static_cast<int>(start.x) / cfg.coarse_tile_size;
        int y = static_cast<int>(start.y) / cfg.coarse_tile_size;
        int z = static_cast<int>(start.z) / cfg.coarse_tile_size;
        x = std::clamp(x, 0, (cfg.grid_x / cfg.coarse_tile_size));
        y = std::clamp(y, 0, (cfg.grid_y / cfg.coarse_tile_size));
        z = std::clamp(z, 0, (cfg.grid_z / cfg.coarse_tile_size));
        return std::make_tuple(x, y, z);
    };

    for (uint32_t i = 0; i < static_cast<uint32_t>(rays.size()); ++i) {
        const Vector3 &start = rays[i].start;
        const Vector3 &dir = rays[i].direction;

        auto tile = coarse_tile(start);
        auto dir_bins = quantize_direction(dir);

        uint64_t key = 0;
        key |= (static_cast<uint64_t>(std::get<0>(tile)) & 0x3FFull) << 0;
        key |= (static_cast<uint64_t>(std::get<1>(tile)) & 0x3FFull) << 10;
        key |= (static_cast<uint64_t>(std::get<2>(tile)) & 0x3FFull) << 20;
        key |= (static_cast<uint64_t>(dir_bins.first) & 0x3FFull) << 30;
        key |= (static_cast<uint64_t>(dir_bins.second) & 0x3FFull) << 40;

        key_and_index.emplace_back(key, i);
    }

    std::stable_sort(key_and_index.begin(), key_and_index.end(),
                     [](const auto &a, const auto &b) { return a.first < b.first; });

    std::vector<uint32_t> sorted_indices;
    sorted_indices.reserve(rays.size());
    for (const auto &kv : key_and_index) {
        sorted_indices.push_back(kv.second);
    }
    return sorted_indices;
}

static std::vector<RayQuery> generate_rays_for_scenario(const ScenarioConfig &cfg) {
    std::mt19937 rng(static_cast<uint32_t>(kGlobalSeed));
    return make_rays_uniform(cfg, rng);
}

static VoxelGrid generate_grid_for_scenario(const ScenarioConfig &cfg) {
    std::mt19937 rng(static_cast<uint32_t>(kGlobalSeed ^ 0x12345678u));
    return make_random_grid(cfg.grid_x, cfg.grid_y, cfg.grid_z, cfg.occupancy_probability, rng);
}

static void Benchmark_UnsortedTraversal(benchmark::State &state, const ScenarioConfig &cfg) {
    std::vector<RayQuery> rays = generate_rays_for_scenario(cfg);
    VoxelGrid grid = generate_grid_for_scenario(cfg);

    TraceBaseline baseline = warm_up_traversal(grid, rays);
    benchmark::DoNotOptimize(baseline.average_voxels_per_ray);

    for (auto _ : state) {
        uint64_t prevention_sink = 0;
        uint64_t local_hits = 0, local_misses = 0, local_voxels = 0;

        for (const RayQuery &rq : rays) {
            DDAResult result = traverse_grid_dda(grid, cfg.grid_x, cfg.grid_y, cfg.grid_z, rq, 4096);
            local_voxels += static_cast<uint64_t>(result.number_of_voxels_visited);
            if (result.did_hit) ++local_hits; else ++local_misses;
            prevention_sink += static_cast<uint64_t>(result.number_of_voxels_visited) + (result.did_hit ? 1ull : 0ull);
        }
        benchmark::DoNotOptimize(prevention_sink);
        benchmark::ClobberMemory();
    }

    state.counters["RaysPerSecond"] = benchmark::Counter(static_cast<double>(cfg.number_of_rays),
                                                         benchmark::Counter::kIsIterationInvariantRate);
    state.counters["RaysPerIteration"] = static_cast<double>(cfg.number_of_rays);
    state.counters["Hits"] = static_cast<double>(baseline.number_of_hits);
    state.counters["Misses"] = static_cast<double>(baseline.number_of_misses);
    state.counters["AvgVoxelsPerRay"] = baseline.average_voxels_per_ray;
}

static void Benchmark_SortedTraversalOnly(benchmark::State &state, const ScenarioConfig &cfg) {
    std::vector<RayQuery> rays = generate_rays_for_scenario(cfg);
    VoxelGrid grid = generate_grid_for_scenario(cfg);
    std::vector<uint32_t> sorted_indices = make_sorted_indices(rays, cfg);

    TraceBaseline baseline = warm_up_traversal(grid, rays);
    benchmark::DoNotOptimize(baseline.average_voxels_per_ray);

    for (auto _ : state) {
        uint64_t prevention_sink = 0;
        uint64_t local_hits = 0, local_misses = 0, local_voxels = 0;

        for (uint32_t idx : sorted_indices) {
            const RayQuery &rq = rays[idx];
            DDAResult result = traverse_grid_dda(grid, cfg.grid_x, cfg.grid_y, cfg.grid_z, rq, 4096);
            local_voxels += static_cast<uint64_t>(result.number_of_voxels_visited);
            if (result.did_hit) ++local_hits; else ++local_misses;
            prevention_sink += static_cast<uint64_t>(result.number_of_voxels_visited) + (result.did_hit ? 1ull : 0ull);
        }
        benchmark::DoNotOptimize(prevention_sink);
        benchmark::ClobberMemory();
    }

    state.counters["RaysPerSecond"] = benchmark::Counter(static_cast<double>(cfg.number_of_rays),
                                                         benchmark::Counter::kIsIterationInvariantRate);
    state.counters["RaysPerIteration"] = static_cast<double>(cfg.number_of_rays);
    state.counters["Hits"] = static_cast<double>(baseline.number_of_hits);
    state.counters["Misses"] = static_cast<double>(baseline.number_of_misses);
    state.counters["AvgVoxelsPerRay"] = baseline.average_voxels_per_ray;
}

static void Benchmark_SortedIncludingSort(benchmark::State &state, const ScenarioConfig &cfg) {
    std::vector<RayQuery> rays = generate_rays_for_scenario(cfg);
    VoxelGrid grid = generate_grid_for_scenario(cfg);

    TraceBaseline baseline = warm_up_traversal(grid, rays);
    benchmark::DoNotOptimize(baseline.average_voxels_per_ray);

    std::vector<std::pair<uint64_t, uint32_t>> key_and_index(rays.size());
    std::vector<uint32_t> sorted_indices(rays.size());

    auto compute_ray_sort_key = [&](const RayQuery &rq, const ScenarioConfig &cfg) {
        int tile_x = std::clamp(static_cast<int>(rq.start.x) / cfg.coarse_tile_size, 0, (cfg.grid_x / cfg.coarse_tile_size));
        int tile_y = std::clamp(static_cast<int>(rq.start.y) / cfg.coarse_tile_size, 0, (cfg.grid_y / cfg.coarse_tile_size));
        int tile_z = std::clamp(static_cast<int>(rq.start.z) / cfg.coarse_tile_size, 0, (cfg.grid_z / cfg.coarse_tile_size));

        float azimuth = std::atan2(rq.direction.y, rq.direction.x);
        float elevation = std::asin(std::clamp(rq.direction.z, -1.0f, 1.0f));

        float azimuth_norm = (azimuth + kPi) / (2.0f * kPi);
        float elevation_norm = (elevation + kPi / 2.0f) / kPi;

        int azimuth_bin = std::clamp(static_cast<int>(azimuth_norm * cfg.direction_azimuth_bins), 0, cfg.direction_azimuth_bins - 1);
        int elevation_bin = std::clamp(static_cast<int>(elevation_norm * cfg.direction_elevation_bins), 0, cfg.direction_elevation_bins - 1);

        uint64_t key = 0;
        key |= (static_cast<uint64_t>(tile_x) & 0x3FFull) << 0;
        key |= (static_cast<uint64_t>(tile_y) & 0x3FFull) << 10;
        key |= (static_cast<uint64_t>(tile_z) & 0x3FFull) << 20;
        key |= (static_cast<uint64_t>(azimuth_bin) & 0x3FFull) << 30;
        key |= (static_cast<uint64_t>(elevation_bin) & 0x3FFull) << 40;
        return key;
    };

    auto thrash_caches = []() {
        constexpr size_t kThrashSize = 16 * 1024 * 1024;
        static std::vector<uint8_t> thrash(kThrashSize, 1);
        for (size_t i = 0; i < thrash.size(); i += 64) {
            thrash[i] += 1;
        }
    };

    for (auto _ : state) {
        state.PauseTiming();
        thrash_caches();
        state.ResumeTiming();

        key_and_index.clear();
        for (uint32_t i = 0; i < static_cast<uint32_t>(rays.size()); ++i) {
            key_and_index.emplace_back(compute_ray_sort_key(rays[i], cfg), i);
        }
        std::stable_sort(key_and_index.begin(), key_and_index.end(),
                         [](const auto &a, const auto &b){ return a.first < b.first; });

        sorted_indices.clear();
        for (const auto &kv : key_and_index) sorted_indices.push_back(kv.second);

        uint64_t prevention_sink = 0;
        uint64_t local_hits = 0, local_misses = 0, local_voxels = 0;

        for (uint32_t idx : sorted_indices) {
            const RayQuery &rq = rays[idx];
            DDAResult result = traverse_grid_dda(grid, cfg.grid_x, cfg.grid_y, cfg.grid_z, rq, 4096);
            local_voxels += static_cast<uint64_t>(result.number_of_voxels_visited);
            if (result.did_hit) ++local_hits; else ++local_misses;
            prevention_sink += static_cast<uint64_t>(result.number_of_voxels_visited) + (result.did_hit ? 1ull : 0ull);
        }
        benchmark::DoNotOptimize(prevention_sink);
        benchmark::ClobberMemory();
    }

    state.counters["RaysPerSecond"] = benchmark::Counter(static_cast<double>(cfg.number_of_rays),
                                                         benchmark::Counter::kIsIterationInvariantRate);
    state.counters["RaysPerIteration"] = static_cast<double>(cfg.number_of_rays);
    state.counters["Hits"] = static_cast<double>(baseline.number_of_hits);
    state.counters["Misses"] = static_cast<double>(baseline.number_of_misses);
    state.counters["AvgVoxelsPerRay"] = baseline.average_voxels_per_ray;
}

static void RegisterBenchmarks(const std::vector<ScenarioConfig> &scenarios) {
    for (const ScenarioConfig &cfg : scenarios) {
        benchmark::RegisterBenchmark(
            ("UnsortedTraversal/" + cfg.scenario_name).c_str(),
            [cfg](benchmark::State &state){ Benchmark_UnsortedTraversal(state, cfg); })
            ->Unit(benchmark::kMillisecond);

        benchmark::RegisterBenchmark(
            ("SortedTraversalOnly/" + cfg.scenario_name).c_str(),
            [cfg](benchmark::State &state){ Benchmark_SortedTraversalOnly(state, cfg); })
            ->Unit(benchmark::kMillisecond);

        benchmark::RegisterBenchmark(
            ("SortedIncludingSort/" + cfg.scenario_name).c_str(),
            [cfg](benchmark::State &state){ Benchmark_SortedIncludingSort(state, cfg); })
            ->Unit(benchmark::kMillisecond);
    }
}

int main(int argc, char** argv) {
    std::vector<ScenarioConfig> scenarios = {
        ScenarioConfig{"UniformRandom_5pctOcc", 128, 128, 128, 15000, 0.05f, 8, 32, 16, false, 2.0f, 0.1f},
        ScenarioConfig{"Clustered_Collimated_5pctOcc", 128, 128, 128, 15000, 0.05f, 8, 32, 16, true, 3.0f, 0.15f},
        ScenarioConfig{"UniformRandom_1pctOcc", 128, 128, 128, 12000, 0.01f, 8, 32, 16, false, 2.0f, 0.1f},
        ScenarioConfig{"UniformRandom_20pctOcc", 128, 128, 128, 15000, 0.20f, 8, 32, 16, false, 2.0f, 0.1f}
    };

    benchmark::Initialize(&argc, argv);
    RegisterBenchmarks(scenarios);
    benchmark::RunSpecifiedBenchmarks();
    return 0;
}
