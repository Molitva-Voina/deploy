"""Assemble the public repositories at the locked revisions in a clean CI workspace."""
import json
import os
import re
import subprocess
from pathlib import Path

components = (
    "identity", "community", "content", "prayer", "notifications",
    "event-bus", "monitoring", "nginx", "pray_rep", "site",
)
lock = json.loads(Path(__file__).with_name("build-revisions.json").read_text())
if set(lock) != set(components):
    raise ValueError("Unexpected release components")

images = []
for directory in components:
    revision = lock[directory]
    if not re.fullmatch("[a-f0-9]{40}", revision):
        raise ValueError(f"Expected a commit SHA for {directory}")
    repo = "pray-rep" if directory == "pray_rep" else directory
    Path(directory).mkdir()
    git = ["git", "-C", directory]
    subprocess.run(git + ["init", "-q"], check=True)
    subprocess.run(git + ["fetch", "--depth=1", "--no-tags",
                          f"https://github.com/Molitva-Voina/{repo}.git", revision], check=True)
    subprocess.run(git + ["checkout", "--detach", revision], check=True)
    if directory not in ("event-bus", "monitoring"):
        images.append(dict(name=repo, repo=repo, sha=revision, context="."))
    if directory == "prayer":
        images.append(dict(name="name-validator", repo=repo, sha=revision, context="name-validator"))

with open(os.environ["GITHUB_OUTPUT"], "a") as out:
    print("images=" + json.dumps(images, separators=(",", ":")), file=out)
