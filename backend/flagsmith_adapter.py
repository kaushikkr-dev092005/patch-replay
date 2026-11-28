"""Flagsmith management CLI and runtime SDK boundary."""

import json
import os
import re
import subprocess
from urllib.parse import urlsplit
from uuid import uuid4

import requests
from flagsmith import EventProcessorConfig, Flagsmith
from flagsmith.exceptions import FlagsmithFeatureDoesNotExistError


class FlagsmithError(RuntimeError):
    pass


def bootstrap_local(api_url, password):
    """Use the onboarding API once, before the CLI can be authenticated."""
    if urlsplit(api_url).hostname not in {"localhost", "127.0.0.1"}:
        raise FlagsmithError("Local bootstrap requires a loopback Flagsmith URL.")
    with requests.Session() as session:
        def call(path, body=None):
            response = session.request("GET" if body is None else "POST", f"{api_url}/{path}",
                                       json=body, timeout=30)
            if not response.ok:
                raise FlagsmithError(f"Flagsmith onboarding {path} returned HTTP {response.status_code}.")
            return response.json()

        info = call("version/")["self_hosted_data"]
        if info["has_users"]:
            raise FlagsmithError("This instance has users. Configure an existing project in .env.")
        user = call("api/v1/auth/users/", {"email": "darwin-admin@example.com", "password": password,
                    "re_password": password, "first_name": "Darwin", "last_name": "Admin", "superuser": True})
        session.headers["Authorization"] = f"Token {user['key']}"
        organisation = call("api/v1/organisations/", {"name": "DARWIN"})
        project = call("api/v1/projects/", {"name": "DARWIN", "organisation": organisation["id"]})
        environment = call("api/v1/environments/", {"name": "Arena", "project": project["id"]})
        key = call(f"api/v1/organisations/{organisation['id']}/master-api-keys/",
                   {"name": "DARWIN CLI", "is_admin": True})
        return str(project["id"]), environment["api_key"], key["key"]


