from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import copy
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import yaml

from .storage import Storage, RunMetadata


DEFAULT_CONFIG = {
    "build_dir": "build",
    "binary_dir": "build/bin",
    "cmake_generator": "Ninja",
    "cmake_build_type": "Release",
    "additional_cmake_args": [],
    "default_run_options": {
        "time_unit": "ns",
        "repetitions": 1,
        "iterations": None,
        "min_time": None,
        "threads": None,
    },
    "benchmark_groups": {},
}


@dataclass
class BenchmarkGroup:
    key: str
    title: str
    members: List[str]


@dataclass
class RepositoryConfig:
    root_dir: Path
    build_dir: Path
    binary_dir: Path
    cmake_generator: str
    cmake_build_type: str
    additional_cmake_args: List[str]
    default_run_options: Dict[str, Any]
    benchmark_groups: List[BenchmarkGroup]

    @staticmethod
    def load_from_root(root_dir: Path) -> "RepositoryConfig":
        config_path = root_dir / "benchconfig.yaml"
        if config_path.exists():
            with config_path.open("r", encoding="utf-8") as fp:
                raw = yaml.safe_load(fp) or {}
        else:
            raw = {}

        merged: Dict[str, Any] = copy.deepcopy(DEFAULT_CONFIG)
        for k, v in raw.items():
            if v is None:
                continue
            merged[k] = v

        build_dir = root_dir / merged["build_dir"]
        binary_dir = root_dir / merged["binary_dir"]

        raw_groups = merged.get("benchmark_groups", {}) or {}
        groups: List[BenchmarkGroup] = []
        if isinstance(raw_groups, dict):
            for key, value in raw_groups.items():
                if isinstance(value, dict):
                    members = value.get("members") or []
                    title = value.get("title") or key.replace("_", " ").title()
                elif isinstance(value, list):
                    members = value
                    title = key.replace("_", " ").title()
                else:
                    continue

                normalized_members = [str(m).strip() for m in members if str(m).strip()]
                if not normalized_members:
                    continue

                groups.append(BenchmarkGroup(key=str(key), title=str(title), members=normalized_members))

        return RepositoryConfig(
            root_dir=root_dir,
            build_dir=build_dir,
            binary_dir=binary_dir,
            cmake_generator=merged["cmake_generator"],
            cmake_build_type=merged["cmake_build_type"],
            additional_cmake_args=list(merged.get("additional_cmake_args", [])),
            default_run_options=dict(merged.get("default_run_options", {})),
            benchmark_groups=groups,
        )


def is_executable(path: Path) -> bool:
    if not path.is_file():
        return False
    if sys.platform.startswith("win"):
        return path.suffix.lower() == ".exe"
    return os.access(str(path), os.X_OK)


