"""Read-only D2 source-drift check, NOT a runtime authorization issuer.

No imports of application/candidate code, no enabled mode or approval input.
Exit 2 = known production blockers, 1 = source drift/read failure.
--check-invariants exits 0 only when the expected OFFLINE boundary is intact;
it never changes the blocked production decision or creates a capability.
"""
import argparse
import ast
import hashlib
import json
from pathlib import Path


SPECS = {
    "engine/core/chat_service.py": (("_freeze_desktop_text_request",), {}),
    "engine/core/local_agent_domain_budget.py": (
        ("create_domain_owner",), {"_Owner.snapshot": ("globalHardLimitGuaranteed", "durable", "crossProcessCoordinated")}),
    "engine/core/local_agent_domain_journal.py": (
        ("initialize_owned_journal", "open_domain_journal"),
        {"_Journal.snapshot": ("productionPathVerified", "ownerIdentityVerified", "globalHardLimitGuaranteed")}),
    "engine/core/local_agent_domain_owner.py": (
        ("create_owner_qualification",), {
            "_Qualification.snapshot": ("productionReady", "productionDiscoveryImplemented", "globalHardLimitGuaranteed"),
            "_Qualification._check_client": ("productionReady", "globalHardLimitGuaranteed")}),
    "engine/core/local_agent_append_ledger.py": (
        ("open_append_ledger",), {"_Ledger.snapshot": ("productionReady", "productionPathVerified", "globalHardLimitGuaranteed")}),
    "engine/core/local_agent_append_windows.py": (
        ("open_owned_windows_ledger",), {"_Session.snapshot": (
            "durableContinuity", "coldRecovery", "productionReady", "productionPathVerified", "globalHardLimitGuaranteed")}),
    "engine/core/local_agent_domain_host.py": (
        ("create_domain_host",), {"_Host.snapshot": ("productionDiscoveryImplemented", "globalHardLimitGuaranteed")}),
    "engine/core/local_agent_request_meter.py": (
        ("create_request_meter",), {"_Meter.snapshot": ("productionMeteringVerified", "productionReady", "globalHardLimitGuaranteed")}),
    "engine/core/llm_frozen_send.py": (
        ("freeze_request", "create_offline_frozen_sender"), {"_Sender.snapshot": (
            "productionReady", "productionProfileSupported", "formalAgentConnected", "globalHardLimitGuaranteed")}),
    "engine/core/llm_deepseek_text.py": (
        ("encode_text_request", "decode_text_response"), {"contract_status": (
            "httpDispatchImplemented", "trustedInputBoundAvailable", "productionProfileSupported", "productionReady",
            "formalAgentConnected", "globalHardLimitGuaranteed", "runtimeAuthorizationIssued", "billingReceiptIssued")}),
    "engine/core/llm_deepseek_prompt.py": (
        ("render_text_request", "encode_diagnostic_prompt"), {"contract_status": (
            "nativeTokenizerVerified", "completeRecipeEquivalent", "trustedInputBoundAvailable",
            "productionProfileSupported", "productionReady", "formalAgentConnected",
            "runtimeAuthorizationIssued", "billingReceiptIssued", "parentBudgetBound", "httpDispatchImplemented")}),
    "engine/core/llm_deepseek_attempt.py": (
        ("assess_text_input", "create_offline_text_attempt"), {"contract_status": (
            "trustedInputBoundAvailable", "productionHttpDispatchImplemented", "parentBudgetBound", "productionReady",
            "formalAgentConnected", "globalHardLimitGuaranteed", "runtimeAuthorizationIssued", "billingReceiptIssued"),
            "_Attempt.snapshot": ("parentBudgetBound", "providerAuthenticated", "billingSettled", "productionReady",
                "runtimeAuthorizationIssued")}),
    "engine/core/local_agent_crash_store.py": (
        ("open_crash_store",), {"contract_status": (
            "antiRollbackGuaranteed", "strongProfileSupported", "productionReady", "applicationCoverageComplete",
            "accountGlobalCoverage", "formalAgentConnected")}),
    "engine/core/local_agent_crash_backend.py": (
        ("create_crash_backend",), {"contract_status": (
            "productionReady", "formalAgentConnected", "actualAppStartupEnabled", "trustedRealInputBoundAvailable",
            "applicationCoverageComplete", "antiRollbackGuaranteed", "strongProfileSupported")}),
    "engine/core/local_agent_quota_day.py": (
        ("assess_quota_day",), {"contract_status": (
            "runtimeAdmissionAllowed", "productionReady", "inventoryComplete", "wholeDayAccountUsageVerified",
            "antiRollbackGuaranteed", "persistentDayIndexImplemented", "automaticRolloverImplemented")}),
    "engine/core/local_agent_quota_index.py": (
        ("open_quota_index",), {"contract_status": (
            "automaticCalendarRolloverImplemented", "runtimeAdmissionAllowed", "productionReady", "inventoryComplete",
            "wholeDayAccountUsageVerified", "antiRollbackGuaranteed", "providerExitObserved",
            "applicationCoverageComplete", "formalAgentConnected")}),
    "engine/core/local_agent_quota_source.py": (
        ("create_quota_source",), {"contract_status": (
            "productionReady", "actualAppStartupEnabled", "runtimeAuthorizationIssued", "nativeHumanConsentVerified",
            "productionProfileAllowed", "accountGlobalCoverage", "antiRollbackGuaranteed")}),
    "engine/plugins/desktop_app.py": (("_create_crash_budget_backend", "_start_crash_budget_backend", "_create_crash_budget_source"), {}),
    "engine/core/local_agent_resident_host.py": (
        ("create_resident_host",), {"_Host.snapshot": ("productionReady", "formalAgentConnected")}),
    "engine/core/local_agent_root_tasks.py": (
        ("create_root_tasks",), {"_RootTasks.snapshot": ("productionReady", "formalAgentConnected")}),
    "engine/core/local_agent_dynamic_host.py": (
        ("create_dynamic_host",), {"_Host.snapshot": ("productionReady", "formalAgentConnected")}),
}
ENTRIES = ("engine/bot.py", "desktop/main.js", "desktop/source-launch.js",
           "engine/core/llm.py", "engine/core/llm_service.py", "engine/core/deepseek.py")
