"""Import the materialized repository from a read-only checkout."""

import os
import sys


os.environ["PYTEST_DISABLE_PLUGIN_AUTOLOAD"] = "1"
sys.dont_write_bytecode = True
sys.path[:0] = ["/candidate/src", "/checks"]

import pytest


raise SystemExit(pytest.main(["-q", "--tb=short", "-p", "no:cacheprovider", "--confcutdir=/checks", *sys.argv[1:]]))
