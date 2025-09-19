from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from .benchrunner import BenchRunner, RepositoryConfig
from .storage import Storage


REPO_ROOT = Path(__file__).resolve().parents[1]
WEB_DIR = REPO_ROOT / "webserver"
STATIC_DIR = WEB_DIR / "static"

app = FastAPI(title="BenchHub")
app.mount("/static", StaticFiles(directory=str(STATIC_DIR), html=False), name="static")

runner = BenchRunner(REPO_ROOT)
storage = runner.storage


# --------- Models ---------

class BuildResponse(BaseModel):
    success: bool
    message: str


class RunOptions(BaseModel):
    filter: Optional[str] = None
    time_unit: Optional[str] = None     # ns, us, ms, s
    repetitions: Optional[int] = None
    iterations: Optional[int] = None
    min_time: Optional[float] = None
    threads: Optional[int] = None


class RunRequest(BaseModel):
    binary_names: List[str] = Field(default_factory=list)
    run_options: RunOptions = RunOptions()


# --------- Routes ---------

@app.get("/")
def root() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))

@app.get("/api/config")
def get_config() -> Dict[str, Any]:
    cfg = runner.config
    return {
        "root_dir": str(cfg.root_dir),
        "build_dir": str(cfg.build_dir),
        "binary_dir": str(cfg.binary_dir),
        "cmake_generator": cfg.cmake_generator,
        "cmake_build_type": cfg.cmake_build_type,
        "additional_cmake_args": cfg.additional_cmake_args,
        "default_run_options": cfg.default_run_options,
        "benchmark_groups": [
            {
                "key": g.key,
                "title": g.title,
                "members": g.members,
            }
            for g in cfg.benchmark_groups
        ],
    }

@app.get("/api/benchmarks")
def list_benchmarks() -> Dict[str, Any]:
    bins = runner.discover_binaries()
    return {"binaries": bins}

@app.post("/api/build", response_model=BuildResponse)
def build_all() -> BuildResponse:
    ok, msg = runner.build_all()
    return BuildResponse(success=ok, message=msg)

@app.post("/api/run")
def run_benchmarks(req: RunRequest) -> JSONResponse:
    selected = req.binary_names
    if not selected:
        # If nothing provided, run all discovered
        selected = [b["name"] for b in runner.discover_binaries()]
    payload = runner.run_binaries(selected, req.run_options.dict())
    if "error" in payload:
        raise HTTPException(status_code=400, detail=payload["error"])
    return JSONResponse(payload)

@app.get("/api/history")
def history() -> Dict[str, Any]:
    return {"history": storage.list_history(limit=500)}

@app.get("/api/results/{run_id}")
def load_results(run_id: str) -> Dict[str, Any]:
    agg = storage.load_run_results(run_id)
    if not agg.get("binaries"):
        raise HTTPException(status_code=404, detail=f"No results for run_id={run_id}")
    return agg