FILES = tuple(SPECS)+ENTRIES
BLOCKERS = (
    "storage_alias_race_unresolved",
    "canonical_owner_discovery_unproven",
    "cold_progress_authority_missing",
    "production_parent_metering_sender_unassembled",
)


def _member(tree, name):
    parent = tree
    for component in name.split("."):
        found = [node for node in parent.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)) and node.name == component]
        if len(found) != 1:
            return None
        parent = found[0]
    return parent


def _default_off(node):
    if not isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
        return False
    values = [default for argument, default in zip(node.args.kwonlyargs, node.args.kw_defaults)
              if argument.arg == "enabled"]
    return len(values) == 1 and isinstance(values[0], ast.Constant) and values[0].value is False


def _false_returns(node, flags):
    if not isinstance(node, ast.FunctionDef):
        return False
    returns = [child.value for child in ast.walk(node) if isinstance(child, ast.Return)]
    if not returns:
        return False
    for value in returns:
        if isinstance(value, ast.Dict):
            pairs = [(key.value, item) for key, item in zip(value.keys, value.values) if isinstance(key, ast.Constant)]
        elif isinstance(value, ast.Call) and isinstance(value.func, ast.Name) and value.func.id == "dict" and not value.args:
            pairs = [(keyword.arg, keyword.value) for keyword in value.keywords]
        else:
            return False
        for flag in flags:
            literals = [item for key, item in pairs if key == flag]
            if len(literals) != 1 or not isinstance(literals[0], ast.Constant) or literals[0].value is not False:
                return False
        # ** expansion could overwrite a literal flag after evaluation.
        if isinstance(value, ast.Dict) and any(key is None for key in value.keys):
            return False
        if isinstance(value, ast.Call) and any(keyword.arg is None for keyword in value.keywords):
            return False
    return True