class FlagsmithAdapter:
    def __init__(self):
        try:
            self.environment = os.environ["FLAGSMITH_ENVIRONMENT"]
            self.project = os.environ["FLAGSMITH_PROJECT"]
        except KeyError as error:
            raise FlagsmithError(f"Set {error.args[0]} to connect Flagsmith.") from None
        self.api_url = os.getenv("FLAGSMITH_API_URL", "https://api.flagsmith.com").rstrip("/")
        self.command = os.getenv("FLAGSMITH_CLI", "flagsmith")
        self.dashboard = os.getenv("FLAGSMITH_DASHBOARD_URL", "https://app.flagsmith.com").rstrip("/")
        options = {"events_api_url": url} if (url := os.getenv("FLAGSMITH_EVENTS_URL")) else {}
        self.sdk = Flagsmith(
            environment_key=self.environment,
            api_url=f"{os.getenv('FLAGSMITH_SDK_URL', self.api_url + '/api/v1/').rstrip('/')}/",
            enable_events=True,
            event_processor_config=EventProcessorConfig(**options),
        )

    def cli(self, *args, body=None):
        environment = os.environ.copy()
        if key := os.getenv("FLAGSMITH_ADMIN_KEY"):
            host = re.sub(r"[^a-zA-Z0-9]", "_", urlsplit(self.api_url).netloc)
            environment[f"FLAGSMITH_API_KEY_{host}"] = key
            if self.api_url == "https://api.flagsmith.com":
                environment["FLAGSMITH_API_KEY"] = key
        try:
            process = subprocess.run(
                [self.command, "--no-input", "--api-url", self.api_url, "--project", self.project,
                 "--environment", self.environment, "--json", *map(str, args)],
                input=json.dumps(body) if body is not None else None,
                text=True, encoding="utf-8", capture_output=True, env=environment, timeout=45,
            )
        except (OSError, subprocess.TimeoutExpired) as error:
            raise FlagsmithError("Could not run the Flagsmith v2 CLI.") from error
        if process.returncode:
            message = (process.stderr or process.stdout).strip()
            if key:
                message = message.replace(key, "[redacted]")
            raise FlagsmithError(message)
        output = process.stdout.strip()
        if not output:
            return None
        try:
            return json.loads(output)
        except json.JSONDecodeError:
            return output

    def api(self, path, *, method="GET", body=None):
        args = ["api", path, "--method", method]
        if body is not None:
            args += ["--input", "-"]
        return self.cli(*args, body=body)

    def experiment_api(self, path, **kwargs):
        return self.api(f"api/v1/environments/{self.environment}/{path}", **kwargs)

    def experiment_url(self, experiment_id):
        return f"{self.dashboard}/project/{self.project}/environment/{self.environment}/experiments/{experiment_id}"

    def create_experiment(self, name, hypothesis, feature, metric, control, allocations, audience=None):
        rollout = {
            "enabled": True,
            "rollout_percentage": 100,
            "feature_state_value": {"type": "string", "value": control},
            "multivariate_feature_state_values": [
                {"multivariate_feature_option": variant, "percentage_allocation": weight}
                for variant, weight in allocations.items()
            ],
        }
        if audience is not None:
            rollout["audience"] = {"match": "all", "segment_ids": [audience]}
        return self.experiment_api("experiments/", method="POST", body={
            "feature": feature,
            "name": name,
            "hypothesis": hypothesis,
            "metrics": [{"metric": metric, "expected_direction": "increase"}],
            "experiment_rollout": rollout,
        })

    def complete(self, experiment_id, variant=None):
        decision = {"rollout_decision": "control"}
        if variant is not None:
            decision = {"rollout_decision": "variant", "rollout_variant": variant}
        return self.experiment_api(f"experiments/{experiment_id}/complete/", method="POST", body=decision)

    def evaluate(self, flag_name, identity, experiment_id, *, arena=False):
        traits = {"darwin_cohort": "arena"} if arena else None
        flag = self.sdk.get_experiment_flag(flag_name, identifier=identity, traits=traits)
        experiment = getattr(flag, "experiment", None)
        if (not flag.enabled or not experiment or not experiment.in_experiment
                or str(experiment.id) != str(experiment_id) or not flag.variant):
            raise FlagsmithError("Flagsmith did not enroll the trial in the expected experiment.")
        return flag.value, flag.variant

    def track_trial(self, identity, passed, *, prefix="darwin_trial"):
        self.sdk.track_event(f"{prefix}_{'passed' if passed else 'failed'}", identifier=identity)

    def serving_flag(self, flag_name, identity=None):
        flags = self.sdk.get_identity_flags(identity) if identity else self.sdk.get_environment_flags()
        return flags.get_flag(flag_name)

    def optional_serving_flag(self, flag_name):
        try:
            return self.serving_flag(flag_name)
        except FlagsmithFeatureDoesNotExistError:
            return None

    def flush(self):
        self.sdk.flush_events()

    def close(self):
        self.sdk.close()

    def ensure_arena(self, flag_name, champion, challengers, *, metric_name="DARWIN hidden tests passed",
                     success_event="darwin_trial_passed"):
        warehouses = self.experiment_api("warehouse-connections/")
        if not any(item["status"] == "connected" for item in collection(warehouses)):
            raise FlagsmithError("Flagsmith requires a connected experiment warehouse.")
        segments = self.cli("segment", "list")
        audience = next((item for item in segments if item["name"] == "darwin-arena"), None)
        if audience is None:
            audience = self.cli("segment", "create", "darwin-arena", "--rules", "-", body={
                "type": "ALL", "rules": [], "conditions": [
                    {"operator": "EQUAL", "property": "darwin_cohort", "value": "arena"},
                ],
            })
        features = self.cli("feature", "list")
        if not any(item["name"] == flag_name for item in features):
            self.cli("feature", "create", flag_name, "--value", champion, "--enabled")
        self.verify_default(flag_name, champion)
        feature = self.cli("feature", "get", flag_name)
        variants = {item["key"]: item for item in feature.get("variants", [])}
        for genome in challengers:
            if genome.lower() not in variants:
                self.cli("feature", "variant", "add", flag_name, "--value", genome,
                         "--key", genome.lower(), "--weight", "0")
        feature = self.cli("feature", "get", flag_name)
        metrics = collection(self.experiment_api("experiment-metrics/"))
        metric = next((item for item in metrics if item["name"] == metric_name), None)
        if metric is None:
            metric = self.experiment_api("experiment-metrics/", method="POST", body={
                "name": metric_name, "aggregation": "occurrence", "direction": "up",
                "definition": {"version": 1, "event": success_event},
            })
        return feature, metric["id"], audience["id"]

    def verify_default(self, flag_name, expected):
        flag = self.serving_flag(flag_name)
        if not flag.enabled or flag.value != expected:
            raise FlagsmithError(f"Expected Flagsmith to serve {expected}, got {flag.value!r}.")

    def restore(self, flag_name, genome):
        variants = self.cli("feature", "get", flag_name)["variants"]
        weights = ["--weight", ",".join(f"{item['id']}=0" for item in variants)] if variants else []
        self.cli("flag", "update", flag_name, "--enable", "--value", genome, *weights, "--yes")
        self.verify_release(flag_name, genome)

    def verify_release(self, flag_name, genome):
        self.verify_default(flag_name, genome)
        for _ in range(4):
            flag = self.serving_flag(flag_name, f"verify-release-{uuid4()}")
            if (not flag.enabled or flag.value != genome
                    or (flag.experiment and flag.experiment.in_experiment)):
                raise FlagsmithError("Runtime identities are not serving the expected completed release.")


def collection(response):
    return response.get("results", []) if isinstance(response, dict) else response
