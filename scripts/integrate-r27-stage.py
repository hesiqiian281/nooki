from pathlib import Path

root=Path(__file__).resolve().parent.parent
home=root/'.runtime-cache/companion-ph1/candidate-ph1-r27-daily-integration'
app=home/'stage/app'
engine=home/'bundle/win-unpacked/resources/engine'
assert not (home/'r27-integrated').exists(), 'already integrated'

def edit(path,old,new):
    text=path.read_text(encoding='utf-8')
    assert text.count(old)==1,(str(path),old,text.count(old))
    path.write_text(text.replace(old,new),encoding='utf-8')

edit(app/'desktop/ipc-app.js',"function registerAppIpc(ipcMain, deps) {", "function registerAppIpc(ipcMain, deps) {\n  require('./r27-daily-ipc').registerIpc(ipcMain, deps);")
methods={'getProactiveSettings':'state','configureProactive':'config','proactiveActivity':'activity','pendingProactive':'pending','ackProactive':'ack','getStickerCatalog':'assets','loadSticker':'asset','importSticker':'import','previewProactive':'preview','reminderOverview':'reminders','reminderCancel':'reminder-cancel'}
bridge=''.join(f"  {name}: value => ipcRenderer.invoke('r27:{channel}', value),\n" for name,channel in methods.items())
edit(app/'desktop/preload.js',"  capabilityDecision: payload => ipcRenderer.invoke('app:capability-decision', payload),",bridge+"  capabilityDecision: payload => ipcRenderer.invoke('app:capability-decision', payload),")
edit(app/'ui/index.html','<script src="r26-capabilities.js"></script>','<script src="r26-capabilities.js"></script>\n<script src="desktop-sticker-view.js"></script>\n<script src="r27-daily-ui.js"></script>')
edit(app/'ui/app.js','  state.personaId = id;','  state.personaId = id;\n  window.whaleR27Daily?.setPersona(id);\n  void window.whaleR27Daily?.refreshSettings();')
edit(app/'ui/app.js','  state.busy = true;','  window.whaleR27Daily?.localActivity();\n  state.busy = true;')
edit(app/'ui/app.js','    state.busy = false;','    state.busy = false;\n    void window.whaleR27Daily?.refreshSettings();')
with (app/'ui/app.js').open('a',encoding='utf-8') as f:
    f.write("""
// R27 isolated candidate: local-only resource preview and opt-in policy.
window.whaleR27Daily = window.WhaleR27DailyUI?.create(document, window.whaleApp, {
  isVisible: () => document.visibilityState === 'visible' && !state.busy,
});
window.whaleR27Daily?.setPersona(state.personaId);
window.whaleR27Daily?.mountSettings(document.getElementById('page-settings'));
window.whaleR27Daily?.mountReminderOverview(document.getElementById('page-settings'));
void window.whaleR27Daily?.refreshSettings();
const r27LocalPoll = setInterval(() => { if (!state.busy && document.visibilityState === 'visible') {
  void window.whaleR27Daily?.pollProactive(document.getElementById('page-settings'));
}}, 20000);
window.addEventListener('beforeunload', () => { clearInterval(r27LocalPoll); window.whaleR27Daily?.setPersona(''); });
""")

anchor='    r26_capability_host.register_routes(app, authorized=_authorized, read_json=_read_json_body, resolve_identity=capability_identity)'
extra='''
    if os.environ.get('WHALE_R27_DAILY') == '1':
        from core import r27_daily_host, r27_reminder_overview, persona_memory_link, reminders
        r27_daily_host.register_routes(app, host=r27_daily_host.get_host(), authorized=_authorized,
            read_json=_read_json_body, resolve_identity=capability_identity)
        r27_reminder_overview.register_routes(app, authorized=_authorized, resolve_identity=capability_identity,
            desktop_provider=lambda p: r26_capability_host.get_host().inbox.list_reminders(p),
            binding_provider=lambda p: persona_memory_link.binding(capability_identity(p.persona)),
            legacy_qq_provider=reminders.all_items, enabled=lambda: os.environ.get('WHALE_R27_DAILY') == '1')
        from core import r27_reminder_cancel
        r27_reminder_cancel.register_routes(app, authorized=_authorized, resolve_identity=capability_identity,
            cancel_provider=lambda p, source: r26_capability_host.get_host().inbox.cancel_reminder(p, source),
            enabled=lambda: os.environ.get('WHALE_R27_DAILY') == '1')

'''
edit(engine/'plugins/desktop_app.py',anchor,anchor+extra)
anchor='            identity = desktop_relation.capture(scope, text)'
extra='''
            if os.environ.get('WHALE_R27_DAILY') == '1':
                from core import r27_daily_host
                r27_daily_host.get_host().activity(identity)
'''
edit(engine/'plugins/desktop_app.py',anchor,anchor+extra)
(home/'r27-integrated').write_text('Candidate-only integration; source modules copied separately.\n',encoding='utf-8')
print('R27 stage integration complete')
