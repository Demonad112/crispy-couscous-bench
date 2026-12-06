#!/usr/bin/env python3
"""Build the CloudFormation template with its inline Lambda source."""
from pathlib import Path
from textwrap import indent

aws_dir = Path(__file__).resolve().parents[1] / "aws"
template = (aws_dir / "public-api.yml").read_text()
source = (aws_dir / "public_api.py").read_text().rstrip()
print(template.replace("          # BRIDGE_SOURCE", indent(source, "          ")), end="")
