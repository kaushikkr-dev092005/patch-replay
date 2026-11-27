"""Initialize a dedicated fresh self-hosted Flagsmith instance."""

import argparse
import os
import secrets
from pathlib import Path

from backend.flagsmith_adapter import FlagsmithAdapter, FlagsmithError, bootstrap_local


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://localhost:8100")
    parser.add_argument("--cli", default=os.getenv("FLAGSMITH_CLI", "flagsmith"))
    args = parser.parse_args()
    target = Path(".env")
    if target.exists():
        parser.error(".env already exists. Use the existing configuration or move the file first.")
    url = args.url.rstrip("/")
    password = secrets.token_urlsafe(32)
    project, environment, key = bootstrap_local(url, password)
    values = {"FLAGSMITH_API_URL": url, "FLAGSMITH_DASHBOARD_URL": url,
              "FLAGSMITH_EVENTS_URL": url + "/api/", "FLAGSMITH_PROJECT": project,
              "FLAGSMITH_ENVIRONMENT": environment, "FLAGSMITH_ADMIN_KEY": key,
              "FLAGSMITH_CLI": args.cli.replace("\\", "/"),
              "DARWIN_APPROVAL_TOKEN": secrets.token_urlsafe(32),
              "DARWIN_LOCAL_FLAGSMITH_PASSWORD": password}
    descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as file:
        file.writelines(f"{name}='{value}'\n" for name, value in values.items())
    os.environ.update(values)
    adapter = FlagsmithAdapter()
    try:
        adapter.cli("init")
        connection = adapter.experiment_api("warehouse-connections/", method="POST", body={
            "warehouse_type": "postgres", "config": {"source": "flagsmith_database"},
        })
        if connection["status"] != "connected":
            raise FlagsmithError(f"Expected connected warehouse, got {connection['status']}.")
        print(f"Flagsmith project {project}, Arena environment, PostgreSQL warehouse connected.")
        print("Configuration saved to .env. Dashboard login is darwin-admin@example.com.")
    finally:
        adapter.close()


if __name__ == "__main__":
    main()
