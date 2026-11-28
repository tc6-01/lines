# /// script
# requires-python = ">=3.10"
# dependencies = ["mcp>=1.9,<2"]
# ///
from mcp.server.fastmcp import FastMCP

from lines import diagnose


mcp = FastMCP("Lines")


@mcp.tool()
def lines_diagnose_fixture(include_reruns: bool = False) -> dict:
    """Compare two periods of the bundled build sample. Durations are in seconds."""
    return {"unit": "seconds", **diagnose("include" if include_reruns else "exclude")}


if __name__ == "__main__":
    mcp.run(transport="stdio")
