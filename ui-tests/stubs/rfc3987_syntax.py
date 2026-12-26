"""Hides the package of this name from the test servers and from the CLI that cli.spec.ts runs.

jsonschema imports it, where installed, to check the formats iri and iri-reference, which no schema
of the lab or of this extension uses. The import alone takes 2 s of processor time, in every server
and in every `jupyter server list`, for which the CLI waits 5 s at most: on a loaded machine too short.
"""

raise ImportError(__doc__)
