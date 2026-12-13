"""Reuse R34 actual mount/close checks with the R35 shared service enabled."""
from pathlib import Path
root=Path(__file__).resolve().parents[1]
wrapper=(root/'scripts/check-r34-bundle-composition.py').read_text(encoding='utf-8')
wrapper=wrapper.replace('r34-reply-protocol-20261113','r35-shared-settings-20261113').replace('candidate-ph1-r34-reply-protocol','candidate-ph1-r35-shared-settings').replace('ph1-r34-reply-protocol','ph1-r35-shared-settings')
anchor="exec(compile(wrapper.replace(before,extra+'\\n'+before),__file__,'exec'),globals())"
assert wrapper.count(anchor)==1
# Add the build-owned flag to the existing owned-data fixture, before its audit
# hook/imports, without changing any private-file or network admission.
addition="\nextra += '''\nsource=source.replace(\"DESKTOP_QQ_ENABLED='0',USERPROFILE\",\"WHALE_SHARED_SETTINGS='1',DESKTOP_QQ_ENABLED='0',USERPROFILE\")\n'''\n"
exec(compile(wrapper.replace(anchor,addition+anchor),__file__,'exec'),globals())
