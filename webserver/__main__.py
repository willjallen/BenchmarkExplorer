from __future__ import annotations

import argparse
import os

import uvicorn


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the BenchHub web UI server.")
    parser.add_argument("--host", default=os.environ.get("BENCHHUB_HOST", "127.0.0.1"), help="Interface to bind (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=int(os.environ.get("BENCHHUB_PORT", "8000")), help="Port to bind (default: 8000)")
    parser.add_argument("--reload", action="store_true", default=os.environ.get("BENCHHUB_RELOAD", "false").lower() == "true",
                        help="Enable auto-reload for development")
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    uvicorn.run("webserver.app:app", host=args.host, port=args.port, reload=args.reload)


if __name__ == "__main__":
    main()
