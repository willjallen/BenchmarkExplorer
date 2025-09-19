from __future__ import annotations

import json
import time
from dataclasses import dataclass, asdict
from pathlib import Path
from typing import Any, Dict, List, Optional


RESULTS_DIR_NAME = "results"
HISTORY_FILE_NAME = "history.jsonl"


@dataclass
class RunMetadata:
    run_id: str
    timestamp_unix: float
    selected_binaries: List[str]
    run_options: Dict[str, Any]
    note: Optional[str] = None


class Storage:
    def __init__(self, webserver_dir: Path):
        self.webserver_dir = webserver_dir
        self.results_dir = self.webserver_dir / RESULTS_DIR_NAME
        self.results_dir.mkdir(parents=True, exist_ok=True)
        self.history_file = self.results_dir / HISTORY_FILE_NAME
        if not self.history_file.exists():
            self.history_file.touch()

    def new_run_id(self) -> str:
        # human-readable, stable, unique enough for local use
        t = time.localtime()
        timestamp_str = time.strftime("%Y%m%d_%H%M%S", t)
        millis = int((time.time() - int(time.time())) * 1000)
        return f"{timestamp_str}_{millis:03d}"

    def save_metadata(self, meta: RunMetadata) -> None:
        with self.history_file.open("a", encoding="utf-8") as fp:
            fp.write(json.dumps(asdict(meta)) + "\n")

    def list_history(self, limit: int = 200) -> List[Dict[str, Any]]:
        lines = []
        with self.history_file.open("r", encoding="utf-8") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    lines.append(json.loads(line))
                except Exception:
                    continue
        # newest first
        lines.sort(key=lambda r: r.get("timestamp_unix", 0.0), reverse=True)
        return lines[:limit]

    def load_metadata(self, run_id: str) -> Optional[Dict[str, Any]]:
        with self.history_file.open("r", encoding="utf-8") as fp:
            for line in fp:
                line = line.strip()
                if not line:
                    continue
                try:
                    payload = json.loads(line)
                except Exception:
                    continue
                if payload.get("run_id") == run_id:
                    return payload
        return None

    def result_file_for(self, run_id: str, binary_name: str) -> Path:
        # One JSON per binary per run
        safe_binary = binary_name.replace("/", "_")
        return self.results_dir / f"{run_id}__{safe_binary}.json"

    def save_result_json(self, run_id: str, binary_name: str, data: Dict[str, Any]) -> Path:
        path = self.result_file_for(run_id, binary_name)
        with path.open("w", encoding="utf-8") as fp:
            json.dump(data, fp, ensure_ascii=False, indent=2)
        return path

    def load_run_results(self, run_id: str) -> Dict[str, Any]:
        # aggregate all result files for run_id
        aggregated: Dict[str, Any] = {"run_id": run_id, "binaries": []}
        for path in self.results_dir.glob(f"{run_id}__*.json"):
            try:
                with path.open("r", encoding="utf-8") as fp:
                    payload = json.load(fp)
                aggregated["binaries"].append(payload)
            except Exception:
                continue

        meta = self.load_metadata(run_id)
        if meta:
            aggregated.setdefault("metadata", meta)
            aggregated.setdefault("timestamp_unix", meta.get("timestamp_unix"))
            aggregated.setdefault("selected_binaries", meta.get("selected_binaries", []))
            aggregated.setdefault("options", meta.get("run_options"))
        return aggregated

    def list_runs_with_files(self) -> List[str]:
        # useful helper to debug: lists run_ids that have files present
        run_ids = set()
        for path in self.results_dir.glob(f"*__*.json"):
            prefix = path.name.split("__", 1)[0]
            run_ids.add(prefix)
        return sorted(run_ids, reverse=True)
