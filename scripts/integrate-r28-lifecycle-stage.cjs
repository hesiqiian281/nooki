'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),candidate=path.join(root,'.runtime-cache/companion-ph1/candidate-ph1-r28-unified-daily');
assert(!fs.existsSync(path.join(candidate,'manifest.json')),'sealed candidate');
const file=path.join(candidate,'bundle/win-unpacked/resources/engine/core/persona_memory_link.py');
let s=fs.readFileSync(file,'utf8').replace(/\r\n/g,'\n');
function replace(a,b){assert.equal(s.split(a).length,2,a);s=s.replace(a,b);}
replace('import copy\n','import copy\nimport os\n');
replace('    previous = links.get(identity.scope)\n',`    previous = links.get(identity.scope)
    if os.environ.get('WHALE_R28_UNIFIED') == '1':
        from .r28_runtime import note_lifecycle
        # Revoke transient permissions even for unified-mode changes with the
        # same number. This never cancels already committed local reminders.
        note_lifecycle(identity.persona_id, 'unbind')
`);
replace('    data = memory._load()\n    keys = [',`    if os.environ.get('WHALE_R28_UNIFIED') == '1' and re.fullmatch(r'desktop:local-user:persona:p_[a-f0-9]{8}', scope):
        from .r28_runtime import note_lifecycle
        note_lifecycle(scope.rsplit(':', 1)[-1], 'clear')
    data = memory._load()
    keys = [`);
replace('    if not keys:\n        return\n',`    if os.environ.get('WHALE_R28_UNIFIED') == '1':
        from .r28_runtime import note_lifecycle
        for key in keys:
            note_lifecycle(key.rsplit(':', 1)[-1], 'clear')
    if not keys:
        return
`);
fs.writeFileSync(file,s);
console.log('R28 lifecycle metadata wired; old candidates untouched, no application started.');