def _inspect_sources(sources):
    """Private testable inspector; fixed allowlist, never accepts readiness claims."""
    checks, manifests = [], []
    try:
        if type(sources) is not dict or set(sources) != set(FILES):
            raise ValueError()
        texts, trees = {}, {}
        for path in FILES:
            data = sources[path]
            if type(data) is not bytes or not 1 <= len(data) <= 1024*1024:
                raise ValueError()
            texts[path] = data.decode("utf-8-sig")
            manifests.append(dict(path=path, sha256=hashlib.sha256(data).hexdigest()))
            if path.endswith(".py"):
                trees[path] = ast.parse(texts[path])  # never compile/import/execute source
        for path, (factories, snapshots) in SPECS.items():
            tree = trees[path]
            for factory in factories:
                checks.append(dict(id=path+":"+factory+":default_off", passed=_default_off(_member(tree, factory))))
            for member, flags in snapshots.items():
                checks.append(dict(id=path+":"+member+":offline_flags", passed=_false_returns(_member(tree, member), flags)))
        chat_tree=trees['engine/core/chat_service.py']
        projection=_member(chat_tree,'_freeze_desktop_text_request')
        projection_allowed=set(ast.walk(projection)) if projection is not None else set()
        def projection_reference(node):
            if isinstance(node,ast.Name):return node.id in {'_freeze_desktop_text_request','encode_text_request'}
            if isinstance(node,ast.Attribute):return node.attr=='_freeze_desktop_text_request'
            if isinstance(node,ast.ImportFrom):return 'llm_deepseek_text' in (node.module or '')
            if isinstance(node,ast.Import):return any('llm_deepseek_text' in a.name for a in node.names)
            return False
        checks.append(dict(id='engine/core/chat_service.py:projection_private_reference_only',
            passed=all(n in projection_allowed for n in ast.walk(chat_tree) if projection_reference(n))))
        app_tree=trees['engine/plugins/desktop_app.py']
        factory=_member(app_tree,'_create_crash_budget_backend')
        allowed=set(ast.walk(factory)) if factory is not None else set()
        startup=_member(app_tree,'_start_crash_budget_backend')
        if startup is not None:allowed.update(ast.walk(startup))
        def crash_reference(node):
            if isinstance(node,ast.Name):return node.id in {'_create_crash_budget_backend','_start_crash_budget_backend','create_crash_backend'}
            if isinstance(node,(ast.Import,ast.ImportFrom)):
                return 'local_agent_crash_backend' in (getattr(node,'module',None) or '') or any(
                    'local_agent_crash_backend' in name.name for name in node.names)
            return False
        checks.append(dict(id='engine/plugins/desktop_app.py:crash_factory_private_only',
            passed=all(node in allowed for node in ast.walk(app_tree) if crash_reference(node))))
        checks.append(dict(id='engine/plugins/desktop_app.py:no_direct_quota_index',
            passed=not any(marker in texts['engine/plugins/desktop_app.py'] for marker in
                ('local_agent_quota_index','open_quota_index'))))
        source_factory=_member(app_tree,'_create_crash_budget_source')
        source_allowed=set(ast.walk(source_factory)) if source_factory is not None else set()
        def quota_source_reference(node):
            if isinstance(node,ast.Name):return node.id in {'_create_crash_budget_source','create_quota_source'}
            if isinstance(node,(ast.Import,ast.ImportFrom)):
                return 'local_agent_quota_source' in (getattr(node,'module',None) or '') or any(
                    'local_agent_quota_source' in n.name for n in node.names)
            return False
        checks.append(dict(id='engine/plugins/desktop_app.py:quota_source_private_only',
            passed=all(node in source_allowed for node in ast.walk(app_tree) if quota_source_reference(node))))
        # Explicit direct markers only. This is NOT a transitive import/security proof.
        for path in ENTRIES:
            checks.append(dict(id=path+":no_direct_owner_or_windows_candidate",
                passed=not any(marker in texts[path] for marker in ("local_agent_append_windows", "local_agent_domain_owner"))))
            checks.append(dict(id=path+":no_direct_frozen_sender",
                passed=not any(marker in texts[path] for marker in
                    ("llm_frozen_send", "create_offline_frozen_sender", "freeze_request", "local_agent_crash_store", "open_crash_store",
                     "local_agent_crash_backend", "create_crash_backend", "_create_crash_budget_backend", "_start_crash_budget_backend",
                     "local_agent_quota_day", "assess_quota_day",
                     "local_agent_quota_index", "open_quota_index",
                     "local_agent_quota_source", "create_quota_source", "_create_crash_budget_source",
                     "llm_deepseek_text", "encode_text_request", "decode_text_response",
                     "llm_deepseek_attempt", "assess_text_input", "create_offline_text_attempt",
                     "llm_deepseek_prompt", "render_text_request", "encode_diagnostic_prompt",
                     "_freeze_desktop_text_request"))))
        intact = all(check["passed"] for check in checks)
        reason = "known_production_blockers" if intact else "source_boundary_drift"
    except Exception:
        intact, reason = False, "source_inspection_unavailable"
    return dict(schema="d2-source-readiness-v1", scope="read_only_source_boundary_inventory",
        decision="blocked", reason=reason, sourceInvariantsIntact=intact, checks=checks, sources=manifests,
        blockers=list(BLOCKERS), productionReady=False, globalHardLimitGuaranteed=False,
        runtimeAuthorizationIssued=False, semanticSafetyProven=False, pathsOrSettingsChanged=False)


def inspect_checkout():
    root = Path(__file__).resolve().parent.parent
    try:
        sources = {}
        for relative in FILES:
            path = root/relative
            if not path.resolve(strict=True).is_relative_to(root):
                raise ValueError()
            with path.open("rb") as stream:
                sources[relative] = stream.read(1024*1024+1)
        return _inspect_sources(sources)
    except Exception:
        return _inspect_sources(None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check-invariants", action="store_true", help="CI source guard only; production stays blocked")
    args = parser.parse_args()
    report = inspect_checkout()
    print(json.dumps(report, ensure_ascii=True, sort_keys=True))
    if not report["sourceInvariantsIntact"]:
        return 1
    return 0 if args.check_invariants else 2


if __name__ == "__main__":
    raise SystemExit(main())
