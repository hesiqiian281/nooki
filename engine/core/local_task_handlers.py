"""Fixed handler table for the L0 local-task contract. Not connected to production.

A non-synthetic LocalTaskScope takes its handlers from this module only, never
from its caller, so the sole way to add an implementation is to edit this file
(design doc L0 2026-10-23 section 1 option C / section 3). It deliberately does
not read the disk, import contract siblings, or log.
"""

HANDLERS = {}
