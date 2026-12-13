"""Same private/network denial and cold-load checks with R39 owned roots."""
from pathlib import Path
root=Path(__file__).resolve().parents[2]
source=(root/'scripts/fixtures/r38_backend_offline.py').read_text(encoding='utf-8')
# The original R38 wrapper reads the R37 reviewed scaffold, then replaces its
# exact paths. Change only the replacement values, never any audit condition.
source=source.replace("'candidate-ph1-r38-qq-message-boundaries'","'candidate-ph1-r39-inline-receipts'")
source=source.replace("'r38-message-boundaries-20261114'","'r39-inline-receipts-20261114'")
exec(compile(source,__file__,'exec'),globals())