def run_subprocess(command: List[str], work_dir: Path, timeout_seconds: Optional[int] = None) -> Tuple[int, str, str]:
    proc = subprocess.Popen(
        command,
        cwd=str(work_dir),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    try:
        stdout, stderr = proc.communicate(timeout=timeout_seconds)
        return proc.returncode, stdout, stderr
    except subprocess.TimeoutExpired:
        proc.kill()
        stdout, stderr = proc.communicate()
        return -1, stdout, f"TIMEOUT after {timeout_seconds}s\n{stderr}"


class BenchRunner:
    def __init__(self, repo_root: Path):
        self.repo_root = repo_root.resolve()
        self.config = RepositoryConfig.load_from_root(self.repo_root)
        self.storage = Storage(self.repo_root / "webserver")

    # ---------- Build / Discovery ----------

    def cmake_configure(self) -> Tuple[bool, str]:
        self.config.build_dir.mkdir(parents=True, exist_ok=True)
        generator = self.config.cmake_generator
        build_type = self.config.cmake_build_type
        cmd = [
            "cmake",
            "-S", str(self.repo_root),
            "-B", str(self.config.build_dir),
            "-G", generator,
            f"-DCMAKE_BUILD_TYPE={build_type}",
        ] + list(self.config.additional_cmake_args)

        code, out, err = run_subprocess(cmd, self.repo_root, timeout_seconds=60 * 30)
        ok = (code == 0)
        return ok, out + ("\n" + err if err else "")

    def cmake_build(self, target: Optional[str] = None) -> Tuple[bool, str]:
        cmd = [
            "cmake", "--build", str(self.config.build_dir),
            "--parallel"
        ]
        if target:
            cmd += ["--target", target]
        code, out, err = run_subprocess(cmd, self.repo_root, timeout_seconds=60 * 60)
        ok = (code == 0)
        return ok, out + ("\n" + err if err else "")

    def build_all(self) -> Tuple[bool, str]:
        ok_cfg, msg_cfg = self.cmake_configure()
        if not ok_cfg:
            return False, f"[CONFIGURE FAILED]\n{msg_cfg}"
        ok_bld, msg_bld = self.cmake_build()
        return ok_bld, (msg_cfg + "\n\n" + msg_bld)

    def discover_binaries(self) -> List[Dict[str, Any]]:
        binaries: List[Dict[str, Any]] = []
        bin_dir = self.config.binary_dir
        if not bin_dir.exists():
            return []

        group_lookup: Dict[str, List[Dict[str, str]]] = {}
        for group in self.config.benchmark_groups:
            for member in group.members:
                group_lookup.setdefault(member, []).append({
                    "key": group.key,
                    "title": group.title,
                })

        for entry in sorted(bin_dir.iterdir()):
            if is_executable(entry):
                # Verify it's a Google Benchmark binary
                code, out, err = run_subprocess([str(entry), "--benchmark_list_tests"], bin_dir, timeout_seconds=10)
                if code == 0 and out.strip():
                    groups = group_lookup.get(entry.stem, [])
                    binaries.append({
                        "name": entry.stem,
                        "path": str(entry.resolve()),
                        "dir": str(entry.parent.resolve()),
                        "verified_google_benchmark": True,
                        "groups": groups,
                        "primary_group": groups[0] if groups else None,
                    })
        return binaries

    # ---------- Run ----------

    def _build_gbench_args(self, run_options: Dict[str, Any]) -> List[str]:
        args: List[str] = ["--benchmark_out_format=json"]  # we'll capture stdout JSON too
        # Optional knobs
        if run_options.get("filter"):
            args.append(f"--benchmark_filter={run_options['filter']}")
        time_unit = run_options.get("time_unit")
        if time_unit:
            args.append(f"--benchmark_time_unit={time_unit}")
        repetitions = run_options.get("repetitions")
        if repetitions:
            args.append(f"--benchmark_repetitions={int(repetitions)}")
        iterations = run_options.get("iterations")
        if iterations:
            args.append(f"--benchmark_iterations={int(iterations)}")
        min_time = run_options.get("min_time")
        if min_time:
            args.append(f"--benchmark_min_time={float(min_time)}")
        threads = run_options.get("threads")
        if threads:
            args.append(f"--benchmark_threads={int(threads)}")

        # Keep console tidy, and JSON dense for speed
        args.append("--benchmark_counters_tabular=true")
        args.append("--benchmark_color=false")
        return args

    def _prefer_aggregates(self, bench_entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """
        Prefer 'mean' aggregates if present; otherwise pass through raw entries.
        Google Benchmark includes aggregates as separate entries with 'aggregate_name'.
        """
        have_aggregates = any("aggregate_name" in b for b in bench_entries)
        if not have_aggregates:
            return bench_entries

        # keep only aggregates; prefer 'mean', fall back to any
        preferred: List[Dict[str, Any]] = []
        by_name: Dict[str, List[Dict[str, Any]]] = {}
        for b in bench_entries:
            base_name = b.get("name", "")
            by_name.setdefault(base_name, []).append(b)

        # Actually, aggregates carry their own names (often with '/mean' or aggregate_name field)
        # We'll just filter globally instead:
        means = [b for b in bench_entries if b.get("aggregate_name") == "mean"]
        if means:
            return means

        aggregates = [b for b in bench_entries if "aggregate_name" in b]
        return aggregates if aggregates else bench_entries

    def run_binaries(self, selected_binary_names: List[str], run_options: Dict[str, Any]) -> Dict[str, Any]:
        # Merge defaults
        effective_options = dict(self.config.default_run_options)
        effective_options.update({k: v for k, v in run_options.items() if v is not None})

        discovered = self.discover_binaries()
        name_to_meta = {b["name"]: b for b in discovered}
        missing = [n for n in selected_binary_names if n not in name_to_meta]
        if missing:
            return {"error": f"Requested binaries not found: {missing}"}

        run_id = self.storage.new_run_id()
        metadata = RunMetadata(
            run_id=run_id,
            timestamp_unix=time.time(),
            selected_binaries=selected_binary_names,
            run_options=effective_options,
        )
        self.storage.save_metadata(metadata)

        results_payload = {
            "run_id": run_id,
            "timestamp_unix": metadata.timestamp_unix,
            "selected_binaries": selected_binary_names,
            "options": effective_options,
            "metadata": asdict(metadata),
            "binaries": [],
        }

        for binary_name in selected_binary_names:
            meta = name_to_meta[binary_name]
            exec_path = Path(meta["path"])
            args = self._build_gbench_args(effective_options)

            # We'll capture JSON from stdout, but also save it per-binary
            cmd = [str(exec_path)] + args + ["--benchmark_format=json"]
            code, out, err = run_subprocess(cmd, exec_path.parent, timeout_seconds=60 * 60)

            if code != 0:
                results_payload["binaries"].append({
                    "binary": binary_name,
                    "error": f"Non-zero exit ({code}). Stderr:\n{err}",
                })
                continue

            try:
                parsed = json.loads(out)
            except json.JSONDecodeError:
                # Try to salvage by stripping non-JSON noise
                cleaned = out[out.find("{") : out.rfind("}") + 1]
                parsed = json.loads(cleaned)

            # Normalize to prefer aggregates for visualization
            if isinstance(parsed, dict) and "benchmarks" in parsed:
                parsed["benchmarks"] = self._prefer_aggregates(parsed["benchmarks"])

            # Persist raw parsed result per-binary for this run
            self.storage.save_result_json(run_id, binary_name, {
                "binary": binary_name,
                "path": str(exec_path),
                "result": parsed,
            })

            results_payload["binaries"].append({
                "binary": binary_name,
                "path": str(exec_path),
                "result": parsed,
            })

        return results_payload
